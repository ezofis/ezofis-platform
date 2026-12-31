using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>The email intake table setup against a real database (set <c>AGENT_TEST_PG</c> to a scratch one).</summary>
public sealed class EmailIngestSchemaPostgresTests
{
    private static string Cs() => Environment.GetEnvironmentVariable(PostgresFactAttribute.Variable)!;

    private sealed class Connection : ITenantConnectionProvider
    {
        public string? ConnectionString { get; private set; } = Cs();
        public void SetConnectionString(string? connectionString) => ConnectionString = connectionString;
    }

    // Schema setup only touches the connection.
    private static EmailIngestService Service() => new(
        null!, new Connection(), null!, null!, null!, null!, null!, null!, null!, null!, null!, null!, null!, null!, null!, null!);

    [PostgresFact]
    public async Task Concurrent_calls_do_not_deadlock_and_extensions_are_still_topped_up()
    {
        await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => Task.Run(() => Service().EnsureSchemaAsync())));

        await using var connection = new NpgsqlConnection(Cs());
        await connection.OpenAsync();
        var id = Guid.NewGuid();
        await Exec(connection,
            $"""
            INSERT INTO dbo."EmailIngestMailbox" ("Id", "ConnectorId", "WorkflowId", "AttachmentExtensions")
            VALUES ('{id}', '{Guid.NewGuid()}', '{Guid.NewGuid()}', '.pdf')
            """);

        await Service().EnsureSchemaAsync();

        await using var read = new NpgsqlCommand(
            $"""SELECT "AttachmentExtensions" FROM dbo."EmailIngestMailbox" WHERE "Id" = '{id}'""", connection);
        Assert.Equal(".pdf,.png,.jpg,.jpeg", await read.ExecuteScalarAsync());
        await Exec(connection, $"""DELETE FROM dbo."EmailIngestMailbox" WHERE "Id" = '{id}'""");
    }

    private static async Task Exec(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }
}
