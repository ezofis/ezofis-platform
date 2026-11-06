using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class ApDashboardInsightsCacheKeyTests
{
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");

    private static ApDashboardInvoiceDto Invoice(decimal amount) => new(
        Guid.Empty, "AP", Guid.NewGuid(), "REF-1", "Acme Ltd", amount, "USD",
        new DateTime(2026, 10, 5, 0, 0, 0, DateTimeKind.Utc), new DateTime(2026, 11, 5, 0, 0, 0, DateTimeKind.Utc),
        "General", "US", "pending", "pending", "pending", null, "low", null, 2m, "INV-1");

    private static ApDashboardResult Build(decimal amount, DateTime rangeEnd)
    {
        var invoices = new List<ApDashboardInvoiceDto> { Invoice(amount) };
        return ApDashboardBuilder.Build(
            new ApDashboardRequest(),
            new DateTime(2026, 11, 1, 0, 0, 0, DateTimeKind.Utc), rangeEnd,
            new DateTime(2026, 10, 1, 0, 0, 0, DateTimeKind.Utc), new DateTime(2026, 10, 31, 0, 0, 0, DateTimeKind.Utc),
            invoices, new List<ApDashboardInvoiceDto>(),
            ApDashboardFilterSupport.BuildFilterOptions(invoices));
    }

    [Fact]
    public void Same_figures_give_same_key_even_when_range_end_moves()
    {
        var a = Build(100m, new DateTime(2026, 11, 6, 10, 0, 0, DateTimeKind.Utc));
        var b = Build(100m, new DateTime(2026, 11, 6, 10, 5, 0, DateTimeKind.Utc));
        Assert.Equal(ApDashboardQueryService.InsightsCacheKey(Tenant, a), ApDashboardQueryService.InsightsCacheKey(Tenant, b));
    }

    [Fact]
    public void Different_figures_or_tenants_give_different_keys()
    {
        var end = new DateTime(2026, 11, 6, 10, 0, 0, DateTimeKind.Utc);
        var a = Build(100m, end);
        var b = Build(250m, end);
        Assert.NotEqual(ApDashboardQueryService.InsightsCacheKey(Tenant, a), ApDashboardQueryService.InsightsCacheKey(Tenant, b));
        Assert.NotEqual(ApDashboardQueryService.InsightsCacheKey(Tenant, a), ApDashboardQueryService.InsightsCacheKey(Guid.NewGuid(), a));
    }
}
