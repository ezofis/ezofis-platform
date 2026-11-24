using SaaSApp.Api.Services.Licensing;
using SaaSApp.Catalog.Entities;

namespace SaaSApp.Api.Tests.Licensing;

public sealed class LicenseRulesTests
{
    private static readonly DateOnly Today = new(2026, 11, 23);

    private static readonly Dictionary<string, LaPlan> Plans = new()
    {
        ["TRIAL"] = new() { PlanCode = "TRIAL", Name = "Trial", Rank = 0, MinUsers = 1, MaxUsers = 5, MinCredits = 500, CreditCycle = "ONE_OFF", MaxExtensions = 1, DefaultGraceDays = 15 },
        ["STARTER"] = new() { PlanCode = "STARTER", Name = "Starter", Rank = 1, MinUsers = 1, MaxUsers = 10, MinCredits = 1500, CreditCycle = "MONTHLY", DefaultGraceDays = 15 },
        ["BUSINESS"] = new() { PlanCode = "BUSINESS", Name = "Business", Rank = 2, MinUsers = 25, MinCredits = 60000, CreditsPerUser = 2400, CreditCycle = "YEARLY", DefaultGraceDays = 15,
            FeaturesJson = """[{"code":"MULTI_AGENT","qty":1},{"code":"PORTAL","qty":1}]""" },
        ["ENTERPRISE"] = new() { PlanCode = "ENTERPRISE", Name = "Enterprise", Rank = 3, MinUsers = 100, MinCredits = 300000, CreditsPerUser = 3000, CreditCycle = "YEARLY", DefaultGraceDays = 15 },
    };

    private static readonly Dictionary<string, LaFeature> Features = new()
    {
        ["SSO_SAML"] = new() { FeatureCode = "SSO_SAML", Name = "SSO / SAML", QtyType = "ONOFF", AllowedPlans = ["BUSINESS", "ENTERPRISE"] },
        ["MULTI_AGENT"] = new() { FeatureCode = "MULTI_AGENT", Name = "Multi-agent", QtyType = "ONOFF", AllowedPlans = ["BUSINESS", "ENTERPRISE"] },
        ["PORTAL"] = new() { FeatureCode = "PORTAL", Name = "Portals", QtyType = "PORTALS", AllowedPlans = ["BUSINESS", "ENTERPRISE"] },
        ["CAPTURE_STATION"] = new() { FeatureCode = "CAPTURE_STATION", Name = "Capture Station", QtyType = "DEVICES", AllowedPlans = ["STARTER", "BUSINESS", "ENTERPRISE"] },
    };

    private static readonly LicenseState Trial = new("TRIAL", "TRIAL", "METERED", 5, Today.AddDays(-3), Today.AddDays(4), 0, false, []);
    private static readonly LicenseState Business40 = new("BUSINESS", "ACTIVE", "METERED", 40, new(2026, 1, 1), new(2026, 12, 31), 0, false, []);
    private static readonly LicenseState Starter8 = new("STARTER", "ACTIVE", "METERED", 8, new(2026, 1, 1), new(2026, 12, 31), 0, false, []);

    private static (LicensePayload P, List<LicenseRuleError> Errors) Run(KeyRequest req, LicenseState cur)
    {
        var p = LicenseCenterService.BuildPayload(req, cur, Plans, Today);
        return (p, LicenseRules.Check(p, cur, Plans, Features));
    }

    [Fact]
    public void Plan_activation_prefills_credits_term_and_included_features()
    {
        var (p, errors) = Run(new KeyRequest("DP-1", "PLAN_ACTIVATION", Plan: "business", Users: 40), Trial);

        Assert.Empty(errors);
        Assert.Equal("BUSINESS", p.Plan);
        Assert.Equal(96000, p.Credits!.Amount);          // 40 × 2,400 > 60,000 minimum
        Assert.Equal("YEARLY", p.Credits.Cycle);
        Assert.Equal(Today, p.Term!.Start);
        Assert.Equal(Today.AddYears(1).AddDays(-1), p.Term.End);
        Assert.Contains(p.Features, f => f.Code == "MULTI_AGENT");
    }

    [Theory]
    [InlineData("STARTER", 11, "LIC_PLAN_CAP")]
    [InlineData("BUSINESS", 24, "LIC_RULE")]
    [InlineData("ENTERPRISE", 99, "LIC_RULE")]
    [InlineData("TRIAL", 3, "LIC_RULE")]
    public void Plan_user_limits(string plan, int users, string code)
    {
        var (_, errors) = Run(new KeyRequest("DP-1", "PLAN_ACTIVATION", Plan: plan, Users: users), Trial);
        Assert.Contains(errors, e => e.Code == code);
    }

    [Fact]
    public void Plan_activation_on_a_paid_tenant_fails_but_legacy_is_allowed()
    {
        Assert.NotEmpty(Run(new KeyRequest("DP-1", "PLAN_ACTIVATION", Plan: "BUSINESS", Users: 40), Business40).Errors);
        Assert.Empty(Run(new KeyRequest("DP-1", "PLAN_ACTIVATION", Plan: "BUSINESS", Users: 40), Business40 with { IsLegacy = true }).Errors);
    }

