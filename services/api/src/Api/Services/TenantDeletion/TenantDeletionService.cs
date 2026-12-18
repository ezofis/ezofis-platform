using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Api.Services.Licensing;
using SaaSApp.BlobStorage;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;
using SaaSApp.Security;

namespace SaaSApp.Api.Services.TenantDeletion;

/// <summary>Tenants that the staff "Delete tenant" tool never deletes. Section <c>TenantDeletion</c>.</summary>
public sealed class TenantDeletionOptions
{
    public const string SectionName = "TenantDeletion";

    /// <summary>
    /// Tenant ids that are never deleted. The EZOFIS Admin tenant is always included; the configured
    /// <c>PlatformStaff:TenantIds</c> are protected too. Add more as <c>TenantDeletion__ProtectedTenantIds__0</c>, ...
    /// </summary>
    public List<string> ProtectedTenantIds { get; set; } = new();

    /// <summary>Owner emails whose tenants are never deleted. <c>admin@ezofis.com</c> is always included.</summary>
    public List<string> ProtectedEmails { get; set; } = new();

    public static readonly Guid EzofisAdminTenantId = Guid.Parse("b843b988-00ec-44e3-aca2-b8470133ef63");
    public const string EzofisAdminEmail = "admin@ezofis.com";
}

public sealed record TenantDeletionTarget(
    Guid Id, string Name, string? Owner, string Environment, DateTime CreatedAtUtc, int Users, string? Database,
    Guid? PairedTenantId, bool PairedOnly, bool HasStripeSubscription,
    /// <summary>Audit &amp; Logs: the customer's log database (shared by App and Sandbox); null when it has none.</summary>
    string? LogDatabase = null);

public sealed record TenantDeletionKept(Guid Id, string Name, string? Owner, string Environment, string Reason);

public sealed record TenantDeletionPreview(
    string Email, IReadOnlyList<TenantDeletionTarget> Delete, IReadOnlyList<TenantDeletionKept> Kept,
    IReadOnlyList<string> Blockers);

public sealed record TenantDeletionTableCount(string Table, long Rows);

public sealed record TenantDeletionReport(
    bool Ok,
    string Email,
    IReadOnlyList<TenantDeletionTarget> Tenants,
    IReadOnlyList<TenantDeletionTableCount> Rows,
    int LicenseCustomersRemoved,
    IReadOnlyList<string> DatabasesDropped,
    IReadOnlyList<string> ContainersDeleted,
    /// <summary>Tenants that never stored a file: no container to delete. Not a problem.</summary>
    IReadOnlyList<string> ContainersNotFound,
    IReadOnlyList<string> SubscriptionsCancelled,
    IReadOnlyList<string> Warnings,
    string? Error);

public sealed record TenantOwnerMatch(string Email, int Tenants);

/// <summary>One row of the staff "Delete tenants" list.</summary>
public sealed record TenantListItem(
    Guid Id, string Name, string? Owner, string Environment, DateTime CreatedAtUtc, int Users, bool Protected);

public sealed record TenantListPage(IReadOnlyList<TenantListItem> Items, int Total, int Page, int PageSize);

public sealed class TenantDeletionException(string message, int status = 400) : Exception(message)
{
    public int Status { get; } = status;
}

