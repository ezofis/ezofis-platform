using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class ApDashboardNumbersTests
{
    private static readonly DateTime Start = new(2026, 10, 1, 0, 0, 0, DateTimeKind.Utc);
    private static readonly DateTime End = new(2026, 10, 31, 0, 0, 0, DateTimeKind.Utc);

    private static ApDashboardInvoiceDto Invoice(decimal amount, string status) => new(
        Guid.Empty, "AP", Guid.NewGuid(), "REF", "Acme Ltd", amount, "USD",
        new DateTime(2026, 10, 5, 0, 0, 0, DateTimeKind.Utc), null,
        "General", "US", status, status, "pending", null, "low", null, 2m, "INV");

    private static ApDashboardResult Build(ApDashboardPeriod period, List<ApDashboardInvoiceDto> now, List<ApDashboardInvoiceDto> before) =>
        ApDashboardBuilder.Build(
            new ApDashboardRequest(Period: period), Start, End, Start.AddMonths(-1), Start.AddTicks(-1),
            now, before, ApDashboardFilterSupport.BuildFilterOptions(now));

    [Fact]
    public void No_previous_data_is_not_reported_as_plus_100_percent()
    {
        var r = Build(ApDashboardPeriod.ThisMonth, [Invoice(500m, "pending")], []);
        var kpi = r.Kpis.Single(k => k.Key == "total_outstanding");
        Assert.Null(kpi.ChangePercent);
        Assert.Equal("No prior data", kpi.ComparisonChangeLabel);
        Assert.Equal("flat", kpi.Trend);
    }

    [Fact]
    public void Real_change_is_still_reported()
    {
        var r = Build(ApDashboardPeriod.ThisMonth, [Invoice(150m, "pending")], [Invoice(100m, "pending")]);
        Assert.Equal(50m, r.Kpis.Single(k => k.Key == "total_outstanding").ChangePercent);
    }

    [Fact]
    public void All_time_has_no_comparison()
    {
        var r = Build(ApDashboardPeriod.All, [Invoice(500m, "pending")], [Invoice(500m, "pending")]);
        Assert.All(r.Kpis, k => { Assert.Null(k.ChangePercent); Assert.Equal("All time", k.ComparisonLabel); });
    }

    [Fact]
    public void Dpo_is_unpaid_share_of_invoiced_times_days()
    {
        // 25% of the invoiced amount is unpaid, window is 30 days: about 7.5 days -> 8 (rounded)
        var dpo = ApDashboardBuilder.ComputeDpoDays(
            [Invoice(75m, "paid"), Invoice(25m, "pending")], Start, End);
        Assert.Equal(8m, dpo);
    }

    [Fact]
    public void Dpo_is_null_when_nothing_was_invoiced() =>
        Assert.Null(ApDashboardBuilder.ComputeDpoDays([], Start, End));

    [Fact]
    public void A_rejected_invoice_is_neither_paid_nor_owed()
    {
        var r = Build(ApDashboardPeriod.ThisMonth,
            [Invoice(100m, "paid"), Invoice(40m, "pending"), Invoice(900m, "rejected")], []);

        Assert.Equal(100m, r.Kpis.Single(k => k.Key == "total_paid").Value);
        Assert.Equal(40m, r.Kpis.Single(k => k.Key == "total_outstanding").Value);
    }

    [Fact]
    public void Spend_leaves_out_rejected_and_duplicate_invoices()
    {
        var r = Build(ApDashboardPeriod.ThisMonth,
            [Invoice(100m, "paid"), Invoice(40m, "pending"), Invoice(900m, "rejected"), Invoice(70m, "duplicate")], []);

        Assert.Equal(140m, r.TopSuppliersByInvoice.Single().Amount);
        Assert.Equal(140m, r.DepartmentSpend.Single().Amount);
    }

    [Fact]
    public void A_rejected_request_on_an_end_step_is_not_paid() =>
        Assert.Equal("rejected", ApDashboardQueryService.ResolvePaymentStatus("Completed", "Reject", "END", null));

    [Theory]
    [InlineData("Reject", "rejected")]
    [InlineData("Approve", "paid")]
    public void A_finished_request_reports_the_decision_before_its_blank_end_row(string decision, string expected)
    {
        var state = ApDashboardQueryService.LatestState(
            [new(null, "END"), new(decision, "INTERNAL_ACTOR"), new("Verified", "INTERNAL_ACTOR")]);

        Assert.Equal(expected, ApDashboardQueryService.ResolvePaymentStatus("Completed", state.Review, state.StageType, null));
    }

    [Fact]
    public void A_forward_row_is_not_taken_as_the_decision()
    {
        var state = ApDashboardQueryService.LatestState(
            [new(null, "END"), new("Forward", "INTERNAL_ACTOR"), new("Reject", "INTERNAL_ACTOR")]);

        Assert.Equal("Reject", state.Review);
    }

    [Fact]
    public void An_open_step_does_not_inherit_an_earlier_rejection()
    {
        var state = ApDashboardQueryService.LatestState(
            [new(null, "INTERNAL_ACTOR"), new("Reject", "INTERNAL_ACTOR")]);

        Assert.Null(state.Review);
    }

    [Fact]
    public void A_held_duplicate_is_not_owed_and_does_not_change_dpo()
    {
        var r = Build(ApDashboardPeriod.ThisMonth,
            [Invoice(75m, "paid"), Invoice(25m, "pending"), Invoice(900m, "duplicate")], []);

        Assert.Equal(25m, r.Kpis.Single(k => k.Key == "total_outstanding").Value);
        Assert.Equal(8m, ApDashboardBuilder.ComputeDpoDays(
            [Invoice(75m, "paid"), Invoice(25m, "pending"), Invoice(900m, "duplicate")], Start, End));
    }

    [Fact]
    public void A_duplicate_counts_again_once_someone_verifies_it()
    {
        var held = ApDashboardQueryService.LatestState([new(null, "INTERNAL_ACTOR"), new("Duplicate", "AGENT")]);
        var verified = ApDashboardQueryService.LatestState(
            [new(null, "INTERNAL_ACTOR"), new("Verify", "INTERNAL_ACTOR"), new("Duplicate", "AGENT")]);

        Assert.False(held.Accepted);
        Assert.True(verified.Accepted);
        Assert.Equal("duplicate", ApDashboardQueryService.ResolvePaymentStatus("Running", held.Review, held.StageType, null, true));
    }

    [Theory]
    [InlineData("""{"invoice_errors":{"severity":"DUPLICATE"}}""", true)]
    [InlineData("""{"invoice_errors":{"severity":"NONE"}}""", false)]
    [InlineData("""{"decision":"Matched"}""", false)]
    public void Duplicate_flag_is_read_from_the_agent_result(string json, bool expected)
    {
        using var doc = System.Text.Json.JsonDocument.Parse(json);
        Assert.Equal(expected, ApDashboardQueryService.IsFlaggedDuplicate(doc.RootElement));
    }
}
