using Npgsql;
using SaaSApp.Repository.Infrastructure.Services;

namespace SaaSApp.Api.Tests;

/// <summary>
/// The column top-up must not ALTER a table that already has its columns: ALTER waits for every reader and blocks
/// new ones, which deadlocked concurrent requests. Runs only when <c>AB_TEST_PG</c> holds an admin connection string.
/// </summary>
public sealed class RepositoryColumnTopUpPostgresTests
{
    [Fact]
    public async Task Adds_missing_columns_once_and_then_leaves_a_table_in_use_alone()
    {
        var admin = Environment.GetEnvironmentVariable("AB_TEST_PG");
        if (string.IsNullOrWhiteSpace(admin))
            return;

        var name = $"alter_check_{Guid.NewGuid():N}";
        await Exec(admin, $"CREATE DATABASE {name}");
        var cs = new NpgsqlConnectionStringBuilder(admin) { Database = name, Pooling = false }.ConnectionString;
        try
        {
            await Exec(cs, """CREATE SCHEMA repository; CREATE TABLE repository."Repositories" ("Id" uuid PRIMARY KEY)""");
            await using var connection = new NpgsqlConnection(cs);
            await connection.OpenAsync();
            await RepositoryPiiRedaction.EnsureColumnsAsync(connection, CancellationToken.None);

            await using (var count = new NpgsqlCommand(
                """SELECT count(*) FROM information_schema.columns WHERE table_schema = 'repository' AND table_name = 'Repositories'""", connection))
                Assert.Equal(7L, await count.ExecuteScalarAsync());

            // A reader holds the table: an ALTER would wait for it until the timeout.
            await using var reader = new NpgsqlConnection(cs);
            await reader.OpenAsync();
            await using var transaction = await reader.BeginTransactionAsync();
            await using (var hold = new NpgsqlCommand("""LOCK TABLE repository."Repositories" IN ACCESS SHARE MODE""", reader, transaction))
                await hold.ExecuteNonQueryAsync();

            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            await RepositoryPiiRedaction.EnsureColumnsAsync(connection, timeout.Token);
        }
        finally
        {
            await Exec(admin, $"DROP DATABASE IF EXISTS {name} WITH (FORCE)");
        }
    }

    private static async Task Exec(string connectionString, string sql)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }
}
