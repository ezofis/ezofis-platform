using Npgsql;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class PostgresFunctionGateTests
{
    private static string NewKey() => $"test-host:5432/db_{Guid.NewGuid():N}/dbo.try_json_scalar";

    private static PostgresException Pg(string sqlState, string message) =>
        new(message, "ERROR", "ERROR", sqlState);

    [Fact]
    public async Task Parallel_requests_for_one_database_create_the_function_once()
    {
        var key = NewKey();
        var creates = 0;

        await Task.WhenAll(Enumerable.Range(0, 20).Select(_ =>
            PostgresFunctionGate.EnsureAsync(key, async _ =>
            {
                Interlocked.Increment(ref creates);
                await Task.Delay(20);
            }, CancellationToken.None)));

        Assert.Equal(1, creates);
        Assert.True(PostgresFunctionGate.IsCreated(key));
    }

    [Fact]
    public async Task Another_database_creates_its_own_copy()
    {
        var creates = 0;
        Task Create(CancellationToken _) { creates++; return Task.CompletedTask; }

        await PostgresFunctionGate.EnsureAsync(NewKey(), Create, CancellationToken.None);
        await PostgresFunctionGate.EnsureAsync(NewKey(), Create, CancellationToken.None);

        Assert.Equal(2, creates);
    }

    [Fact]
    public async Task A_concurrent_replace_by_another_instance_counts_as_created()
    {
        var key = NewKey();

        await PostgresFunctionGate.EnsureAsync(
            key,
            _ => throw Pg(PostgresErrorCodes.InternalError, "tuple concurrently updated"),
            CancellationToken.None);

        Assert.True(PostgresFunctionGate.IsCreated(key));
    }

    [Fact]
    public async Task Any_other_failure_is_thrown_and_tried_again_next_time()
    {
        var key = NewKey();

        await Assert.ThrowsAsync<PostgresException>(() => PostgresFunctionGate.EnsureAsync(
            key,
            _ => throw Pg(PostgresErrorCodes.InsufficientPrivilege, "permission denied for schema dbo"),
            CancellationToken.None));
        Assert.False(PostgresFunctionGate.IsCreated(key));

        var creates = 0;
        await PostgresFunctionGate.EnsureAsync(key, _ => { creates++; return Task.CompletedTask; }, CancellationToken.None);
        Assert.Equal(1, creates);
    }

    [Fact]
    public async Task A_missing_function_is_created_again_by_the_next_request()
    {
        var key = NewKey();
        var creates = 0;
        Task Create(CancellationToken _) { creates++; return Task.CompletedTask; }
        await PostgresFunctionGate.EnsureAsync(key, Create, CancellationToken.None);

        PostgresFunctionGate.ForgetIfUndefinedFunction(
            Pg(PostgresErrorCodes.UndefinedFunction, "function dbo.try_json_scalar(text) does not exist"), key);
        await PostgresFunctionGate.EnsureAsync(key, Create, CancellationToken.None);

        Assert.Equal(2, creates);
    }

    [Fact]
    public async Task Other_query_errors_do_not_forget_the_function()
    {
        var key = NewKey();
        await PostgresFunctionGate.EnsureAsync(key, _ => Task.CompletedTask, CancellationToken.None);

        PostgresFunctionGate.ForgetIfUndefinedFunction(Pg(PostgresErrorCodes.UndefinedColumn, "column does not exist"), key);

        Assert.True(PostgresFunctionGate.IsCreated(key));
    }

    [Fact]
    public void The_key_names_the_database_but_not_the_credentials()
    {
        using var connection = new NpgsqlConnection(
            "Host=db.example.com;Port=5432;Database=ezofis_Tenant_00000000;Username=someone;Password=not-a-real-secret");

        var key = PostgresFunctionGate.KeyFor(connection, "dbo.try_json_email");

        Assert.Equal("db.example.com:5432/ezofis_Tenant_00000000/dbo.try_json_email", key);
        Assert.DoesNotContain("not-a-real-secret", key);
        Assert.DoesNotContain("someone", key);
    }
}
