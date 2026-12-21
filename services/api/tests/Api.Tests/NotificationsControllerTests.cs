using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.Api.Controllers;
using SaaSApp.Catalog;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Tests;

public class NotificationsControllerTests
{
    private static PostgresException Pg(string sqlState) =>
        new("server says no", "FATAL", "FATAL", sqlState);

    private static NotificationsController Controller(IWorkflowNotificationQueryService service) =>
        new(service, NullLogger<NotificationsController>.Instance)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };

    [Theory]
    [InlineData("53300")]
    [InlineData("57P03")]
    public void IsTransient_RecognisesFullServerSqlStates(string sqlState)
    {
        Assert.True(TransientConnectionErrors.IsTransient(Pg(sqlState)));
        Assert.True(TransientConnectionErrors.IsTransient(new Exception("outer", Pg(sqlState))));
    }

    [Fact]
    public void IsTransient_IgnoresRealQueryErrors()
    {
        Assert.False(TransientConnectionErrors.IsTransient(Pg("42703"))); // undefined column
        Assert.False(TransientConnectionErrors.IsTransient(new InvalidOperationException("syntax")));
        Assert.False(TransientConnectionErrors.IsTransient(null));
    }

    [Fact]
    public void IsTransient_RecognisesPoolExhaustionMessage()
    {
        var ex = new NpgsqlException("The connection pool has been exhausted, either raise 'Max Pool Size'");
        Assert.True(TransientConnectionErrors.IsTransient(ex));
    }

    [Fact]
    public async Task List_FullDatabase_Returns503WithRetryAfter()
    {
        var controller = Controller(new FakeService(() => throw Pg("53300")));

        var result = await controller.List();

        var obj = Assert.IsType<ObjectResult>(result);
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, obj.StatusCode);
        Assert.Equal("5", controller.Response.Headers.RetryAfter.ToString());
        Assert.Contains(NotificationsController.BusyMessage, obj.Value!.ToString());
        Assert.DoesNotContain("server says no", obj.Value!.ToString());
    }

    [Fact]
    public async Task MarkRead_And_Delete_FullDatabase_Return503()
    {
        var controller = Controller(new FakeService(() => throw new NpgsqlException("The connection pool has been exhausted")));

        var read = Assert.IsType<ObjectResult>(await controller.MarkRead(1, CancellationToken.None));
        var delete = Assert.IsType<ObjectResult>(await controller.Delete(1, CancellationToken.None));

        Assert.Equal(StatusCodes.Status503ServiceUnavailable, read.StatusCode);
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, delete.StatusCode);
    }

    [Fact]
    public async Task List_OtherDatabaseError_IsNotHidden()
    {
        var controller = Controller(new FakeService(() => throw Pg("42703")));

        await Assert.ThrowsAsync<PostgresException>(() => controller.List());
    }

    [Fact]
    public async Task List_Works_ReturnsOk()
    {
        var controller = Controller(new FakeService(() => { }));

        Assert.IsType<OkObjectResult>(await controller.List());
    }

    private sealed class FakeService(Action onCall) : IWorkflowNotificationQueryService
    {
        public Task<IReadOnlyList<WorkflowNotificationItemDto>> ListForCurrentUserAsync(
            string? category = null, CancellationToken cancellationToken = default)
        {
            onCall();
            return Task.FromResult<IReadOnlyList<WorkflowNotificationItemDto>>([]);
        }

        public Task<WorkflowNotificationReadDto?> MarkReadAsync(int id, CancellationToken cancellationToken = default)
        {
            onCall();
            return Task.FromResult<WorkflowNotificationReadDto?>(new WorkflowNotificationReadDto(id.ToString(), true));
        }

        public Task<bool> DeleteAsync(int id, CancellationToken cancellationToken = default)
        {
            onCall();
            return Task.FromResult(true);
        }
    }
}
