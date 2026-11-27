using System.Collections.Concurrent;
using Npgsql;

namespace SaaSApp.Api.Services.Requests;

/// <summary>
/// Applies an embedded tenant SQL script once per tenant per API process (the same way <c>McpStore.EnsureSchemaAsync</c> does
/// for <c>CreateMcpSettings.sql</c>). Scripts must be safe to re-run.
/// </summary>
public static class TenantScript
{
    /// <summary><c>scripts/postgres/CreateRequestApiTables.sql</c>: <c>mcp.idempotency</c> and <c>mcp.request_via</c>.</summary>
    public const string RequestApiTables = "CreateRequestApiTables.sql";

    private static readonly ConcurrentDictionary<string, byte> Applied = new(StringComparer.Ordinal);
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> Locks = new(StringComparer.Ordinal);
    private static readonly ConcurrentDictionary<string, string> Scripts = new(StringComparer.Ordinal);

    public static async Task EnsureAsync(string script, Guid tenantId, string connectionString, CancellationToken ct)
    {
        var key = script + ":" + tenantId.ToString("N");
        if (Applied.ContainsKey(key))
            return;

        var gate = Locks.GetOrAdd(key, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(ct);
        try
        {
            if (Applied.ContainsKey(key))
                return;
            await using var conn = new NpgsqlConnection(connectionString);
            await conn.OpenAsync(ct);
            await using var cmd = new NpgsqlCommand(Load(script), conn) { CommandTimeout = 120 };
            await cmd.ExecuteNonQueryAsync(ct);
            Applied[key] = 1;
        }
        finally
        {
            gate.Release();
        }
    }

    public static string Load(string script) => Scripts.GetOrAdd(script, name =>
    {
        using var stream = typeof(TenantScript).Assembly.GetManifestResourceStream(name)
            ?? throw new InvalidOperationException($"SQL script not embedded: {name}");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    });
}
