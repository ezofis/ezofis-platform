using System.Collections.Concurrent;
using Npgsql;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Runs a helper function's CREATE OR REPLACE once per database per process instead of on every
/// request. Running it on every request let two requests replace the same function at the same
/// moment, and Postgres then failed one of them with XX000 "tuple concurrently updated".
/// A new process runs it again, so a changed function body still applies after a deploy.
/// </summary>
internal static class PostgresFunctionGate
{
    private static readonly ConcurrentDictionary<string, byte> Created = new(StringComparer.Ordinal);
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> Locks = new(StringComparer.Ordinal);

    /// <summary>One key per function per database (host, port and database name; no credentials).</summary>
    public static string KeyFor(NpgsqlConnection connection, string functionName)
    {
        // Read from the connection string: connection.Host and Port are only filled once it is open.
        var settings = new NpgsqlConnectionStringBuilder(connection.ConnectionString);
        return $"{settings.Host}:{settings.Port}/{settings.Database}/{functionName}";
    }

    public static async Task EnsureAsync(string key, Func<CancellationToken, Task> create, CancellationToken cancellationToken)
    {
        if (Created.ContainsKey(key))
            return;

        var gate = Locks.GetOrAdd(key, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken);
        try
        {
            if (Created.ContainsKey(key))
                return;

            try
            {
                await create(cancellationToken);
            }
            catch (PostgresException ex) when (IsConcurrentReplace(ex))
            {
                // Another app instance replaced the same function at the same moment; it exists now.
            }

            Created[key] = 0;
        }
        finally
        {
            gate.Release();
        }
    }

    /// <summary>
    /// The function is missing although this process created it (for example the database was
    /// restored): forget it so the next request creates it again.
    /// </summary>
    public static void ForgetIfUndefinedFunction(PostgresException ex, params string[] keys)
    {
        if (ex.SqlState != PostgresErrorCodes.UndefinedFunction)
            return;
        foreach (var key in keys)
            Created.TryRemove(key, out _);
    }

    internal static bool IsConcurrentReplace(PostgresException ex) =>
        ex.SqlState == PostgresErrorCodes.InternalError
        && ex.MessageText.Contains("tuple concurrently updated", StringComparison.OrdinalIgnoreCase);

    /// <summary>Test hook: whether the key is remembered as created.</summary>
    internal static bool IsCreated(string key) => Created.ContainsKey(key);
}
