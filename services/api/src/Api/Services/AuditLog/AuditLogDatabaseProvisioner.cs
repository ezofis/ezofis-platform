using Hangfire;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.AuditLog;

public interface IAuditLogDatabaseProvisioner
{
    /// <summary>
    /// Gives the tenant a log database: its App/Sandbox partner's when the partner has one, otherwise a new one that both
    /// share. <paramref name="pairedTenantId"/> is the partner when the catalog does not link them yet (signup of a sandbox
    /// of an App, or of the App of a sandbox). Does nothing while <see cref="AuditLogDatabaseOptions.Enabled"/> is off.
    /// </summary>
    Task EnsureForTenantAsync(Guid tenantId, Guid? pairedTenantId, CancellationToken cancellationToken);
}

/// <summary>
/// Writes <c>catalog."Tenants"."LogDatabaseName"</c> / <c>"LogConnectionString"</c> with plain SQL, not EF: the columns
/// come from <c>scripts/2026-12-14_catalog_audit_log_database.sql</c>, and mapping them in EF would break every catalog
/// query on a server where that script has not run yet.
/// </summary>
public sealed class AuditLogDatabaseProvisioner(
    IDbContextFactory<CatalogDbContext> catalogFactory,
    ILogDatabaseCreator creator,
    IOptions<AuditLogDatabaseOptions> options,
    ILogger<AuditLogDatabaseProvisioner> logger) : IAuditLogDatabaseProvisioner
{
    private sealed record Row(Guid Id, string ConnectionString, Guid? PairedTenantId, string Environment,
        string? LogDatabaseName, string? LogConnectionString);

    [Queue("tenant-ops")]
    [AutomaticRetry(Attempts = 3)]
    public async Task EnsureForTenantAsync(Guid tenantId, Guid? pairedTenantId, CancellationToken cancellationToken)
    {
        if (!options.Value.Enabled)
            return;

        await using var db = await catalogFactory.CreateDbContextAsync(cancellationToken);
        var catalogConnectionString = db.Database.GetConnectionString()
            ?? throw new InvalidOperationException("The catalog connection string is not configured.");
        await using var conn = new NpgsqlConnection(catalogConnectionString);
        await conn.OpenAsync(cancellationToken);

        List<Row> rows;
        try
        {
            rows = await ReadAsync(conn, tenantId, pairedTenantId, cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedColumn)
        {
            logger.LogWarning("catalog.Tenants has no LogDatabaseName column: run scripts/2026-12-14_catalog_audit_log_database.sql.");
            return;
        }

        var self = rows.FirstOrDefault(r => r.Id == tenantId);
        if (self is null)
        {
            logger.LogWarning("Log database: tenant {TenantId} is not in the catalog.", tenantId);
            return;
        }
        if (self.LogDatabaseName is not null)
            return;

        // App and Sandbox jobs can run at once (and on two API instances): one lock per pair.
        var partnerId = pairedTenantId ?? self.PairedTenantId;
        var pairKey = partnerId is { } p && p.CompareTo(tenantId) < 0 ? p : tenantId;
        await ExecAsync(conn, "SELECT pg_advisory_lock(hashtext(@k))", pairKey, cancellationToken);
        try
        {
            rows = await ReadAsync(conn, tenantId, pairedTenantId, cancellationToken);
            self = rows.First(r => r.Id == tenantId);
            var partner = partnerId is { } pid ? rows.FirstOrDefault(r => r.Id == pid) : null;
            if (self.LogDatabaseName is not null)
                return;

            string name, connectionString;
            if (partner?.LogDatabaseName is { } shared && partner.LogConnectionString is { } sharedConn)
            {
                (name, connectionString) = (shared, sharedConn);
            }
            else
            {
                // Named after the App's database; a sign-up that starts in a sandbox uses the sandbox's.
                var anchor = partner is { Environment: TenantEnvironment.Live } ? partner : self;
                name = LogDatabaseCreator.NameFor(DatabaseOf(anchor.ConnectionString), anchor.Id);
                connectionString = await creator.EnsureAsync(self.ConnectionString, name, cancellationToken);
            }

            await using var update = new NpgsqlCommand(
                """
                UPDATE catalog."Tenants" SET "LogDatabaseName" = @n, "LogConnectionString" = @c
                WHERE "Id" = ANY(@ids) AND "LogDatabaseName" IS NULL
                """, conn);
            update.Parameters.AddWithValue("n", name);
            update.Parameters.AddWithValue("c", connectionString);
            update.Parameters.AddWithValue("ids", partner is null ? new[] { self.Id } : new[] { self.Id, partner.Id });
            var updated = await update.ExecuteNonQueryAsync(cancellationToken);
            logger.LogInformation("Log database {LogDatabase} set on {Count} tenant(s) for {TenantId}.", name, updated, tenantId);
        }
        finally
        {
            await ExecAsync(conn, "SELECT pg_advisory_unlock(hashtext(@k))", pairKey, CancellationToken.None);
        }
    }

    /// <summary>The tenant, the partner it was given, and the partner the catalog links it to.</summary>
    private static async Task<List<Row>> ReadAsync(NpgsqlConnection conn, Guid tenantId, Guid? pairedTenantId, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            """
            SELECT "Id", "ConnectionString", "PairedTenantId", "Environment", "LogDatabaseName", "LogConnectionString"
            FROM catalog."Tenants"
            WHERE "Id" = ANY(@ids)
               OR "Id" = (SELECT t."PairedTenantId" FROM catalog."Tenants" t WHERE t."Id" = @id)
            """, conn);
        cmd.Parameters.AddWithValue("ids", pairedTenantId is { } p ? new[] { tenantId, p } : new[] { tenantId });
        cmd.Parameters.AddWithValue("id", tenantId);
        var rows = new List<Row>();
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            rows.Add(new Row(
                reader.GetGuid(0),
                reader.GetString(1),
                reader.IsDBNull(2) ? null : reader.GetGuid(2),
                reader.GetString(3),
                reader.IsDBNull(4) ? null : reader.GetString(4),
                reader.IsDBNull(5) ? null : reader.GetString(5)));
        }
        return rows;
    }

    private static async Task ExecAsync(NpgsqlConnection conn, string sql, Guid key, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(sql, conn);
        cmd.Parameters.AddWithValue("k", "audit-log-db:" + key.ToString("N"));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static string? DatabaseOf(string connectionString)
    {
        try
        {
            return new NpgsqlConnectionStringBuilder(connectionString).Database;
        }
        catch (ArgumentException)
        {
            return null;
        }
    }
}
