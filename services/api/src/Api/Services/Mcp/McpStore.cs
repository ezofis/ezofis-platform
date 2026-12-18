using System.Collections.Concurrent;
using Npgsql;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Services.Mcp;

/// <summary>An organization's MCP settings (tenant DB <c>mcp.settings</c>).</summary>
public sealed record McpSettings(
    bool Enabled,
    string? AcknowledgedByName,
    string? AcknowledgedByEmail,
    DateTime? AcknowledgedAtUtc,
    IReadOnlyList<string> ToolsetsAllowed,
    bool ReadOnlyKeys)
{
    /// <summary>What an organization has before an admin saves anything: off, every toolset allowed.</summary>
    public static McpSettings Default { get; } = new(false, null, null, null, McpToolsets.All, false);
}

/// <summary>A role and whether it holds the <c>mcp</c> category.</summary>
public sealed record McpRole(Guid Id, string Name, bool Allowed);

/// <summary>An MCP key of the organization, for the admin list. Never the key itself.</summary>
public sealed record McpKeyRow(
    Guid Id,
    string Email,
    string KeyHint,
    string? KeyLabel,
    string Scope,
    DateTime CreatedAtUtc,
    DateTime? ExpiresAtUtc,
    DateTime? LastUsedAtUtc,
    string? LastClient);

/// <summary>One MCP call from the usage log.</summary>
public sealed record McpActivityRow(
    DateTime RequestedAtUtc,
    string Email,
    string KeyHint,
    string? Tool,
    string? Client,
    string HttpMethod,
    string Endpoint,
    int StatusCode,
    long DurationMs);

/// <summary>
/// SQL for the MCP tables in a tenant database (<c>scripts/postgres/CreateMcpSettings.sql</c>, applied once per tenant per
/// process) and for the MCP parts of the shared tables (roles, playground keys, usage log).
/// </summary>
public static class McpStore
{
    public const string PermissionKey = "mcp";
    public const string SchemaScript = "CreateMcpSettings.sql";

    private static readonly ConcurrentDictionary<string, byte> Applied = new(StringComparer.Ordinal);
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> Locks = new(StringComparer.Ordinal);

    private const string McpScopes = "('mcp', 'mcp-read')";

