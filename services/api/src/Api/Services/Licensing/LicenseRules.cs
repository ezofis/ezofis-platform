using System.Text.Json;
using SaaSApp.Catalog.Entities;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>A tenant's current license, as the rules see it (from license.lic_subscription).</summary>
public sealed record LicenseState(
    string Plan,
    string Status,
    string CreditMode,
    int MaxUsers,
    DateOnly? TermStart,
    DateOnly? TermEnd,
    int TrialExtensions,
    bool IsLegacy,
    IReadOnlyList<LicenseFeatureQty> Features)
{
    public static LicenseState From(LicSubscription? s) => s == null
        ? new(LicensePlanCode.Trial, LicenseSubscriptionStatus.Trial, LicenseCreditMode.Metered, 5, null, null, 0, false, [])
        : new(s.Plan, s.Status, s.CreditMode, s.MaxUsers, s.TermStart, s.TermEnd, s.TrialExtensions, s.IsLegacy,
            JsonSerializer.Deserialize<List<LicenseFeatureQty>>(s.FeaturesJson, LicenseFormat.Json) ?? []);

    public bool IsPaid => Plan != LicensePlanCode.Trial;
    public bool IsActivePaid => IsPaid && Status is LicenseSubscriptionStatus.Active or LicenseSubscriptionStatus.Grace;
}

public sealed record LicenseRuleError(string Code, string Message);

/// <summary>
/// Precondition checks for each key type (spec 4.3 / check 7). The License Center runs them before
/// signing and the customer's Apply runs them again, so ops cannot issue a key that will fail.
/// </summary>
public static class LicenseRules
{
    public static readonly string[] SupportedTypes =
    [
        LicenseKeyType.PlanActivation, LicenseKeyType.AddonUsers, LicenseKeyType.AddonCredits,
        LicenseKeyType.PlanUpgrade, LicenseKeyType.Renewal, LicenseKeyType.Feature, LicenseKeyType.TrialExtension,
    ];

    public static List<LicenseRuleError> Check(
        LicensePayload p, LicenseState cur, IReadOnlyDictionary<string, LaPlan> plans, IReadOnlyDictionary<string, LaFeature> features)
    {
        var errors = new List<LicenseRuleError>();
        void Fail(string code, string msg) => errors.Add(new(code, msg));

        if (!SupportedTypes.Contains(p.Type)) { Fail("LIC_RULE", $"Key type {p.Type} is not supported yet."); return errors; }

        LaPlan? target = p.Plan != null && plans.TryGetValue(p.Plan, out var tp) ? tp : null;
        plans.TryGetValue(cur.Plan, out var current);

        switch (p.Type)
        {
            case LicenseKeyType.PlanActivation:
                // Trial / Expired, or a legacy tenant that never had a key.
                if (cur.IsPaid && !cur.IsLegacy)
                    Fail("LIC_RULE", "This workspace already has a paid plan. Use an upgrade, add-on or renewal key.");
                CheckPlanAndUsers(target, p.Users, Fail);
                break;

            case LicenseKeyType.PlanUpgrade:
                if (!cur.IsActivePaid) Fail("LIC_NEEDS_PLAN", "An upgrade needs an active paid plan. Apply your plan key first.");
                CheckPlanAndUsers(target, p.Users, Fail);
                if (target != null && current != null && target.Rank <= current.Rank)
                    Fail("LIC_RULE", $"{target.Name} is not higher than the current {current.Name} plan.");
                break;

            case LicenseKeyType.Renewal:
                if (!cur.IsPaid || cur.Status is LicenseSubscriptionStatus.Trial or LicenseSubscriptionStatus.Expired)
                    Fail("LIC_NEEDS_PLAN", "A renewal needs a paid plan (active, in grace or read-only).");
                CheckPlanAndUsers(target, p.Users, Fail);
                if (cur.TermEnd is { } end && p.Term != null && p.Term.Start != end.AddDays(1))
                    Fail("LIC_RULE", $"A renewal must start on {end.AddDays(1):yyyy-MM-dd}, the day after the current term ends.");
                break;

            case LicenseKeyType.AddonUsers:
                if (!cur.IsActivePaid) Fail("LIC_NEEDS_PLAN", "This add-on needs an active paid plan. Apply your plan key first.");
                if (p.Users is not > 0) Fail("LIC_RULE", "Enter how many users to add.");
                else if (current?.MaxUsers is { } cap && cur.MaxUsers + p.Users > cap)
                    Fail("LIC_PLAN_CAP", $"{current.Name} allows up to {cap} users. Ask EZOFIS about upgrading to Business.");
                break;

            case LicenseKeyType.AddonCredits:
                if (!cur.IsActivePaid) Fail("LIC_NEEDS_PLAN", "This add-on needs an active paid plan. Apply your plan key first.");
                if (cur.CreditMode == LicenseCreditMode.FairUsage) Fail("LIC_RULE", "This workspace uses Fair Usage; it has no credit balance to top up.");
                if (p.Credits?.Amount is not > 0) Fail("LIC_RULE", "Enter the number of credits.");
                break;

            case LicenseKeyType.Feature:
                if (!cur.IsActivePaid) Fail("LIC_NEEDS_PLAN", "This add-on needs an active paid plan. Apply your plan key first.");
                if (p.Features.Count == 0) Fail("LIC_RULE", "Choose at least one feature.");
                break;

            case LicenseKeyType.TrialExtension:
                if (cur.Plan != LicensePlanCode.Trial || cur.Status is not (LicenseSubscriptionStatus.Trial or LicenseSubscriptionStatus.Expired))
                    Fail("LIC_RULE", "A trial extension needs a workspace that is still on the trial.");
                var max = plans.TryGetValue(LicensePlanCode.Trial, out var trial) ? trial.MaxExtensions : 1;
                if (cur.TrialExtensions >= max)
                    Fail("LIC_RULE", max == 1 ? "The trial was already extended once." : $"The trial was already extended {max} times.");
                break;
        }

        // Features must exist and be allowed on the plan the tenant will have.
        var planAfter = target?.PlanCode ?? cur.Plan;
        foreach (var f in p.Features)
        {
            if (!features.TryGetValue(f.Code, out var def)) Fail("LIC_RULE", $"Unknown feature {f.Code}.");
            else if (!def.AllowedPlans.Contains(planAfter)) Fail("LIC_RULE", $"{def.Name} is not available on the {planAfter} plan.");
            if (f.Qty < 1) Fail("LIC_RULE", $"{f.Code}: quantity must be at least 1.");
        }

        if (p.Credits is { Mode: LicenseCreditMode.FairUsage, Amount: not null })
            Fail("LIC_RULE", "Fair Usage keys carry no credit amount.");
        if (p.Term != null && p.Term.End < p.Term.Start) Fail("LIC_RULE", "The term ends before it starts.");
        return errors;
    }

