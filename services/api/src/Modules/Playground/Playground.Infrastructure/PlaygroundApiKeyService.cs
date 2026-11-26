using System.Collections.Concurrent;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace SaaSApp.Playground.Infrastructure;

public sealed class PlaygroundApiKeyService : IPlaygroundApiKeyService
{
    private const string TenantScript = "CreatePlaygroundApiKeySchema.sql";
    private const string CatalogScript = "CreatePlaygroundApiKeyCatalog.sql";

    private static readonly ConcurrentDictionary<string, byte> SchemaApplied = new(StringComparer.OrdinalIgnoreCase);
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> SchemaLocks = new(StringComparer.OrdinalIgnoreCase);

    private readonly IConfiguration _configuration;
    private readonly ILogger<PlaygroundApiKeyService> _logger;

    public PlaygroundApiKeyService(IConfiguration configuration, ILogger<PlaygroundApiKeyService> logger)
    {
        _configuration = configuration;
        _logger = logger;
    }

    public async Task<PlaygroundApiKeyCreated> CreateAsync(
        Guid tenantId,
        string tenantConnectionString,
        CreatePlaygroundApiKeyRequest request,
        CancellationToken cancellationToken = default)
    {
        var email = request.Email.Trim();
        if (email.Length == 0)
            throw new ArgumentException("Email is required.", nameof(request));

        await EnsureCatalogSchemaAsync(cancellationToken);
        await EnsureTenantSchemaAsync(tenantId, tenantConnectionString, cancellationToken);

        var apiKey = PlaygroundApiKeys.GenerateFor(request.Scope);
        var hash = PlaygroundApiKeys.Hash(apiKey);
        var key = new PlaygroundApiKeyDto
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            Email = email,
            KeyHint = PlaygroundApiKeys.Hint(apiKey),
            KeyLabel = string.IsNullOrWhiteSpace(request.KeyLabel) ? "Playground key" : request.KeyLabel.Trim(),
            Scope = PlaygroundKeyScope.Normalize(request.Scope),
            CreatedAtUtc = DateTime.UtcNow,
            ExpiresAtUtc = request.ExpiresAtUtc,
            IsActive = true
        };
        key.IsExpired = key.ExpiresAtUtc < key.CreatedAtUtc;

