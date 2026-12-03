using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Routing;
using SaaSApp.Api.Filters;
using SaaSApp.MultiTenancy;
using SaaSApp.SharedKernel.Billing;

namespace SaaSApp.Api.Tests;

public class CreditGateFilterTests
{
    private static readonly Guid TenantId = Guid.Parse("27c3bd05-d668-47f9-926e-5223aeef28f3");

    private sealed class FakeGate(bool hasCredits) : ICreditGate
    {
        public int Calls { get; private set; }

        public Task<bool> HasCreditsAsync(Guid tenantId, int needed = 1, CancellationToken cancellationToken = default)
        {
            Calls++;
            return Task.FromResult(hasCredits);
        }
    }

    private sealed class FixedTenant(Guid? id) : ITenantProvider
    {
        public Guid? GetTenantId() => id;
    }

    private static ActionExecutingContext Executing(bool gated)
    {
        var descriptor = new ActionDescriptor { EndpointMetadata = gated ? [new RequiresCreditsAttribute()] : [] };
        var action = new ActionContext(new DefaultHttpContext(), new RouteData(), descriptor);
        return new ActionExecutingContext(action, new List<IFilterMetadata>(), new Dictionary<string, object?>(), controller: new object());
    }

    private static ActionExecutionDelegate Next(ActionExecutingContext ctx, Exception? thrown, Action? ran = null) => () =>
    {
        ran?.Invoke();
        return Task.FromResult(new ActionExecutedContext(ctx, new List<IFilterMetadata>(), controller: new object()) { Exception = thrown });
    };

    private static void AssertExhausted(IActionResult? result)
    {
        var obj = Assert.IsType<ObjectResult>(result);
        Assert.Equal(StatusCodes.Status402PaymentRequired, obj.StatusCode);
        Assert.Contains(CreditsExhaustedException.Code, System.Text.Json.JsonSerializer.Serialize(obj.Value));
    }

    [Fact]
    public async Task Gated_action_with_no_credits_is_refused_with_402_and_never_runs()
    {
        var ctx = Executing(gated: true);
        var ran = false;
        await new CreditGateFilter(new FakeGate(false), new FixedTenant(TenantId)).OnActionExecutionAsync(ctx, Next(ctx, null, () => ran = true));

        Assert.False(ran);
        AssertExhausted(ctx.Result);
    }

    [Fact]
    public async Task Gated_action_with_credits_runs()
    {
        var ctx = Executing(gated: true);
        var ran = false;
        await new CreditGateFilter(new FakeGate(true), new FixedTenant(TenantId)).OnActionExecutionAsync(ctx, Next(ctx, null, () => ran = true));

        Assert.True(ran);
        Assert.Null(ctx.Result);
    }

    [Fact]
    public async Task Ungated_action_is_not_checked()
    {
        var ctx = Executing(gated: false);
        var gate = new FakeGate(false);
        var ran = false;
        await new CreditGateFilter(gate, new FixedTenant(TenantId)).OnActionExecutionAsync(ctx, Next(ctx, null, () => ran = true));

        Assert.True(ran);
        Assert.Equal(0, gate.Calls);
    }

    [Fact]
    public async Task CreditsExhaustedException_from_deeper_down_becomes_402()
    {
        var ctx = Executing(gated: false);
        ActionExecutedContext? executed = null;
        ActionExecutionDelegate next = async () => executed = await Next(ctx, new CreditsExhaustedException())();
        await new CreditGateFilter(new FakeGate(true), new FixedTenant(TenantId)).OnActionExecutionAsync(ctx, next);

        Assert.NotNull(executed);
        Assert.True(executed!.ExceptionHandled);
        AssertExhausted(executed.Result);
    }
}
