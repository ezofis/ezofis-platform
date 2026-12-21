using Npgsql;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public class NotificationOpenRetryTests
{
    private sealed class FakeConnection : IAsyncDisposable
    {
        public bool Disposed { get; private set; }

        public ValueTask DisposeAsync()
        {
            Disposed = true;
            return ValueTask.CompletedTask;
        }
    }

    private static Task<FakeConnection> Open(List<FakeConnection> made, Queue<Exception?> outcomes) =>
        WorkflowNotificationQueryService.OpenWithRetryAsync(
            () =>
            {
                var c = new FakeConnection();
                made.Add(c);
                return c;
            },
            (_, _) => outcomes.Dequeue() is { } ex ? Task.FromException(ex) : Task.CompletedTask,
            TimeSpan.Zero,
            CancellationToken.None);

    private static PostgresException TooManyConnections() =>
        new("remaining connection slots are reserved", "FATAL", "FATAL", "53300");

    [Fact]
    public async Task OpensOnce_WhenTheServerHasRoom()
    {
        var made = new List<FakeConnection>();

        var connection = await Open(made, new Queue<Exception?>([null]));

        Assert.Single(made);
        Assert.False(connection.Disposed);
    }

    [Fact]
    public async Task RetriesOnce_WhenTheServerIsFull()
    {
        var made = new List<FakeConnection>();

        var connection = await Open(made, new Queue<Exception?>([TooManyConnections(), null]));

        Assert.Equal(2, made.Count);
        Assert.True(made[0].Disposed);
        Assert.Same(made[1], connection);
        Assert.False(connection.Disposed);
    }

    [Fact]
    public async Task Throws_WhenTheServerIsStillFull_AndClosesBoth()
    {
        var made = new List<FakeConnection>();

        await Assert.ThrowsAsync<PostgresException>(
            () => Open(made, new Queue<Exception?>([TooManyConnections(), TooManyConnections()])));

        Assert.Equal(2, made.Count);
        Assert.All(made, c => Assert.True(c.Disposed));
    }

    [Fact]
    public async Task DoesNotRetry_OtherErrors()
    {
        var made = new List<FakeConnection>();

        await Assert.ThrowsAsync<InvalidOperationException>(
            () => Open(made, new Queue<Exception?>([new InvalidOperationException("bad password"), null])));

        Assert.Single(made);
        Assert.True(made[0].Disposed);
    }
}