    public static async Task EnsureSchemaAsync(Guid tenantId, string connectionString, CancellationToken ct)
    {
        var key = tenantId.ToString("N");
        if (Applied.ContainsKey(key))
            return;

        var gate = Locks.GetOrAdd(key, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(ct);
        try
        {
            if (Applied.ContainsKey(key))
                return;
            await using var conn = await OpenAsync(connectionString, ct);
            await using var cmd = new NpgsqlCommand(LoadScript(), conn) { CommandTimeout = 120 };
            await cmd.ExecuteNonQueryAsync(ct);
            Applied[key] = 1;
        }
        finally
        {
            gate.Release();
        }
    }

    public static string LoadScript()
    {
        using var stream = typeof(McpStore).Assembly.GetManifestResourceStream(SchemaScript)
            ?? throw new InvalidOperationException($"MCP SQL script not embedded: {SchemaScript}");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    public static async Task<McpSettings> GetSettingsAsync(string connectionString, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connectionString, ct);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT "Enabled", "AcknowledgedByName", "AcknowledgedByEmail", "AcknowledgedAtUtc", "ToolsetsAllowed", "ReadOnlyKeys"
              FROM mcp.settings WHERE "Id" = 1
            """, conn);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        if (!await r.ReadAsync(ct))
            return McpSettings.Default;
        return new McpSettings(
            r.GetBoolean(0),
            r.IsDBNull(1) ? null : r.GetString(1),
            r.IsDBNull(2) ? null : r.GetString(2),
            r.IsDBNull(3) ? null : r.GetDateTime(3),
            r.IsDBNull(4) ? McpToolsets.All : McpToolsets.Clean(r.GetFieldValue<string[]>(4)),
            r.GetBoolean(5));
    }

    public static async Task SaveSettingsAsync(string connectionString, McpSettings settings, string updatedByEmail, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connectionString, ct);
        await using var cmd = new NpgsqlCommand(
            """
            INSERT INTO mcp.settings ("Id", "Enabled", "AcknowledgedByName", "AcknowledgedByEmail", "AcknowledgedAtUtc",
                                      "ToolsetsAllowed", "ReadOnlyKeys", "UpdatedByEmail", "UpdatedAtUtc")
            VALUES (1, @enabled, @ackName, @ackEmail, @ackAt, @toolsets, @readOnly, @by, now())
            ON CONFLICT ("Id") DO UPDATE SET
                "Enabled" = EXCLUDED."Enabled",
                "AcknowledgedByName" = EXCLUDED."AcknowledgedByName",
                "AcknowledgedByEmail" = EXCLUDED."AcknowledgedByEmail",
                "AcknowledgedAtUtc" = EXCLUDED."AcknowledgedAtUtc",
                "ToolsetsAllowed" = EXCLUDED."ToolsetsAllowed",
                "ReadOnlyKeys" = EXCLUDED."ReadOnlyKeys",
                "UpdatedByEmail" = EXCLUDED."UpdatedByEmail",
                "UpdatedAtUtc" = EXCLUDED."UpdatedAtUtc"
            """, conn);
        cmd.Parameters.AddWithValue("@enabled", settings.Enabled);
        cmd.Parameters.AddWithValue("@ackName", (object?)settings.AcknowledgedByName ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@ackEmail", (object?)settings.AcknowledgedByEmail ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@ackAt", (object?)settings.AcknowledgedAtUtc ?? DBNull.Value);
        // Every toolset allowed is stored as NULL, so toolsets added later are allowed too.
        var all = settings.ToolsetsAllowed.Count == McpToolsets.All.Count;
        cmd.Parameters.Add(new NpgsqlParameter("@toolsets", NpgsqlTypes.NpgsqlDbType.Array | NpgsqlTypes.NpgsqlDbType.Text)
        {
            Value = all ? DBNull.Value : settings.ToolsetsAllowed.ToArray()
        });
        cmd.Parameters.AddWithValue("@readOnly", settings.ReadOnlyKeys);
        cmd.Parameters.AddWithValue("@by", updatedByEmail);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    /// <summary>The person's chosen toolsets, or null when they never chose.</summary>
    public static async Task<IReadOnlyList<string>?> GetUserToolsetsAsync(string connectionString, string email, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connectionString, ct);
        await using var cmd = new NpgsqlCommand("""SELECT "Toolsets" FROM mcp.user_toolsets WHERE "Email" = @email""", conn);
        cmd.Parameters.AddWithValue("@email", email.Trim().ToLowerInvariant());
        var value = await cmd.ExecuteScalarAsync(ct);
        return value is string[] names ? McpToolsets.Clean(names) : null;
    }

    public static async Task SetUserToolsetsAsync(string connectionString, string email, IReadOnlyList<string> toolsets, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connectionString, ct);
        await using var cmd = new NpgsqlCommand(
            """
            INSERT INTO mcp.user_toolsets ("Email", "Toolsets", "UpdatedAtUtc") VALUES (@email, @toolsets, now())
            ON CONFLICT ("Email") DO UPDATE SET "Toolsets" = EXCLUDED."Toolsets", "UpdatedAtUtc" = EXCLUDED."UpdatedAtUtc"
            """, conn);
        cmd.Parameters.AddWithValue("@email", email.Trim().ToLowerInvariant());
        cmd.Parameters.AddWithValue("@toolsets", toolsets.ToArray());
        await cmd.ExecuteNonQueryAsync(ct);
    }

    /// <summary>True when one of the person's (not deleted) roles is Admin or holds the <c>mcp</c> category.</summary>
    public static async Task<bool> HasPermissionAsync(string connectionString, string email, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connectionString, ct);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT EXISTS (
                SELECT 1
                  FROM users."Users" u
                  JOIN users."UserRoles" ur ON ur."UserId" = u."Id"
                  JOIN users."Roles" r ON r."Id" = ur."RoleId" AND r."IsDeleted" = false
                 WHERE lower(u."Email") = lower(@email) AND u."IsDeleted" = false
                   -- Admin always has it; every other role needs the category (Settings > Roles).
                   AND (r."Name" = 'Admin'
                        OR EXISTS (SELECT 1 FROM users."RolePermissions" rp
                                    WHERE rp."RoleId" = r."Id" AND lower(rp."PermissionKey") = 'mcp')))
            """, conn);
        cmd.Parameters.AddWithValue("@email", email.Trim());
        return await cmd.ExecuteScalarAsync(ct) is true;
    }