/// <summary>
/// Staff tool that removes test tenants completely: the tenants an email OWNS (<c>catalog."Tenants"."Email"</c>) plus
/// their paired App or Sandbox, every catalog row keyed by those tenants, their databases and their blob containers.
/// Ported from <c>Remove-TestTenant.ps1</c>. Never selects by <c>UserTenants</c> membership: tenants the email is only a
/// member of are listed as kept.
/// </summary>
public sealed partial class TenantDeletionService(
    IDbContextFactory<CatalogDbContext> dbFactory,
    IEzofisBlobStorageService blobs,
    AuditLog.IAuditLogArchiveStore logArchive,
    StripeBillingService stripe,
    IOptions<TenantDeletionOptions> options,
    IOptions<PlatformStaffOptions> staffOptions,
    ILogger<TenantDeletionService> logger)
{
    /// <summary>How many times the delete loop goes round the tables so child tables are emptied before their parents.</summary>
    private const int MaxPasses = 8;

    public const string ConfirmWord = "DELETE";

    [GeneratedRegex(@"^[^@\s]+@[^@\s]+\.[^@\s]+$")]
    private static partial Regex EmailPattern();

    [GeneratedRegex(@"^ezofis_Tenant_[A-Za-z0-9_]+$")]
    private static partial Regex TenantDatabasePattern();

    private HashSet<Guid> ProtectedIds()
    {
        var ids = new HashSet<Guid> { TenantDeletionOptions.EzofisAdminTenantId };
        foreach (var raw in options.Value.ProtectedTenantIds.Concat(staffOptions.Value.TenantIds))
            if (Guid.TryParse(raw?.Trim(), out var id)) ids.Add(id);
        return ids;
    }

    private HashSet<string> ProtectedEmails()
    {
        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { TenantDeletionOptions.EzofisAdminEmail };
        foreach (var e in options.Value.ProtectedEmails)
            if (!string.IsNullOrWhiteSpace(e)) set.Add(e.Trim());
        return set;
    }

    private static string Normalize(string? email) => (email ?? string.Empty).Trim().ToLowerInvariant();

    /// <summary>
    /// Owner emails for the picker: matching the search, or the most recent owners when the search is empty.
    /// Owners only, never plain members.
    /// </summary>
    public async Task<IReadOnlyList<TenantOwnerMatch>> SearchOwnersAsync(string? search, int? limit, CancellationToken ct)
    {
        var s = (search ?? string.Empty).Trim();
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var q = db.Tenants.AsNoTracking().Where(t => t.Email != null && t.Email != "");
        if (s.Length > 0)
        {
            // Match the text literally (an email can contain "_").
            var like = "%" + s.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
            q = q.Where(t => EF.Functions.ILike(t.Email!, like));
        }
        var rows = await q
            .GroupBy(t => t.Email!.ToLower())
            .Select(g => new { Email = g.Key, Count = g.Count(), Latest = g.Max(t => t.CreatedAtUtc) })
            .OrderByDescending(g => g.Latest)
            .Take(Math.Clamp(limit ?? 20, 1, 2000))
            .ToListAsync(ct);
        return rows.Select(r => new TenantOwnerMatch(r.Email, r.Count)).ToList();
    }

    /// <summary>
    /// Tenants, newest first, one page at a time. The search matches the tenant name or owner email (text), or the
    /// tenant id (a full id). <paramref name="pageSize"/>: 1–100, default 10.
    /// </summary>
    public async Task<TenantListPage> ListTenantsAsync(string? search, int? page, int? pageSize, CancellationToken ct)
    {
        var s = (search ?? string.Empty).Trim();
        var size = Math.Clamp(pageSize ?? 10, 1, 100);
        var pageNo = Math.Max(page ?? 1, 1);
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var q = db.Tenants.AsNoTracking();
        if (s.Length > 0)
        {
            var like = "%" + s.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
            if (Guid.TryParse(s, out var id))
                q = q.Where(t => t.Id == id);
            else
                q = q.Where(t => EF.Functions.ILike(t.Name, like)
                                 || (t.Email != null && EF.Functions.ILike(t.Email, like)));
        }
        var total = await q.CountAsync(ct);
        var rows = await q
            .OrderByDescending(t => t.CreatedAtUtc)
            .ThenBy(t => t.Id)
            .Skip((pageNo - 1) * size)
            .Take(size)
            .Select(t => new { t.Id, t.Name, t.Email, t.Environment, t.CreatedAtUtc })
            .ToListAsync(ct);

        var ids = rows.Select(r => r.Id).ToList();
        var users = await db.UserTenants.AsNoTracking()
            .Where(u => ids.Contains(u.TenantId))
            .GroupBy(u => u.TenantId)
            .Select(g => new { g.Key, Count = g.Count() })
            .ToDictionaryAsync(g => g.Key, g => g.Count, ct);
        var protectedIds = ProtectedIds();
        var protectedEmails = ProtectedEmails();
        var items = rows.Select(r => new TenantListItem(
            r.Id, r.Name, r.Email, r.Environment, r.CreatedAtUtc, users.GetValueOrDefault(r.Id),
            protectedIds.Contains(r.Id) || (r.Email != null && protectedEmails.Contains(r.Email.Trim())))).ToList();
        return new TenantListPage(items, total, pageNo, size);
    }

    /// <summary>What a delete for this email would remove and keep. Read only.</summary>
    public async Task<TenantDeletionPreview> PreviewAsync(string? emailInput, Guid? callerTenantId, CancellationToken ct)
    {
        var email = Normalize(emailInput);
        if (!EmailPattern().IsMatch(email))
            throw new TenantDeletionException("Enter a valid owner email.");

        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var blockers = new List<string>();
        var protectedIds = ProtectedIds();
        var protectedEmails = ProtectedEmails();
        if (protectedEmails.Contains(email))
            blockers.Add($"{email} is protected. Its tenants can't be deleted here.");

        // Owned tenants, then their App/Sandbox partner (either direction of the pairing).
        var owned = await db.Tenants.AsNoTracking()
            .Where(t => t.Email != null && t.Email.ToLower() == email)
            .Select(t => new { t.Id, t.PairedTenantId })
            .ToListAsync(ct);
        var ownedIds = owned.Select(o => o.Id).ToHashSet();
        var pairIds = owned.Where(o => o.PairedTenantId != null).Select(o => o.PairedTenantId!.Value).ToHashSet();
        var candidates = await db.Tenants.AsNoTracking()
            .Where(t => ownedIds.Contains(t.Id) || pairIds.Contains(t.Id)
                        || (t.PairedTenantId != null && ownedIds.Contains(t.PairedTenantId.Value)))
            .OrderBy(t => t.CreatedAtUtc)
            .ToListAsync(ct);

        var candidateIds = candidates.Select(c => c.Id).ToList();
        var users = await db.UserTenants.AsNoTracking()
            .Where(u => candidateIds.Contains(u.TenantId))
            .GroupBy(u => u.TenantId)
            .Select(g => new { g.Key, Count = g.Count() })
            .ToDictionaryAsync(g => g.Key, g => g.Count, ct);
        var paying = (await db.LaBillingSubscriptions.AsNoTracking()
            .Where(b => candidateIds.Contains(b.TenantId) && b.StripeSubscriptionId != null)
            .Select(b => b.TenantId)
            .ToListAsync(ct)).ToHashSet();

        var logDatabases = await ReadLogDatabasesAsync(db, candidateIds, others: false, ct);

        var delete = new List<TenantDeletionTarget>();
        var kept = new List<TenantDeletionKept>();
        foreach (var t in candidates)
        {
            if (protectedIds.Contains(t.Id) || (t.Email != null && protectedEmails.Contains(t.Email.Trim())))
            {
                kept.Add(new TenantDeletionKept(t.Id, t.Name, t.Email, t.Environment, "Protected"));
                if (!ownedIds.Contains(t.Id))
                    blockers.Add($"\"{t.Name}\" is protected and is paired with a tenant of {email}. Unpair them first.");
                else
                    blockers.Add($"\"{t.Name}\" is protected.");
                continue;
            }
            delete.Add(new TenantDeletionTarget(
                t.Id, t.Name, t.Email, t.Environment, t.CreatedAtUtc, users.GetValueOrDefault(t.Id),
                DatabaseOf(t.ConnectionString), t.PairedTenantId, PairedOnly: !ownedIds.Contains(t.Id),
                HasStripeSubscription: paying.Contains(t.Id),
                LogDatabase: logDatabases.TryGetValue(t.Id, out var log) ? log.Name : null));
        }

        if (callerTenantId is { } caller && delete.Any(d => d.Id == caller))
            blockers.Add("You are signed in to one of these tenants. Switch to another tenant first.");

        // Tenants the email only belongs to as a user: listed, never deleted.
        var deleteIds = delete.Select(d => d.Id).Concat(kept.Select(k => k.Id)).ToList();
        var memberOf = await db.UserTenants.AsNoTracking()
            .Where(u => u.Email.ToLower() == email && !deleteIds.Contains(u.TenantId))
            .Select(u => u.TenantId)
            .Distinct()
            .ToListAsync(ct);
        if (memberOf.Count > 0)
        {
            var memberTenants = await db.Tenants.AsNoTracking()
                .Where(t => memberOf.Contains(t.Id))
                .OrderBy(t => t.Name)
                .ToListAsync(ct);
            kept.AddRange(memberTenants.Select(t => new TenantDeletionKept(
                t.Id, t.Name, t.Email, t.Environment, protectedIds.Contains(t.Id) ? "Protected, member only" : "Member only")));
        }

        return new TenantDeletionPreview(email, delete, kept, blockers);
    }

    /// <summary>
    /// Deletes what <see cref="PreviewAsync"/> lists. <paramref name="expectedIds"/> are the ids the staff user saw in the
    /// preview: if the list changed since, nothing is deleted.
    /// </summary>
    public async Task<TenantDeletionReport> DeleteAsync(
        string? emailInput, string? confirm, IReadOnlyCollection<Guid> expectedIds, Guid? callerTenantId, string actor,
        CancellationToken ct)
    {
        var preview = await PreviewAsync(emailInput, callerTenantId, ct);
        var email = preview.Email;
        var typed = (confirm ?? string.Empty).Trim();
        if (!(string.Equals(typed, ConfirmWord, StringComparison.Ordinal) || string.Equals(typed, email, StringComparison.OrdinalIgnoreCase)))
            throw new TenantDeletionException($"Type the email or {ConfirmWord} to confirm.");
        if (preview.Blockers.Count > 0)
            throw new TenantDeletionException(string.Join(" ", preview.Blockers));
        if (preview.Delete.Count == 0)
            throw new TenantDeletionException("There are no tenants to delete for this email.");
        var ids = preview.Delete.Select(d => d.Id).ToHashSet();
        if (!ids.SetEquals(expectedIds))
            throw new TenantDeletionException("The list of tenants changed since the preview. Preview again before deleting.", 409);

        var warnings = new List<string>();
        var rows = new List<TenantDeletionTableCount>();
        var dropped = new List<string>();
        var containers = new List<string>();
        var noContainer = new List<string>();
        var cancelled = new List<string>();
        var idArray = ids.Select(i => i.ToString()).ToArray();

        // Read what the catalog delete removes but later steps still need.
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var tenants = await db.Tenants.AsNoTracking().Where(t => ids.Contains(t.Id)).ToListAsync(ct);
        var subscriptions = await db.LaBillingSubscriptions.AsNoTracking()
            .Where(b => ids.Contains(b.TenantId) && b.StripeSubscriptionId != null)
            .ToListAsync(ct);
        // A database another (kept) tenant still points at is never dropped.
        var sharedDatabases = new HashSet<string>(StringComparer.Ordinal);
        foreach (var other in await db.Tenants.AsNoTracking().Where(t => !ids.Contains(t.Id)).Select(t => t.ConnectionString).ToListAsync(ct))
            if (DatabaseOf(other) is { } name) sharedDatabases.Add(name);
        // Same for log databases: one is shared by an App and its Sandbox, and is dropped only when no kept tenant uses it.
        var logDatabases = await ReadLogDatabasesAsync(db, ids.ToList(), others: false, ct);
        var sharedLogDatabases = (await ReadLogDatabasesAsync(db, ids.ToList(), others: true, ct))
            .Values.Select(l => l.Name).ToHashSet(StringComparer.Ordinal);
        var catalogConnectionString = db.Database.GetConnectionString()
            ?? throw new TenantDeletionException("The catalog connection string is not configured.", 500);
        var catalogDatabase = new NpgsqlConnectionStringBuilder(catalogConnectionString).Database;

        var customersRemoved = 0;
        try
        {
            customersRemoved = await DeleteCatalogRowsAsync(catalogConnectionString, idArray, email, rows, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex, "Tenant delete for {Email} failed in the catalog step; nothing was deleted.", email);
            var failed = new TenantDeletionReport(false, email, preview.Delete, [], 0, [], [], [], [], warnings,
                $"Nothing was deleted: {ex.Message}");
            await AuditAsync(actor, failed, ct);
            return failed;
        }

        // Tenant databases: outside the transaction (DROP DATABASE can't run inside one).
        foreach (var t in tenants)
        {
            var database = DatabaseOf(t.ConnectionString);
            if (database is null)
            {
                warnings.Add($"{t.Name}: no database name in its connection string; nothing dropped.");
                continue;
            }
            if (!TenantDatabasePattern().IsMatch(database) || string.Equals(database, catalogDatabase, StringComparison.OrdinalIgnoreCase))
            {
                warnings.Add($"{t.Name}: database \"{database}\" is not a tenant database; not dropped.");
                continue;
            }
            if (sharedDatabases.Contains(database))
            {
                warnings.Add($"{t.Name}: database \"{database}\" is used by another tenant; not dropped.");
                continue;
            }
            try
            {
                var admin = new NpgsqlConnectionStringBuilder(t.ConnectionString) { Database = "postgres", Pooling = false };
                await using var conn = new NpgsqlConnection(admin.ConnectionString);
                await conn.OpenAsync(ct);
                var exists = await new NpgsqlCommand("SELECT 1 FROM pg_database WHERE datname = @d", conn)
                    { Parameters = { new("d", database) } }.ExecuteScalarAsync(ct) is not null;
                if (!exists)
                {
                    warnings.Add($"{t.Name}: database \"{database}\" was already gone.");
                    continue;
                }
                NpgsqlConnection.ClearAllPools();
                await using var drop = new NpgsqlCommand($"DROP DATABASE IF EXISTS \"{database}\" WITH (FORCE)", conn);
                await drop.ExecuteNonQueryAsync(ct);
                dropped.Add(database);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning(ex, "Tenant delete: dropping database {Database} failed.", database);
                warnings.Add($"{t.Name}: database \"{database}\" was not dropped: {ex.Message}");
            }
        }

        // Log databases (Audit & Logs): once each, on the server their connection string names.
        foreach (var group in logDatabases.GroupBy(l => l.Value.Name, StringComparer.Ordinal))
        {
            var name = group.Key;
            var owner = tenants.FirstOrDefault(t => t.Id == group.First().Key);
            if (!AuditLog.LogDatabaseCreator.NamePattern().IsMatch(name))
            {
                warnings.Add($"Log database \"{name}\" is not a log database name; not dropped.");
                continue;
            }
            if (sharedLogDatabases.Contains(name))
            {
                warnings.Add($"Log database \"{name}\" is used by another tenant; not dropped.");
                continue;
            }
            if (owner is null)
                continue;
            try
            {
                var log = new NpgsqlConnectionStringBuilder(group.First().Value.ConnectionString);
                var admin = new NpgsqlConnectionStringBuilder(owner.ConnectionString)
                    { Host = log.Host, Port = log.Port, Database = "postgres", Pooling = false };
                await using var conn = new NpgsqlConnection(admin.ConnectionString);
                await conn.OpenAsync(ct);
                await using var drop = new NpgsqlCommand($"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)", conn);
                await drop.ExecuteNonQueryAsync(ct);
                dropped.Add(name);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning(ex, "Tenant delete: dropping log database {Database} failed.", name);
                warnings.Add($"Log database \"{name}\" was not dropped: {ex.Message}");
                continue;
            }

            // Its archived months (Parquet files in the audit-archive container) go with it.
            if (!logArchive.IsConfigured)
                continue;
            try
            {
                var (_, kept) = await logArchive.DeleteFolderAsync(name + "/", ct);
                if (kept > 0)
                    warnings.Add($"Log archive of \"{name}\": {kept} file(s) are locked and stay until their lock period ends.");
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning(ex, "Tenant delete: deleting the log archive of {Database} failed.", name);
                warnings.Add($"Log archive of \"{name}\" was not deleted: {ex.Message}");
            }
        }

        // Blob containers: ezts<tenant id without dashes>.
        if (!blobs.IsConfigured)
        {
            warnings.Add("Blob storage is not configured on this server; files were not deleted.");
        }
        else
        {
            foreach (var t in tenants)
            {
                try
                {
                    var container = blobs.GetTenantContainer(t.Id, createIfNotExists: false);
                    var result = await container.DeleteIfExistsAsync(cancellationToken: ct);
                    if (result.Value) containers.Add(container.Name);
                    else noContainer.Add(container.Name);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    logger.LogWarning(ex, "Tenant delete: deleting the blob container of {TenantId} failed.", t.Id);
                    warnings.Add($"{t.Name}: blob container not deleted: {ex.Message}");
                }
            }
        }

        // Stripe subscriptions: cancel now so they don't renew a deleted workspace.
        foreach (var sub in subscriptions.Where(s => s.Status is not "canceled"))
        {
            var name = tenants.FirstOrDefault(t => t.Id == sub.TenantId)?.Name ?? sub.TenantId.ToString();
            if (!stripe.IsConfigured)
            {
                warnings.Add($"{name}: Stripe subscription {sub.StripeSubscriptionId} is still active. Cancel it in the Stripe Dashboard → Customers.");
                continue;
            }
            try
            {
                await stripe.CancelSubscriptionNowAsync(sub.StripeSubscriptionId!, ct);
                cancelled.Add(sub.StripeSubscriptionId!);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning(ex, "Tenant delete: cancelling Stripe subscription {Subscription} failed.", sub.StripeSubscriptionId);
                warnings.Add($"{name}: Stripe subscription {sub.StripeSubscriptionId} was not cancelled ({ex.Message}). Cancel it in the Stripe Dashboard → Customers.");
            }
        }

        var report = new TenantDeletionReport(true, email, preview.Delete, rows, customersRemoved, dropped, containers,
            noContainer, cancelled, warnings, null);
        await AuditAsync(actor, report, ct);
        logger.LogWarning(
            "Staff {Actor} deleted {Count} tenant(s) owned by {Email}: {TenantIds}. Databases dropped: {Databases}. Warnings: {Warnings}",
            actor, ids.Count, email, string.Join(",", idArray), string.Join(",", dropped), warnings.Count);
        return report;
    }

    /// <summary>
    /// One transaction: license keys and approvals of the tenants' deployments, then every table with a TenantId or
    /// tenant_id column (several passes, so child tables go before parents), then the tenants, then License Center
    /// customers of the email that have no deployment left. Returns the number of customers removed.
    /// </summary>
    private async Task<int> DeleteCatalogRowsAsync(
        string connectionString, string[] ids, string email, List<TenantDeletionTableCount> rows, CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(connectionString);
        await conn.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        async Task<long> Exec(string sql, params NpgsqlParameter[] ps)
        {
            await using var cmd = new NpgsqlCommand(sql, conn, tx);
            cmd.Parameters.AddRange(ps);
            return await cmd.ExecuteNonQueryAsync(ct);
        }

        async Task<bool> TableExists(string name)
        {
            await using var cmd = new NpgsqlCommand("SELECT to_regclass(@n) IS NOT NULL", conn, tx) { Parameters = { new("n", name) } };
            return (bool)(await cmd.ExecuteScalarAsync(ct))!;
        }

        var counts = new Dictionary<string, long>(StringComparer.Ordinal);
        void Add(string table, long n)
        {
            if (n > 0) counts[table] = counts.GetValueOrDefault(table) + n;
        }

        if (await TableExists("license_authority.la_license_keys") && await TableExists("license_authority.la_deployments"))
        {
            if (await TableExists("license_authority.la_approvals"))
                Add("license_authority.la_approvals", await Exec("""
                    DELETE FROM license_authority.la_approvals WHERE key_id IN (
                        SELECT k.key_id FROM license_authority.la_license_keys k
                        JOIN license_authority.la_deployments d ON d.deployment_id = k.deployment_id
                        WHERE d.tenant_id::text = ANY (@ids))
                    """, new NpgsqlParameter("ids", ids)));
            Add("license_authority.la_license_keys", await Exec("""
                DELETE FROM license_authority.la_license_keys WHERE deployment_id IN (
                    SELECT deployment_id FROM license_authority.la_deployments WHERE tenant_id::text = ANY (@ids))
                """, new NpgsqlParameter("ids", ids)));
        }

        var tables = new List<(string Schema, string Table, string Column)>();
        await using (var list = new NpgsqlCommand("""
            SELECT c.table_schema, c.table_name, c.column_name
            FROM information_schema.columns c
            JOIN information_schema.tables tb
              ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
            WHERE lower(c.column_name) IN ('tenantid', 'tenant_id')
              AND c.table_schema NOT IN ('pg_catalog', 'information_schema') AND c.table_schema NOT LIKE 'pg_temp%'
              AND NOT (c.table_schema = 'catalog' AND c.table_name = 'Tenants')
            ORDER BY c.table_schema, c.table_name
            """, conn, tx))
        await using (var reader = await list.ExecuteReaderAsync(ct))
            while (await reader.ReadAsync(ct))
                tables.Add((reader.GetString(0), reader.GetString(1), reader.GetString(2)));

        var pending = tables;
        for (var pass = 1; pass <= MaxPasses && pending.Count > 0; pass++)
        {
            var blocked = new List<(string Schema, string Table, string Column)>();
            foreach (var t in pending)
            {
                await tx.SaveAsync("tbl", ct);
                try
                {
                    var n = await Exec(
                        $"DELETE FROM {Quote(t.Schema)}.{Quote(t.Table)} WHERE {Quote(t.Column)}::text = ANY (@ids)",
                        new NpgsqlParameter("ids", ids));
                    await tx.ReleaseAsync("tbl", ct);
                    Add($"{t.Schema}.{t.Table}", n);
                }
                catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.ForeignKeyViolation)
                {
                    await tx.RollbackAsync("tbl", ct);
                    blocked.Add(t);
                }
            }
            pending = blocked;
        }
        if (pending.Count > 0)
            throw new TenantDeletionException(
                $"{pending.Count} table(s) are still blocked by foreign keys: {string.Join(", ", pending.Select(p => $"{p.Schema}.{p.Table}"))}.");

        await Exec("""UPDATE catalog."Tenants" SET "PairedTenantId" = NULL WHERE "Id"::text = ANY (@ids)""", new NpgsqlParameter("ids", ids));
        // Kept tenants that still point at a deleted partner.
        await Exec("""UPDATE catalog."Tenants" SET "PairedTenantId" = NULL WHERE "PairedTenantId"::text = ANY (@ids)""", new NpgsqlParameter("ids", ids));
        Add("catalog.Tenants", await Exec("""DELETE FROM catalog."Tenants" WHERE "Id"::text = ANY (@ids)""", new NpgsqlParameter("ids", ids)));

        var customers = 0;
        if (await TableExists("license_authority.la_customers") && await TableExists("license_authority.la_entities"))
        {
            Add("license_authority.la_entities", await Exec("""
                DELETE FROM license_authority.la_entities e USING license_authority.la_customers c
                WHERE e.customer_id = c.customer_id AND lower(c.contact_email) = @email
                  AND NOT EXISTS (SELECT 1 FROM license_authority.la_deployments d
                                  JOIN license_authority.la_entities e2 ON e2.entity_id = d.entity_id
                                  WHERE e2.customer_id = c.customer_id)
                """, new NpgsqlParameter("email", email)));
            customers = (int)await Exec("""
                DELETE FROM license_authority.la_customers c
                WHERE lower(c.contact_email) = @email
                  AND NOT EXISTS (SELECT 1 FROM license_authority.la_entities e WHERE e.customer_id = c.customer_id)
                """, new NpgsqlParameter("email", email));
            Add("license_authority.la_customers", customers);
        }

        await tx.CommitAsync(ct);
        rows.AddRange(counts.OrderBy(c => c.Key).Select(c => new TenantDeletionTableCount(c.Key, c.Value)));
        return customers;
    }

    /// <summary>Audit entry in <c>license_authority.la_audit_log</c> (it has no tenant column, so it survives the delete).</summary>
    private async Task AuditAsync(string actor, TenantDeletionReport report, CancellationToken ct)
    {
        try
        {
            await using var db = await dbFactory.CreateDbContextAsync(ct);
            db.LaAuditLog.Add(new LaAuditEntry
            {
                At = DateTime.UtcNow,
                Actor = actor,
                Action = report.Ok ? "tenant.deleted" : "tenant.delete_failed",
                DetailJson = JsonSerializer.Serialize(new
                {
                    email = report.Email,
                    tenants = report.Tenants.Select(t => new { t.Id, t.Name, t.Environment, t.Database }),
                    rows = report.Rows,
                    report.LicenseCustomersRemoved,
                    report.DatabasesDropped,
                    report.ContainersDeleted,
                    report.ContainersNotFound,
                    report.SubscriptionsCancelled,
                    report.Warnings,
                    report.Error,
                }),
            });
            await db.SaveChangesAsync(ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex, "Tenant delete audit entry could not be written for {Email}.", report.Email);
        }
    }

    private static string Quote(string identifier) => "\"" + identifier.Replace("\"", "\"\"") + "\"";

    /// <summary>
    /// Log database name and connection of the given tenants (<paramref name="others"/> = false) or of every other tenant
    /// (true). Plain SQL: the columns exist only once scripts/2026-12-14_catalog_audit_log_database.sql has run; before
    /// that there are no log databases and this returns nothing.
    /// </summary>
    private static async Task<Dictionary<Guid, (string Name, string ConnectionString)>> ReadLogDatabasesAsync(
        CatalogDbContext db, IReadOnlyCollection<Guid> ids, bool others, CancellationToken ct)
    {
        var result = new Dictionary<Guid, (string, string)>();
        var conn = (NpgsqlConnection)db.Database.GetDbConnection();
        var opened = conn.State != System.Data.ConnectionState.Open;
        if (opened)
            await conn.OpenAsync(ct);
        try
        {
            await using var cmd = new NpgsqlCommand(
                $"""
                SELECT "Id", "LogDatabaseName", "LogConnectionString" FROM catalog."Tenants"
                WHERE "LogDatabaseName" IS NOT NULL AND "LogConnectionString" IS NOT NULL
                  AND {(others ? "NOT" : "")} ("Id" = ANY(@ids))
                """, conn);
            cmd.Parameters.AddWithValue("ids", ids.ToArray());
            await using var reader = await cmd.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct))
                result[reader.GetGuid(0)] = (reader.GetString(1), reader.GetString(2));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedColumn)
        {
        }
        finally
        {
            if (opened)
                await conn.CloseAsync();
        }
        return result;
    }

    internal static string? DatabaseOf(string? connectionString)
    {
        if (string.IsNullOrWhiteSpace(connectionString)) return null;
        try
        {
            var name = new NpgsqlConnectionStringBuilder(connectionString).Database;
            return string.IsNullOrWhiteSpace(name) ? null : name;
        }
        catch (ArgumentException)
        {
            return null;
        }
    }
}
