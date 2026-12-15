using Npgsql;
using SaaSApp.ActivityLog.Application.Contracts;

namespace SaaSApp.ActivityLog.Infrastructure.Services;

public sealed class ActivityLogSchemaService : IActivityLogSchemaService
{
    public Task ApplyBaseSchemaAsync(string connectionString, CancellationToken cancellationToken = default) =>
        RunScriptAsync(connectionString, "CreateActivityLogSchema.sql", cancellationToken);

    public Task ApplyAuditOutboxSchemaAsync(string connectionString, CancellationToken cancellationToken = default) =>
        RunScriptAsync(connectionString, "CreateAuditOutbox.sql", cancellationToken);

    public Task ApplyAuditTriggersAsync(string connectionString, CancellationToken cancellationToken = default) =>
        RunScriptAsync(connectionString, "CreateAuditTriggers.sql", cancellationToken);

    private static async Task RunScriptAsync(string connectionString, string scriptName, CancellationToken cancellationToken)
    {
        var script = await LoadScriptAsync(scriptName, cancellationToken);

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        try
        {
            // The ported Postgres scripts use CREATE SCHEMA/TABLE/INDEX IF NOT EXISTS throughout
            // (no SQL Server "GO" batch separators), so each runs as a single multi-statement batch.
            await using var command = new NpgsqlCommand(script, connection) { CommandTimeout = 120 };
            await command.ExecuteNonQueryAsync(cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState is
            PostgresErrorCodes.DuplicateTable or
            PostgresErrorCodes.DuplicateObject or
            PostgresErrorCodes.DuplicateSchema or
            PostgresErrorCodes.DuplicateColumn)
        {
            // idempotent
        }
    }

    private static async Task<string> LoadScriptAsync(string scriptName, CancellationToken cancellationToken)
    {
        var asm = typeof(ActivityLogSchemaService).Assembly;
        var resourceName = asm.GetManifestResourceNames()
            .FirstOrDefault(n => n.EndsWith(scriptName, StringComparison.OrdinalIgnoreCase));
        if (resourceName != null)
        {
            await using var stream = asm.GetManifestResourceStream(resourceName)!;
            using var reader = new StreamReader(stream);
            return await reader.ReadToEndAsync(cancellationToken);
        }

        var candidates = new[]
        {
            Path.Combine(AppContext.BaseDirectory, "scripts", "postgres", scriptName),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "scripts", "postgres", scriptName))
        };

        foreach (var path in candidates)
        {
            if (File.Exists(path))
                return await File.ReadAllTextAsync(path, cancellationToken);
        }

        throw new FileNotFoundException($"{scriptName} not found. Rebuild SaaSApp.Api.");
    }
}