    /// <summary>The person's permission categories (for the session answer).</summary>
    public static async Task<IReadOnlyList<string>> GetCategoriesAsync(string connectionString, string email, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connectionString, ct);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT DISTINCT lower(rp."PermissionKey")
              FROM users."Users" u
              JOIN users."UserRoles" ur ON ur."UserId" = u."Id"
              JOIN users."Roles" r ON r."Id" = ur."RoleId" AND r."IsDeleted" = false
              JOIN users."RolePermissions" rp ON rp."RoleId" = r."Id"
             WHERE lower(u."Email") = lower(@email) AND u."IsDeleted" = false
             ORDER BY 1
            """, conn);
        cmd.Parameters.AddWithValue("@email", email.Trim());
        var list = new List<string>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(r.GetString(0));
        return list;
    }

    public static async Task<IReadOnlyList<McpRole>> ListRolesAsync(string connectionString, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connectionString, ct);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT r."Id", r."Name",
                   EXISTS (SELECT 1 FROM users."RolePermissions" rp
                            WHERE rp."RoleId" = r."Id" AND lower(rp."PermissionKey") = 'mcp')
              FROM users."Roles" r
             WHERE r."IsDeleted" = false
             ORDER BY r."Name"
            """, conn);
        var list = new List<McpRole>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new McpRole(r.GetGuid(0), r.GetString(1), r.GetBoolean(2)));
        return list;
    }

    /// <summary>Gives the <c>mcp</c> category to exactly <paramref name="roleIds"/> (roles of this organization, not deleted).</summary>
    public static async Task SetRolesAsync(string connectionString, Guid tenantId, IReadOnlyCollection<Guid> roleIds, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connectionString, ct);
        await using var tx = await conn.BeginTransactionAsync(ct);
        await using (var remove = new NpgsqlCommand(
                         """
                         DELETE FROM users."RolePermissions"
                          WHERE lower("PermissionKey") = 'mcp' AND NOT ("RoleId" = ANY(@ids))
                         """, conn, tx))
        {
            remove.Parameters.AddWithValue("@ids", roleIds.ToArray());
            await remove.ExecuteNonQueryAsync(ct);
        }

        await using (var add = new NpgsqlCommand(
                         """
                         INSERT INTO users."RolePermissions" ("RoleId", "PermissionKey", "TenantId")
                         SELECT r."Id", 'mcp', @tenantId
                           FROM users."Roles" r
                          WHERE r."Id" = ANY(@ids) AND r."IsDeleted" = false
                         ON CONFLICT ("RoleId", "PermissionKey") DO NOTHING
                         """, conn, tx))
        {
            add.Parameters.AddWithValue("@ids", roleIds.ToArray());
            add.Parameters.AddWithValue("@tenantId", tenantId);
            await add.ExecuteNonQueryAsync(ct);
        }

        await tx.CommitAsync(ct);
    }

    /// <summary>Active MCP keys of the organization, newest first, with their last use and client.</summary>
    public static async Task<IReadOnlyList<McpKeyRow>> ListKeysAsync(string connectionString, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connectionString, ct);
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT k."Id", k."Email", COALESCE(k."KeyHint", '••••'), k."KeyLabel", k."Scope", k."CreatedAtUtc", k."ExpiresAtUtc",
                   last."RequestedAtUtc", last."Client"
              FROM dbo."playgroundApiKeys" k
              LEFT JOIN LATERAL (
                   SELECT u."RequestedAtUtc", u."Client" FROM dbo."playgroundApiUsageLog" u
                    WHERE u."ApiKeyId" = k."Id" ORDER BY u."RequestedAtUtc" DESC LIMIT 1) last ON true
             WHERE k."IsActive" = true AND k."Scope" IN {McpScopes}
             ORDER BY k."CreatedAtUtc" DESC
            """, conn);
        var list = new List<McpKeyRow>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            list.Add(new McpKeyRow(
                r.GetGuid(0), r.GetString(1), r.GetString(2), r.IsDBNull(3) ? null : r.GetString(3),
                PlaygroundKeyScope.Normalize(r.GetString(4)), r.GetDateTime(5), r.IsDBNull(6) ? null : r.GetDateTime(6),
                r.IsDBNull(7) ? null : r.GetDateTime(7), r.IsDBNull(8) ? null : r.GetString(8)));
        }

        return list;
    }

    /// <summary>The latest MCP calls of the organization (at most <paramref name="limit"/>).</summary>
    public static async Task<IReadOnlyList<McpActivityRow>> GetActivityAsync(string connectionString, int limit, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connectionString, ct);
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT u."RequestedAtUtc", u."Email", u."ApiKey", u."Tool", u."Client", u."HttpMethod", u."Endpoint", u."StatusCode", u."DurationMs"
              FROM dbo."playgroundApiUsageLog" u
              LEFT JOIN dbo."playgroundApiKeys" k ON k."Id" = u."ApiKeyId" AND k."Scope" IN {McpScopes}
             -- Connected apps (OAuth) have no key row; their log hint starts with "app-".
             WHERE k."Id" IS NOT NULL OR u."ApiKey" LIKE 'app-%'
             ORDER BY u."RequestedAtUtc" DESC
             LIMIT @limit
            """, conn);
        cmd.Parameters.AddWithValue("@limit", limit);
        var list = new List<McpActivityRow>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            var hint = r.GetString(2);
            list.Add(new McpActivityRow(
                r.GetDateTime(0), r.GetString(1), hint.Length > 16 ? PlaygroundApiKeys.Hint(hint) : hint,
                r.IsDBNull(3) ? null : r.GetString(3), r.IsDBNull(4) ? null : r.GetString(4),
                r.GetString(5), r.GetString(6), r.GetInt32(7), r.GetInt64(8)));
        }

        return list;
    }

    private static async Task<NpgsqlConnection> OpenAsync(string connectionString, CancellationToken ct)
    {
        var conn = new NpgsqlConnection(connectionString);
        await conn.OpenAsync(ct);
        return conn;
    }
}
