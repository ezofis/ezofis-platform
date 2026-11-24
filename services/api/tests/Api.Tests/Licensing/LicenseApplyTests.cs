using SaaSApp.Api.Services.Licensing;

namespace SaaSApp.Api.Tests.Licensing;

public sealed class LicenseApplyTests
{
    private static readonly DateOnly Today = new(2026, 11, 24);
    private static readonly LicenseState Trial = new("TRIAL", "EXPIRED", "METERED", 5, Today.AddDays(-10), Today.AddDays(-3), 0, false, []);
    private static readonly LicenseState Business = new("BUSINESS", "ACTIVE", "METERED", 30, new(2026, 1, 1), new(2026, 12, 31), 0, false,
        [new LicenseFeatureQty { Code = "PORTAL", Qty = 1 }]);

    private static LicensePayload Key(string type, string? plan = null, int? users = null, LicenseCredits? credits = null,
        LicenseTerm? term = null, List<LicenseFeatureQty>? features = null) => new()
    {
        KeyId = "LK-T", Type = type, Plan = plan, Users = users, Credits = credits, Term = term, Features = features ?? [],
        CustomerId = "CU-1", EntityId = "EN-1-01", Binding = new LicenseBinding(), IssuedBy = "t",
    };

    [Fact]
    public void Plan_activation_moves_expired_trial_to_active_paid()
    {
        var after = LicenseApplyService.ComputeAfter(Trial,
            Key("PLAN_ACTIVATION", "BUSINESS", 30, term: new LicenseTerm { Start = Today, End = Today.AddYears(1).AddDays(-1) },
                features: [new LicenseFeatureQty { Code = "MULTI_AGENT", Qty = 1 }]), Today);

        Assert.Equal("BUSINESS", after.Plan);
        Assert.Equal("ACTIVE", after.Status);
        Assert.Equal(30, after.MaxUsers);
        Assert.Equal(Today, after.TermStart);
        Assert.True(after.IsPaid);
        Assert.Single(after.Features);
    }

    [Fact]
    public void Addon_users_adds_seats_and_keeps_term()
    {
        var after = LicenseApplyService.ComputeAfter(Business, Key("ADDON_USERS", users: 5), Today);
        Assert.Equal(35, after.MaxUsers);
        Assert.Equal(Business.TermEnd, after.TermEnd);
    }

    [Fact]
    public void Feature_key_adds_to_existing_quantities()
    {
        var after = LicenseApplyService.ComputeAfter(Business, Key("FEATURE", features: [new LicenseFeatureQty { Code = "PORTAL", Qty = 2 }]), Today);
        Assert.Equal(3, after.Features.Single(f => f.Code == "PORTAL").Qty);
    }

    [Fact]
    public void Upgrade_keeps_term_start()
    {
        var after = LicenseApplyService.ComputeAfter(Business,
            Key("PLAN_UPGRADE", "ENTERPRISE", 120, term: new LicenseTerm { Start = Today, End = new(2026, 12, 31), Coterm = true }), Today);
        Assert.Equal("ENTERPRISE", after.Plan);
        Assert.Equal(new DateOnly(2026, 1, 1), after.TermStart);
    }

    [Fact]
    public void Trial_extension_counts_and_reopens_trial()
    {
        var after = LicenseApplyService.ComputeAfter(Trial, Key("TRIAL_EXTENSION", "TRIAL", term: new LicenseTerm { Start = Trial.TermStart!.Value, End = Today.AddDays(7) }), Today);
        Assert.Equal("TRIAL", after.Status);
        Assert.Equal(1, after.TrialExtensions);
        Assert.Equal(Today.AddDays(7), after.TermEnd);
    }

    [Theory]
    [InlineData("MONTHLY", 1500, "METERED", 1500)]
    [InlineData("YEARLY", 72000, "METERED", 6000)]
    [InlineData("YEARLY", 60001, "METERED", 5001)]
    [InlineData("ONE_OFF", 5000, "METERED", 5000)]
    [InlineData("YEARLY", null, "FAIR_USAGE", LicenseApplyService.FairUsageMonthlyCredits)]
    public void Monthly_credits(string cycle, int? amount, string mode, int expected) =>
        Assert.Equal(expected, LicenseApplyService.MonthlyCredits(Key("PLAN_ACTIVATION", credits: new LicenseCredits { Cycle = cycle, Amount = amount, Mode = mode })));
}