    [Fact]
    public void Addon_users_respects_starter_cap_and_needs_paid_plan()
    {
        Assert.Contains(Run(new KeyRequest("DP-1", "ADDON_USERS", Users: 3), Starter8).Errors, e => e.Code == "LIC_PLAN_CAP");
        Assert.Empty(Run(new KeyRequest("DP-1", "ADDON_USERS", Users: 2), Starter8).Errors);
        Assert.Contains(Run(new KeyRequest("DP-1", "ADDON_USERS", Users: 2), Trial).Errors, e => e.Code == "LIC_NEEDS_PLAN");
    }

    [Fact]
    public void Addon_users_is_coterminous()
    {
        var (p, _) = Run(new KeyRequest("DP-1", "ADDON_USERS", Users: 5), Business40);
        Assert.Equal(Business40.TermEnd, p.Term!.End);
        Assert.True(p.Term.Coterm);
    }

    [Fact]
    public void Addon_credits_blocked_for_fair_usage()
    {
        var fair = Business40 with { CreditMode = "FAIR_USAGE" };
        Assert.NotEmpty(Run(new KeyRequest("DP-1", "ADDON_CREDITS", Credits: 5000), fair).Errors);
        Assert.Empty(Run(new KeyRequest("DP-1", "ADDON_CREDITS", Credits: 5000), Business40).Errors);
    }

    [Fact]
    public void Renewal_starts_the_day_after_current_end()
    {
        var (p, errors) = Run(new KeyRequest("DP-1", "RENEWAL"), Business40);
        Assert.Empty(errors);
        Assert.Equal(new DateOnly(2027, 1, 1), p.Term!.Start);
        Assert.Equal(40, p.Users);

        var (_, wrong) = Run(new KeyRequest("DP-1", "RENEWAL", TermStart: new DateOnly(2027, 2, 1)), Business40);
        Assert.Contains(wrong, e => e.Message.Contains("2027-01-01"));
    }

    [Fact]
    public void Upgrade_must_go_up()
    {
        Assert.NotEmpty(Run(new KeyRequest("DP-1", "PLAN_UPGRADE", Plan: "STARTER", Users: 5), Business40).Errors);
        Assert.Empty(Run(new KeyRequest("DP-1", "PLAN_UPGRADE", Plan: "BUSINESS", Users: 25), Starter8).Errors);
    }

    [Fact]
    public void Trial_extension_once_only()
    {
        var (p, errors) = Run(new KeyRequest("DP-1", "TRIAL_EXTENSION"), Trial);
        Assert.Empty(errors);
        Assert.Equal(Trial.TermEnd!.Value.AddDays(7), p.Term!.End);

        Assert.NotEmpty(Run(new KeyRequest("DP-1", "TRIAL_EXTENSION"), Trial with { TrialExtensions = 1 }).Errors);
        Assert.NotEmpty(Run(new KeyRequest("DP-1", "TRIAL_EXTENSION"), Business40).Errors);
    }

    [Fact]
    public void Feature_not_allowed_on_plan()
    {
        var errors = Run(new KeyRequest("DP-1", "FEATURE", Features: [new() { Code = "SSO_SAML" }]), Starter8).Errors;
        Assert.Contains(errors, e => e.Message.Contains("not available on the STARTER plan"));
        Assert.Empty(Run(new KeyRequest("DP-1", "FEATURE", Features: [new() { Code = "CAPTURE_STATION", Qty = 3 }]), Starter8).Errors);
    }

    [Fact]
    public void Fair_usage_has_no_amount_and_needs_approval()
    {
        var (p, errors) = Run(new KeyRequest("DP-1", "PLAN_ACTIVATION", Plan: "BUSINESS", Users: 40, CreditMode: "FAIR_USAGE"), Trial);
        Assert.Empty(errors);
        Assert.Null(p.Credits!.Amount);
        Assert.Equal(["FAIR_USAGE"], LicenseRules.ApprovalReasons(p, Trial, new LicenseApprovalOptions()));
    }

    [Fact]
    public void Approval_thresholds()
    {
        var o = new LicenseApprovalOptions();
        var (small, _) = Run(new KeyRequest("DP-1", "PLAN_ACTIVATION", Plan: "BUSINESS", Users: 30), Trial);
        Assert.Empty(LicenseRules.ApprovalReasons(small, Trial, o));

        var (ent, _) = Run(new KeyRequest("DP-1", "PLAN_ACTIVATION", Plan: "ENTERPRISE", Users: 120), Trial);
        var reasons = LicenseRules.ApprovalReasons(ent, Trial, o);
        Assert.Contains("ENTERPRISE", reasons);
        Assert.Contains("USERS_OVER_LIMIT", reasons);
        Assert.Contains("CREDITS_OVER_LIMIT", reasons);

        var (twoYears, _) = Run(new KeyRequest("DP-1", "PLAN_ACTIVATION", Plan: "BUSINESS", Users: 30, TermEnd: Today.AddYears(2)), Trial);
        Assert.Contains("TERM_OVER_1Y", LicenseRules.ApprovalReasons(twoYears, Trial, o));

        var (addon, _) = Run(new KeyRequest("DP-1", "ADDON_USERS", Users: 70), Business40);   // 40 + 70 = 110
        Assert.Contains("USERS_OVER_LIMIT", LicenseRules.ApprovalReasons(addon, Business40, o));
    }
}