        await using (var conn = new NpgsqlConnection(tenantConnectionString))
        {
            await conn.OpenAsync(cancellationToken);
            await using var cmd = new NpgsqlCommand(
                """
                INSERT INTO dbo."playgroundApiKeys"
                  ("Id", "Email", "ApiKey", "KeyHash", "KeyHint", "KeyLabel", "Scope", "CreatedAtUtc", "ExpiresAtUtc", "IsActive")
                  VALUES (@id, @email, NULL, @hash, @hint, @label, @scope, @created, @expires, true)
                """, conn);
            cmd.Parameters.AddWithValue("@id", key.Id);
            cmd.Parameters.AddWithValue("@email", email);
            cmd.Parameters.AddWithValue("@hash", hash);
            cmd.Parameters.AddWithValue("@hint", key.KeyHint);
            cmd.Parameters.AddWithValue("@label", key.KeyLabel);
            cmd.Parameters.AddWithValue("@scope", key.Scope);
            cmd.Parameters.AddWithValue("@created", key.CreatedAtUtc);
            cmd.Parameters.AddWithValue("@expires", (object?)key.ExpiresAtUtc ?? DBNull.Value);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await using (var conn = new NpgsqlConnection(GetCatalogConnectionString()))
        {
            await conn.OpenAsync(cancellationToken);
            await using var cmd = new NpgsqlCommand(
                """
                INSERT INTO catalog."PlaygroundApiKeyRoutes" ("ApiKey", "KeyHash", "TenantId", "KeyId", "Email", "IsActive", "CreatedAtUtc")
                VALUES (@hash, @hash, @tenantId, @keyId, @email, true, @created)
                """, conn);
            cmd.Parameters.AddWithValue("@hash", hash);
            cmd.Parameters.AddWithValue("@tenantId", tenantId);
            cmd.Parameters.AddWithValue("@keyId", key.Id);
            cmd.Parameters.AddWithValue("@email", email);
            cmd.Parameters.AddWithValue("@created", key.CreatedAtUtc);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        return new PlaygroundApiKeyCreated(key, apiKey);
    }

    public async Task<IReadOnlyList<PlaygroundApiKeyDto>> ListAsync(
        Guid tenantId,
        string tenantConnectionString,
        string email,
        CancellationToken cancellationToken = default)
    {
        await EnsureTenantSchemaAsync(tenantId, tenantConnectionString, cancellationToken);
        var list = new List<PlaygroundApiKeyDto>();

        await using var conn = new NpgsqlConnection(tenantConnectionString);
        await conn.OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT {KeyColumns},
                   (SELECT max(u."RequestedAtUtc") FROM dbo."playgroundApiUsageLog" u WHERE u."ApiKeyId" = k."Id") AS "LastUsedAtUtc"
              FROM dbo."playgroundApiKeys" k
             WHERE k."IsActive" = true AND lower(k."Email") = lower(@email)
             ORDER BY k."CreatedAtUtc" DESC
            """, conn);
        cmd.Parameters.AddWithValue("@email", email.Trim());

        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            list.Add(ReadKey(reader, tenantId));
        return list;
    }

    public async Task<bool> RevokeAsync(
        Guid tenantId,
        string tenantConnectionString,
        string email,
        Guid keyId,
        CancellationToken cancellationToken = default)
    {
        await EnsureCatalogSchemaAsync(cancellationToken);
        await EnsureTenantSchemaAsync(tenantId, tenantConnectionString, cancellationToken);

        int changed;
        await using (var conn = new NpgsqlConnection(tenantConnectionString))
        {
            await conn.OpenAsync(cancellationToken);
            await using var cmd = new NpgsqlCommand(
                """
                UPDATE dbo."playgroundApiKeys" SET "IsActive" = false
                 WHERE "Id" = @id AND lower("Email") = lower(@email) AND "IsActive" = true
                """, conn);
            cmd.Parameters.AddWithValue("@id", keyId);
            cmd.Parameters.AddWithValue("@email", email.Trim());
            changed = await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        if (changed == 0)
            return false;

        await using (var conn = new NpgsqlConnection(GetCatalogConnectionString()))
        {
            await conn.OpenAsync(cancellationToken);
            await using var cmd = new NpgsqlCommand(
                """UPDATE catalog."PlaygroundApiKeyRoutes" SET "IsActive" = false WHERE "KeyId" = @id AND "TenantId" = @tenantId""", conn);
            cmd.Parameters.AddWithValue("@id", keyId);
            cmd.Parameters.AddWithValue("@tenantId", tenantId);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        return true;
    }

    public async Task<PlaygroundApiKeyRoute?> FindRouteAsync(string apiKey, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(apiKey))
            return null;
        await EnsureCatalogSchemaAsync(cancellationToken);

        await using var conn = new NpgsqlConnection(GetCatalogConnectionString());
        await conn.OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT "TenantId", "KeyId", "Email"
              FROM catalog."PlaygroundApiKeyRoutes"
             WHERE "KeyHash" = @hash AND "IsActive" = true
             LIMIT 1
            """, conn);
        cmd.Parameters.AddWithValue("@hash", PlaygroundApiKeys.Hash(apiKey));

        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken)
            ? new PlaygroundApiKeyRoute(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2))
            : null;
    }

    public async Task<PlaygroundApiKeyDto?> GetByApiKeyAsync(
        Guid tenantId,
        string tenantConnectionString,
        string apiKey,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(apiKey))
            return null;
        await EnsureTenantSchemaAsync(tenantId, tenantConnectionString, cancellationToken);

        await using var conn = new NpgsqlConnection(tenantConnectionString);
        await conn.OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT {KeyColumns}
              FROM dbo."playgroundApiKeys"
             WHERE "KeyHash" = @hash AND "IsActive" = true
             LIMIT 1
            """, conn);
        cmd.Parameters.AddWithValue("@hash", PlaygroundApiKeys.Hash(apiKey));

        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? ReadKey(reader, tenantId) : null;
    }

    public async Task RecordUsageAsync(
        Guid tenantId,
        string tenantConnectionString,
        RecordPlaygroundApiUsageRequest request,
        CancellationToken cancellationToken = default)
    {
        await EnsureTenantSchemaAsync(tenantId, tenantConnectionString, cancellationToken);

        await using var conn = new NpgsqlConnection(tenantConnectionString);
        await conn.OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(
            """
            INSERT INTO dbo."playgroundApiUsageLog"
              ("Id", "ApiKeyId", "ApiKey", "Email", "Endpoint", "HttpMethod", "StatusCode", "DurationMs", "RequestedAtUtc", "Tool", "Client")
              VALUES (@id, @apiKeyId, @hint, @email, @endpoint, @method, @status, @duration, @requested, @tool, @client)
            """, conn);
        cmd.Parameters.AddWithValue("@id", Guid.NewGuid());
        cmd.Parameters.AddWithValue("@apiKeyId", request.ApiKeyId);
        cmd.Parameters.AddWithValue("@hint", request.KeyHint);
        cmd.Parameters.AddWithValue("@email", request.Email.Trim());
        cmd.Parameters.AddWithValue("@endpoint", request.Endpoint.Length > 512 ? request.Endpoint[..512] : request.Endpoint);
        cmd.Parameters.AddWithValue("@method", request.HttpMethod.Trim());
        cmd.Parameters.AddWithValue("@status", request.StatusCode);
        cmd.Parameters.AddWithValue("@duration", request.DurationMs);
        cmd.Parameters.AddWithValue("@requested", DateTime.UtcNow);
        cmd.Parameters.AddWithValue("@tool", (object?)Short(request.Tool) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@client", (object?)Short(request.Client) ?? DBNull.Value);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task<PlaygroundApiUsageSummaryDto> GetUsageAsync(
        Guid tenantId,
        string tenantConnectionString,
        string email,
        int days = PlaygroundApiUsage.DefaultDays,
        CancellationToken cancellationToken = default)
    {
        days = PlaygroundApiUsage.NormalizeDays(days);
        var since = DateTime.UtcNow.AddDays(-days);
        var keys = await ListAsync(tenantId, tenantConnectionString, email, cancellationToken);
        var summary = new PlaygroundApiUsageSummaryDto { TenantId = tenantId, TotalKeys = keys.Count, Days = days };
        summary.ActiveKeys = keys.Count(k => !k.IsExpired);
        summary.ExpiredKeys = keys.Count - summary.ActiveKeys;

        var logs = new List<PlaygroundApiUsageLogDto>();
        await using var conn = new NpgsqlConnection(tenantConnectionString);
        await conn.OpenAsync(cancellationToken);
        await using (var countCmd = new NpgsqlCommand(
                         """
                         SELECT COUNT(1),
                                SUM(CASE WHEN "StatusCode" >= 200 AND "StatusCode" < 300 THEN 1 ELSE 0 END),
                                SUM(CASE WHEN "StatusCode" >= 400 THEN 1 ELSE 0 END),
                                MAX("RequestedAtUtc")
                           FROM dbo."playgroundApiUsageLog"
                          WHERE lower("Email") = lower(@email) AND "RequestedAtUtc" >= @since
                         """, conn))
        {
            countCmd.Parameters.AddWithValue("@email", email.Trim());
            countCmd.Parameters.AddWithValue("@since", since);
            await using var r = await countCmd.ExecuteReaderAsync(cancellationToken);
            if (await r.ReadAsync(cancellationToken))
            {
                summary.TotalRequests = r.IsDBNull(0) ? 0 : Convert.ToInt32(r.GetInt64(0));
                summary.SuccessfulRequests = r.IsDBNull(1) ? 0 : Convert.ToInt32(r.GetInt64(1));
                summary.FailedRequests = r.IsDBNull(2) ? 0 : Convert.ToInt32(r.GetInt64(2));
                summary.LastUsedAtUtc = r.IsDBNull(3) ? null : r.GetDateTime(3);
            }
        }

        await using (var cmd = new NpgsqlCommand(
                         """
                         SELECT "Id", "ApiKeyId", "ApiKey", "Email", "Endpoint", "HttpMethod", "StatusCode", "DurationMs", "RequestedAtUtc",
                                "Tool", "Client"
                           FROM dbo."playgroundApiUsageLog"
                          WHERE lower("Email") = lower(@email) AND "RequestedAtUtc" >= @since
                          ORDER BY "RequestedAtUtc" DESC
                          LIMIT 500
                         """, conn))
        {
            cmd.Parameters.AddWithValue("@email", email.Trim());
            cmd.Parameters.AddWithValue("@since", since);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                logs.Add(new PlaygroundApiUsageLogDto
                {
                    Id = reader.GetGuid(0),
                    ApiKeyId = reader.GetGuid(1),
                    KeyHint = HintOf(reader.GetString(2)),
                    Email = reader.GetString(3),
                    Endpoint = reader.GetString(4),
                    HttpMethod = reader.GetString(5),
                    StatusCode = reader.GetInt32(6),
                    DurationMs = reader.GetInt64(7),
                    RequestedAtUtc = reader.GetDateTime(8),
                    Tool = reader.IsDBNull(9) ? null : reader.GetString(9),
                    Client = reader.IsDBNull(10) ? null : reader.GetString(10)
                });
            }
        }

        var daily = new List<PlaygroundApiUsageDayDto>();
        await using (var dayCmd = new NpgsqlCommand(
                         """
                         SELECT date_trunc('day', "RequestedAtUtc" AT TIME ZONE 'UTC') AS "Day",
                                COUNT(1),
                                SUM(CASE WHEN "StatusCode" >= 400 THEN 1 ELSE 0 END)
                           FROM dbo."playgroundApiUsageLog"
                          WHERE lower("Email") = lower(@email) AND "RequestedAtUtc" >= @since
                          GROUP BY 1
                          ORDER BY 1
                         """, conn))
        {
            dayCmd.Parameters.AddWithValue("@email", email.Trim());
            dayCmd.Parameters.AddWithValue("@since", since);
            await using var r = await dayCmd.ExecuteReaderAsync(cancellationToken);
            while (await r.ReadAsync(cancellationToken))
            {
                daily.Add(new PlaygroundApiUsageDayDto
                {
                    DateUtc = DateTime.SpecifyKind(r.GetDateTime(0), DateTimeKind.Utc),
                    Requests = Convert.ToInt32(r.GetInt64(1)),
                    FailedRequests = r.IsDBNull(2) ? 0 : Convert.ToInt32(r.GetInt64(2))
                });
            }
        }

        summary.RecentRequests = logs;
        summary.Daily = daily;
        return summary;
    }

    private const string KeyColumns =
        "\"Id\", \"Email\", \"KeyHint\", \"KeyLabel\", \"Scope\", \"CreatedAtUtc\", \"ExpiresAtUtc\", \"IsActive\"";

    private static PlaygroundApiKeyDto ReadKey(NpgsqlDataReader reader, Guid tenantId)
    {
        var expiresAt = reader.IsDBNull(6) ? (DateTime?)null : reader.GetDateTime(6);
        return new PlaygroundApiKeyDto
        {
            Id = reader.GetGuid(0),
            TenantId = tenantId,
            Email = reader.GetString(1),
            KeyHint = reader.IsDBNull(2) ? "••••" : reader.GetString(2),
            KeyLabel = reader.IsDBNull(3) ? null : reader.GetString(3),
            Scope = PlaygroundKeyScope.Normalize(reader.IsDBNull(4) ? null : reader.GetString(4)),
            CreatedAtUtc = reader.GetDateTime(5),
            ExpiresAtUtc = expiresAt,
            IsActive = reader.GetBoolean(7),
            IsExpired = expiresAt.HasValue && expiresAt.Value < DateTime.UtcNow,
            // Only the list query selects it (column 8).
            LastUsedAtUtc = reader.FieldCount > 8 && !reader.IsDBNull(8) ? reader.GetDateTime(8) : null
        };
    }

    /// <summary>Tool and client names are at most 64 characters (the column width).</summary>
    private static string? Short(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Length > 64 ? value[..64] : value;

    /// <summary>Usage rows written before this change may still hold a full key; only ever return a hint.</summary>
    private static string HintOf(string stored) =>
        stored.Length > 16 ? PlaygroundApiKeys.Hint(stored) : stored;

    private Task EnsureCatalogSchemaAsync(CancellationToken cancellationToken) =>
        EnsureSchemaAsync("catalog", GetCatalogConnectionString(), CatalogScript, cancellationToken);

    private Task EnsureTenantSchemaAsync(Guid tenantId, string connectionString, CancellationToken cancellationToken) =>
        EnsureSchemaAsync("tenant:" + tenantId, connectionString, TenantScript, cancellationToken);

    private async Task EnsureSchemaAsync(string target, string connectionString, string script, CancellationToken cancellationToken)
    {
        if (SchemaApplied.ContainsKey(target))
            return;

        var gate = SchemaLocks.GetOrAdd(target, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken);
        try
        {
            if (SchemaApplied.ContainsKey(target))
                return;

            await using var connection = new NpgsqlConnection(connectionString);
            await connection.OpenAsync(cancellationToken);
            await using var command = new NpgsqlCommand(LoadScript(script), connection) { CommandTimeout = 120 };
            try
            {
                await command.ExecuteNonQueryAsync(cancellationToken);
            }
            catch (PostgresException ex) when (ex.SqlState is
                PostgresErrorCodes.DuplicateTable or
                PostgresErrorCodes.DuplicateObject or
                PostgresErrorCodes.DuplicateSchema or
                PostgresErrorCodes.DuplicateColumn)
            {
                _logger.LogDebug("Playground schema {Script} already present ({SqlState})", script, ex.SqlState);
            }

            SchemaApplied[target] = 1;
        }
        finally
        {
            gate.Release();
        }
    }

    internal static string LoadScript(string name)
    {
        using var stream = typeof(PlaygroundApiKeyService).Assembly.GetManifestResourceStream(name)
            ?? throw new InvalidOperationException($"Playground SQL script not embedded: {name}");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    private string GetCatalogConnectionString() =>
        _configuration.GetConnectionString("CatalogConnection")
        ?? _configuration.GetConnectionString("DefaultConnection")
        ?? throw new InvalidOperationException("Catalog connection string is not configured.");
}
