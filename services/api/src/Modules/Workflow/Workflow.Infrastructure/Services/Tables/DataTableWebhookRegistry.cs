using System.Collections.Concurrent;
using Microsoft.Extensions.Configuration;
using Npgsql;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// Shared (catalog) map from a connection account to the tenants whose synced tables read from it, such as
/// a QuickBooks company (realmId). A webhook names only the account, so this is how it finds the tenant.
/// Rows are added when such a table syncs; a missing row only means that tenant gets no webhook syncs.
/// </summary>
public sealed class DataTableWebhookRegistry
{
    private const string EnsureSql = """
        CREATE TABLE IF NOT EXISTS catalog."DataTableWebhookAccount" (
            "SourceType" varchar(32) NOT NULL,
            "AccountId" varchar(256) NOT NULL,
            "TenantId" uuid NOT NULL,
            "UpdatedAtUtc" timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT "PK_DataTableWebhookAccount" PRIMARY KEY ("SourceType", "AccountId", "TenantId")
        );
        """;

    /// <summary>Accounts already registered by this process, so each sync doesn't write the catalog again.</summary>
    private static readonly ConcurrentDictionary<string, bool> Registered = new();
    private static int _ensured;

    private readonly IConfiguration _configuration;

    public DataTableWebhookRegistry(IConfiguration configuration) => _configuration = configuration;

    public async Task RegisterAsync(string sourceType, string accountId, Guid tenantId, CancellationToken cancellationToken)
    {
        var key = $"{sourceType}|{accountId}|{tenantId}";
        if (Registered.ContainsKey(key))
            return;
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            INSERT INTO catalog."DataTableWebhookAccount" ("SourceType", "AccountId", "TenantId", "UpdatedAtUtc")
            VALUES (@SourceType, @AccountId, @TenantId, now())
            ON CONFLICT ("SourceType", "AccountId", "TenantId") DO UPDATE SET "UpdatedAtUtc" = now();
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@SourceType", sourceType);
        cmd.Parameters.AddWithValue("@AccountId", accountId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
        Registered.TryAdd(key, true);
    }

    public async Task<IReadOnlyList<Guid>> FindTenantsAsync(string sourceType, string accountId, CancellationToken cancellationToken)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            SELECT "TenantId" FROM catalog."DataTableWebhookAccount"
            WHERE "SourceType" = @SourceType AND "AccountId" = @AccountId;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@SourceType", sourceType);
        cmd.Parameters.AddWithValue("@AccountId", accountId);
        var tenants = new List<Guid>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            tenants.Add(reader.GetGuid(0));
        return tenants;
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var raw = _configuration.GetConnectionString("DefaultConnection")
            ?? throw new InvalidOperationException("Catalog connection string is not configured.");
        var connection = new NpgsqlConnection(raw);
        await connection.OpenAsync(cancellationToken);
        if (Interlocked.CompareExchange(ref _ensured, 1, 0) == 0)
        {
            await using var cmd = new NpgsqlCommand(EnsureSql, connection);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        return connection;
    }
}
