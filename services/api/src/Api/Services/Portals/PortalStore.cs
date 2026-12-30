using System.Collections.Concurrent;
using System.Security.Cryptography;
using Npgsql;

namespace SaaSApp.Api.Services.Portals;

/// <summary>
/// SQL for <c>portal.*</c> in the catalog database (<c>scripts/postgres/CreatePortals.sql</c>). Every statement filters by
/// tenant. Each write also rewrites the owner's old <c>catalog."PortalJsonSnapshots"</c> blob (published portals only) in
/// the same transaction, so redeploying an older API loses nothing.
/// </summary>
public sealed class PortalStore : IPortalStore
{
    public const string SchemaScript = "CreatePortals.sql";
    private const string Columns = "portal_id, tenant_id, owner_user_id, number, slug, state, record, pages, version";

    private static readonly ConcurrentDictionary<string, byte> SchemaApplied = new(StringComparer.Ordinal);
    private static readonly ConcurrentDictionary<string, byte> Migrated = new(StringComparer.Ordinal);
    private static readonly SemaphoreSlim SchemaGate = new(1, 1);

    private readonly string _connectionString;
    private readonly ILogger<PortalStore> _logger;

    public PortalStore(IConfiguration configuration, ILogger<PortalStore> logger)
        : this(configuration.GetConnectionString("DefaultConnection")
               ?? configuration.GetConnectionString("CatalogConnection")
               ?? throw new InvalidOperationException("Catalog connection string not configured."), logger)
    {
    }

    public PortalStore(string connectionString, ILogger<PortalStore> logger)
    {
        _connectionString = connectionString;
        _logger = logger;
    }

    public async Task EnsureMigratedAsync(Guid tenantId, bool forWrite, CancellationToken cancellationToken)
    {
        var key = $"{_connectionString}|{tenantId:N}";
        if (Migrated.ContainsKey(key))
            return;

        await EnsureSchemaAsync(cancellationToken);
        await using var conn = await OpenAsync(cancellationToken);
        await using var tx = await conn.BeginTransactionAsync(cancellationToken);
        // One migration per organization at a time, across API instances.
        await ExecAsync(conn, "SELECT pg_advisory_xact_lock(hashtextextended(@t::text, 5812))", cancellationToken, ("t", tenantId));
        await using (var check = Command(conn, "SELECT 1 FROM portal.migrations WHERE tenant_id = @t", ("t", tenantId)))
        {
            if (await check.ExecuteScalarAsync(cancellationToken) != null)
            {
                await tx.CommitAsync(cancellationToken);
                Migrated[key] = 1;
                return;
            }
        }

        var blobs = new List<(Guid UserId, string Json)>();
        await using (var read = Command(conn,
                         """
                         SELECT DISTINCT ON ("UserId") "UserId", "PortalJson" FROM catalog."PortalJsonSnapshots"
                         WHERE "TenantId" = @t AND "IsDeleted" = false
                         ORDER BY "UserId", COALESCE("ModifiedAtUtc", "CreatedAtUtc") DESC
                         """, ("t", tenantId)))
        await using (var reader = await read.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
                blobs.Add((reader.GetGuid(0), reader.GetString(1)));
        }

        // Nothing saved yet: leave no mark on a read, so a request with a made-up tenant id stores nothing.
        if (blobs.Count == 0 && !forWrite)
        {
            await tx.CommitAsync(cancellationToken);
            return;
        }

        int count = 0, skipped = 0;
        var slugs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (userId, json) in blobs)
        {
            await ExecAsync(conn,
                "INSERT INTO portal.legacy_backup (tenant_id, user_id, portal_json) VALUES (@t, @u, @j) ON CONFLICT DO NOTHING",
                cancellationToken, ("t", tenantId), ("u", userId), ("j", json));
            var parsed = PortalLegacy.Parse(json);
            skipped += parsed.Skipped;
            foreach (var (number, record) in parsed.Portals)
            {
                var row = new PortalRow(Guid.NewGuid(), tenantId, userId, number,
                    PortalLegacy.UniqueSlug(PortalLegacy.Text(record["name"]), slugs),
                    PortalRow.Published, record.ToJsonString(), "[]", 1);
                await InsertRowAsync(conn, row, cancellationToken);
                count++;
            }
        }