    private static void CheckPlanAndUsers(LaPlan? plan, int? users, Action<string, string> fail)
    {
        if (plan == null || plan.PlanCode == LicensePlanCode.Trial) { fail("LIC_RULE", "Choose Starter, Business or Enterprise."); return; }
        if (users is not > 0) { fail("LIC_RULE", "Enter the number of users."); return; }
        if (plan.MaxUsers is { } max && users > max)
            fail("LIC_PLAN_CAP", $"{plan.Name} allows up to {max} users. Ask EZOFIS about upgrading to Business.");
        if (users < plan.MinUsers) fail("LIC_RULE", $"{plan.Name} starts at {plan.MinUsers} users.");
    }

    /// <summary>Default credits per cycle for a plan and user count (catalogue rule).</summary>
    public static int DefaultCredits(LaPlan plan, int users) =>
        plan.CreditsPerUser is { } perUser ? Math.Max(plan.MinCredits, perUser * users) : plan.MinCredits;

    /// <summary>Why this key needs EZOFIS approval before it is signed (empty = no approval).</summary>
    public static List<string> ApprovalReasons(LicensePayload p, LicenseState cur, LicenseApprovalOptions o)
    {
        var reasons = new List<string>();
        if (p.Credits?.Mode == LicenseCreditMode.FairUsage) reasons.Add("FAIR_USAGE");
        if (p.Plan == LicensePlanCode.Enterprise && p.Type != LicenseKeyType.TrialExtension) reasons.Add("ENTERPRISE");
        var users = p.Type == LicenseKeyType.AddonUsers ? cur.MaxUsers + (p.Users ?? 0) : p.Users ?? 0;
        if (users > o.UsersOver) reasons.Add("USERS_OVER_LIMIT");
        var yearlyCredits = (p.Credits?.Amount ?? 0) * (p.Credits?.Cycle == "MONTHLY" ? 12 : 1);
        if (yearlyCredits > o.CreditsOver) reasons.Add("CREDITS_OVER_LIMIT");
        if (p.Term != null && p.Type != LicenseKeyType.TrialExtension && p.Term.End.DayNumber - p.Term.Start.DayNumber > 366)
            reasons.Add("TERM_OVER_1Y");
        return reasons;
    }
}

/// <summary>Config section <c>Licensing:Approval</c>.</summary>
public sealed class LicenseApprovalOptions
{
    public const string SectionName = "Licensing:Approval";
    public int UsersOver { get; set; } = 100;
    public int CreditsOver { get; set; } = 100_000;
    /// <summary>Lets the requester approve their own key. Development / single-person setups only.</summary>
    public bool AllowSelfApproval { get; set; }
    /// <summary>Days a new key can be applied for (activation window).</summary>
    public int ActivationWindowDays { get; set; } = 30;
}