        await ExecAsync(conn, "INSERT INTO portal.migrations (tenant_id, portals, skipped) VALUES (@t, @p, @s)",
            cancellationToken, ("t", tenantId), ("p", count), ("s", skipped));
        await tx.CommitAsync(cancellationToken);
        Migrated[key] = 1;
        if (count > 0 || skipped > 0)
            _logger.LogInformation("Portal migration for {TenantId}: {Count} portals copied, {Skipped} entries skipped.", tenantId, count, skipped);
    }

    public async Task<IReadOnlyList<PortalRow>> ListAsync(Guid tenantId, Guid? ownerUserId, CancellationToken cancellationToken)
    {
        await EnsureSchemaAsync(cancellationToken);
        await using var conn = await OpenAsync(cancellationToken);
        var owner = ownerUserId is null ? "" : " AND owner_user_id = @u";
        await using var cmd = Command(conn,
            $"SELECT {Columns} FROM portal.portals WHERE tenant_id = @t AND deleted_at IS NULL{owner} ORDER BY number DESC, created_at DESC",
            ("t", tenantId), ("u", ownerUserId ?? Guid.Empty));
        var rows = new List<PortalRow>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            rows.Add(Read(reader));
        return rows;
    }

    public async Task<IReadOnlyList<Guid>> OwnersOfNumberAsync(Guid tenantId, long number, CancellationToken cancellationToken)
    {
        await EnsureSchemaAsync(cancellationToken);
        await using var conn = await OpenAsync(cancellationToken);
        // Deleted portals count, so an old number is never handed to someone else's portal.
        await using var cmd = Command(conn,
            "SELECT owner_user_id FROM portal.portals WHERE tenant_id = @t AND number = @n",
            ("t", tenantId), ("n", number));
        var owners = new List<Guid>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            owners.Add(reader.GetGuid(0));
        return owners;
    }

    public async Task<IReadOnlySet<long>> SharedNumbersAsync(Guid tenantId, CancellationToken cancellationToken)
    {
        await EnsureSchemaAsync(cancellationToken);
        await using var conn = await OpenAsync(cancellationToken);
        await using var cmd = Command(conn,
            "SELECT number FROM portal.portals WHERE tenant_id = @t GROUP BY number HAVING COUNT(*) > 1",
            ("t", tenantId));
        var numbers = new HashSet<long>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            numbers.Add(reader.GetInt64(0));
        return numbers;
    }

    public async Task<PortalRow?> GetAsync(Guid tenantId, Guid portalId, CancellationToken cancellationToken)
    {
        await EnsureSchemaAsync(cancellationToken);
        await using var conn = await OpenAsync(cancellationToken);
        await using var cmd = Command(conn,
            $"SELECT {Columns} FROM portal.portals WHERE tenant_id = @t AND portal_id = @p AND deleted_at IS NULL",
            ("t", tenantId), ("p", portalId));
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? Read(reader) : null;
    }

    public async Task<PortalRow?> FindByKeyAsync(Guid portalId, CancellationToken cancellationToken)
    {
        await EnsureSchemaAsync(cancellationToken);
        await using var conn = await OpenAsync(cancellationToken);
        await using var cmd = Command(conn,
            $"SELECT {Columns} FROM portal.portals WHERE portal_id = @p AND deleted_at IS NULL",
            ("p", portalId));
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? Read(reader) : null;
    }

    public async Task<PortalRow> InsertAsync(PortalRow row, Func<long, string> recordFor, CancellationToken cancellationToken)
    {
        await EnsureSchemaAsync(cancellationToken);
        await using var conn = await OpenAsync(cancellationToken);
        await using var tx = await conn.BeginTransactionAsync(cancellationToken);
        await LockOwnerAsync(conn, row.TenantId, row.OwnerUserId, cancellationToken);
        // Numbers are unique in the organization, so a link needs no owner. One insert at a time per organization.
        await ExecAsync(conn, "SELECT pg_advisory_xact_lock(hashtextextended(@t::text, 5814))", cancellationToken, ("t", row.TenantId));
        await using var next = Command(conn,
            "SELECT COALESCE(MAX(number), 0) + 1 FROM portal.portals WHERE tenant_id = @t",
            ("t", row.TenantId));
        var number = Convert.ToInt64(await next.ExecuteScalarAsync(cancellationToken));
        var stored = row with { Number = number, Record = recordFor(number), Version = 1 };
        try
        {
            await InsertRowAsync(conn, stored, cancellationToken);
        }
        catch (PostgresException ex) when (ex.ConstraintName == "ux_portals_slug")
        {
            throw SlugTaken();
        }

        await MirrorAsync(conn, row.TenantId, row.OwnerUserId, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return stored;
    }

    public async Task<bool> UpdateAsync(PortalRow row, bool delete, CancellationToken cancellationToken)
    {
        await EnsureSchemaAsync(cancellationToken);
        await using var conn = await OpenAsync(cancellationToken);
        await using var tx = await conn.BeginTransactionAsync(cancellationToken);
        await LockOwnerAsync(conn, row.TenantId, row.OwnerUserId, cancellationToken);
        await using var cmd = Command(conn,
            $"""
             UPDATE portal.portals
             SET slug = @slug, state = @state, record = @record, pages = @pages, version = version + 1, updated_at = now(),
                 deleted_at = {(delete ? "now()" : "NULL")}
             WHERE tenant_id = @t AND portal_id = @p AND version = @v AND deleted_at IS NULL
             """,
            ("slug", row.Slug), ("state", row.State), ("record", row.Record), ("pages", row.Pages),
            ("t", row.TenantId), ("p", row.PortalId), ("v", row.Version));
        int changed;
        try
        {
            changed = await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        catch (PostgresException ex) when (ex.ConstraintName == "ux_portals_slug")
        {
            throw SlugTaken();
        }

        if (changed == 0)
            return false;
        await MirrorAsync(conn, row.TenantId, row.OwnerUserId, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return true;
    }

    private static PortalException SlugTaken() => new(409, "slug_taken", "Another portal already uses this slug.");

    private static Task LockOwnerAsync(NpgsqlConnection conn, Guid tenantId, Guid userId, CancellationToken ct) =>
        ExecAsync(conn, "SELECT pg_advisory_xact_lock(hashtextextended(@t::text || @u::text, 5813))", ct, ("t", tenantId), ("u", userId));

    private static async Task MirrorAsync(NpgsqlConnection conn, Guid tenantId, Guid userId, CancellationToken ct)
    {
        var records = new List<string>();
        await using (var cmd = Command(conn,
                         "SELECT record FROM portal.portals WHERE tenant_id = @t AND owner_user_id = @u AND deleted_at IS NULL AND state = 'published' ORDER BY number DESC",
                         ("t", tenantId), ("u", userId)))
        await using (var reader = await cmd.ExecuteReaderAsync(ct))
        {
            while (await reader.ReadAsync(ct))
                records.Add(reader.GetString(0));
        }

        await ExecAsync(conn,
            """
            INSERT INTO catalog."PortalJsonSnapshots" ("Id", "Token", "TenantId", "UserId", "PortalJson", "CreatedAtUtc", "ModifiedAtUtc", "IsDeleted")
            VALUES (@id, @token, @t, @u, @j, now(), now(), false)
            ON CONFLICT ("TenantId", "UserId") WHERE "IsDeleted" = false
            DO UPDATE SET "PortalJson" = EXCLUDED."PortalJson", "ModifiedAtUtc" = now()
            """,
            ct, ("id", Guid.NewGuid()), ("token", Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant()),
            ("t", tenantId), ("u", userId), ("j", PortalLegacy.ToBlob(records)));
    }

    private static Task InsertRowAsync(NpgsqlConnection conn, PortalRow row, CancellationToken ct) =>
        ExecAsync(conn,
            $"INSERT INTO portal.portals ({Columns}) VALUES (@p, @t, @u, @n, @slug, @state, @record, @pages, @v)",
            ct, ("p", row.PortalId), ("t", row.TenantId), ("u", row.OwnerUserId), ("n", row.Number), ("slug", row.Slug),
            ("state", row.State), ("record", row.Record), ("pages", row.Pages), ("v", row.Version));

    private static PortalRow Read(NpgsqlDataReader r) =>
        new(r.GetGuid(0), r.GetGuid(1), r.GetGuid(2), r.GetInt64(3), r.GetString(4), r.GetString(5), r.GetString(6), r.GetString(7), r.GetInt32(8));

    private async Task EnsureSchemaAsync(CancellationToken ct)
    {
        if (SchemaApplied.ContainsKey(_connectionString))
            return;
        await SchemaGate.WaitAsync(ct);
        try
        {
            if (SchemaApplied.ContainsKey(_connectionString))
                return;
            await using var conn = await OpenAsync(ct);
            await ExecAsync(conn, LoadScript(), ct);
            SchemaApplied[_connectionString] = 1;
        }
        finally
        {
            SchemaGate.Release();
        }
    }

    public static string LoadScript()
    {
        using var stream = typeof(PortalStore).Assembly.GetManifestResourceStream(SchemaScript)
            ?? throw new InvalidOperationException($"Portal SQL script not embedded: {SchemaScript}");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken ct)
    {
        var conn = new NpgsqlConnection(_connectionString);
        await conn.OpenAsync(ct);
        return conn;
    }

    private static NpgsqlCommand Command(NpgsqlConnection conn, string sql, params (string Name, object Value)[] parameters)
    {
        var cmd = new NpgsqlCommand(sql, conn) { CommandTimeout = 120 };
        foreach (var (name, value) in parameters)
            cmd.Parameters.AddWithValue(name, value);
        return cmd;
    }

    private static async Task ExecAsync(NpgsqlConnection conn, string sql, CancellationToken ct, params (string Name, object Value)[] parameters)
    {
        await using var cmd = Command(conn, sql, parameters);
        await cmd.ExecuteNonQueryAsync(ct);
    }
}
