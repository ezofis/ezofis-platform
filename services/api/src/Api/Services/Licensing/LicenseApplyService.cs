using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>A tenant's license as the customer app shows it (GET api/license/current).</summary>
public sealed record CurrentLicense(
    Guid TenantId,
    string Plan,
    string PlanName,
    string Status,
    string CreditMode,
    int MaxUsers,
    int UsersInUse,
    DateOnly? TermStart,
    DateOnly? TermEnd,
    bool IsTrial,
    bool IsPaid,
    bool IsLegacy,
    bool CanCreateSandbox,
    IReadOnlyList<LicenseFeatureQty> Features);

public sealed record LicenseApplyResult(
    bool Ok,
    IReadOnlyList<LicenseRuleError> Errors,
    LicenseState? Before,
    LicenseState? After,
    LicensePayload? Payload)
{
    public static LicenseApplyResult Fail(string code, string message) => new(false, [new(code, message)], null, null, null);
}

/// <summary>
/// Deployment side: validates a signed key against this tenant (spec 10.1 checks 1–7) and applies it in one
/// transaction (spec 10.2): applied key, subscription, credits (dbo.creditMaster), catalog tenant status, audit.
/// </summary>
public sealed class LicenseApplyService(
    IDbContextFactory<CatalogDbContext> dbFactory,
    ILicenseVerifier verifier,
    TimeProvider clock,
    ILogger<LicenseApplyService> logger)
{
    private DateOnly Today => DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);

    /// <summary>The App tenant whose license applies: a sandbox reads its paired App's license.</summary>
    public static async Task<Tenant?> ResolveLicenseTenantAsync(CatalogDbContext db, Guid tenantId, CancellationToken ct)
    {
        var t = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        if (t is { Environment: TenantEnvironment.Sandbox, PairedTenantId: { } app })
            return await db.Tenants.AsNoTracking().FirstOrDefaultAsync(x => x.Id == app, ct) ?? t;
        return t;
    }

    /// <summary>Current state: lic_subscription, or (no row yet) the trial from catalog.Tenants.</summary>
    public static async Task<LicenseState> GetStateAsync(CatalogDbContext db, Tenant tenant, DateTime nowUtc, CancellationToken ct)
    {
        var sub = await db.LicSubscriptions.AsNoTracking().FirstOrDefaultAsync(s => s.TenantId == tenant.Id, ct);
        if (sub != null) return LicenseState.From(sub);
        var expired = tenant.SubscriptionStatus == TenantSubscriptionStatus.Expired
                      || tenant.TrialEndsAtUtc is { } end && end < nowUtc;
        if (tenant.SubscriptionStatus == TenantSubscriptionStatus.Paid)
            return new(LicensePlanCode.Business, LicenseSubscriptionStatus.Active, LicenseCreditMode.Metered, 25,
                DateOnly.FromDateTime(tenant.CreatedAtUtc), null, 0, true, []);
        return new(LicensePlanCode.Trial, expired ? LicenseSubscriptionStatus.Expired : LicenseSubscriptionStatus.Trial,
            LicenseCreditMode.Metered, 5, DateOnly.FromDateTime(tenant.CreatedAtUtc),
            tenant.TrialEndsAtUtc is { } e ? DateOnly.FromDateTime(e) : null, 0, false, []);
    }

    public async Task<CurrentLicense?> GetCurrentAsync(Guid tenantId, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var tenant = await ResolveLicenseTenantAsync(db, tenantId, ct);
        if (tenant == null) return null;
        var s = await GetStateAsync(db, tenant, clock.GetUtcNow().UtcDateTime, ct);
        var plan = await db.LaPlans.AsNoTracking().FirstOrDefaultAsync(p => p.PlanCode == s.Plan, ct);
        var inUse = await db.UserTenants.AsNoTracking().CountAsync(u => u.TenantId == tenant.Id, ct);
        var active = s.Status is LicenseSubscriptionStatus.Active or LicenseSubscriptionStatus.Grace;
        return new CurrentLicense(
            tenant.Id, s.Plan, plan?.Name ?? s.Plan, s.Status, s.CreditMode, s.MaxUsers, inUse, s.TermStart, s.TermEnd,
            IsTrial: s.Plan == LicensePlanCode.Trial, IsPaid: s.IsPaid, IsLegacy: s.IsLegacy,
            CanCreateSandbox: active && s.Plan is LicensePlanCode.Starter or LicensePlanCode.Business or LicensePlanCode.Enterprise,
            s.Features);
    }

    /// <summary>Runs checks 1–7 without writing anything; returns before/after for the review screen.</summary>
    public async Task<LicenseApplyResult> PreviewAsync(Guid tenantId, string token, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        return (await ValidateAsync(db, tenantId, token, ct)).Result;
    }

    public async Task<LicenseApplyResult> ApplyAsync(Guid tenantId, string token, string actor, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var (result, tenantRow) = await ValidateAsync(db, tenantId, token, ct);
        if (!result.Ok) return result;
        var p = result.Payload!;
        var now = clock.GetUtcNow().UtcDateTime;

        // NpgsqlRetryingExecutionStrategy: a user transaction must run inside the strategy as one retriable unit.
        var strategy = db.Database.CreateExecutionStrategy();
        var tenantRowId = tenantRow!.Id;
        await strategy.ExecuteAsync(async () =>
        {
            db.ChangeTracker.Clear();
            await using var tx = await db.Database.BeginTransactionAsync(ct);
            var sub = await db.LicSubscriptions.FirstOrDefaultAsync(s => s.TenantId == tenantRowId, ct);
            if (sub == null)
            {
                sub = new LicSubscription { TenantId = tenantRowId };
                db.LicSubscriptions.Add(sub);
            }
            var after = result.After!;
            sub.Plan = after.Plan;
            sub.Status = after.Status;
            sub.CreditMode = after.CreditMode;
            sub.MaxUsers = after.MaxUsers;
            sub.FeaturesJson = JsonSerializer.Serialize(after.Features, LicenseFormat.Json);
            sub.TermStart = after.TermStart;
            sub.TermEnd = after.TermEnd;
            sub.GraceDays = p.GraceDays;
            sub.GraceUntil = after.TermEnd?.AddDays(p.GraceDays);
            sub.TrialExtensions = after.TrialExtensions;
            sub.IsLegacy = false;
            sub.UpdatedAt = now;

            db.LicAppliedKeys.Add(new LicAppliedKey
            {
                KeyId = p.KeyId, TenantId = sub.TenantId, Type = p.Type, SignedToken = token.Trim(),
                PayloadJson = JsonSerializer.Serialize(p, LicenseFormat.Json),
                BeforeStateJson = JsonSerializer.Serialize(result.Before, LicenseFormat.Json),
                AfterStateJson = JsonSerializer.Serialize(after, LicenseFormat.Json),
                AppliedBy = actor, AppliedAt = now,
            });

            await GrantCreditsAsync(db, sub.TenantId, p, after, now, ct);

            // catalog.Tenants: paid, trial lock cleared (TrialEndsAtUtc is kept as history).
            var tenant = await db.Tenants.FirstAsync(t => t.Id == sub.TenantId, ct);
            if (after.IsPaid)
            {
                tenant.SubscriptionStatus = TenantSubscriptionStatus.Paid;
                tenant.UpgradedAtUtc ??= now;
                tenant.LockedAtUtc = null;
                tenant.DeleteAfterUtc = null;
            }
            else if (p.Type == LicenseKeyType.TrialExtension && after.TermEnd is { } trialEnd)
            {
                tenant.SubscriptionStatus = TenantSubscriptionStatus.Trial;
                tenant.TrialEndsAtUtc = trialEnd.ToDateTime(new TimeOnly(23, 59, 59), DateTimeKind.Utc);
                tenant.TrialExtendedAtUtc = now;
                tenant.LockedAtUtc = null;
                tenant.DeleteAfterUtc = null;
            }
            tenant.ModifiedAtUtc = now;

            var key = await db.LaLicenseKeys.FirstOrDefaultAsync(k => k.KeyId == p.KeyId, ct);
            if (key != null)
            {
                key.Status = LicenseKeyStatus.Activated;
                key.ActivatedAt = now;
                key.ActivatedBy = actor;
            }
            db.LicAuditLog.Add(new LicAuditEntry { At = now, TenantId = sub.TenantId, Actor = actor, Action = "KEY_APPLIED", KeyId = p.KeyId,
                DetailJson = JsonSerializer.Serialize(new { p.Type, before = result.Before, after }, LicenseFormat.Json) });
            db.LaAuditLog.Add(new LaAuditEntry { At = now, Actor = actor, Action = "KEY_ACTIVATED", KeyId = p.KeyId, DeploymentId = key?.DeploymentId });

            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
        });
        logger.LogInformation("License key {KeyId} ({Type}) applied to tenant {TenantId} by {Actor}", p.KeyId, p.Type, tenantRowId, actor);
        return result;
    }

    private async Task<(LicenseApplyResult Result, Tenant? Tenant)> ValidateAsync(CatalogDbContext db, Guid tenantId, string token, CancellationToken ct)
    {
        var tenant = await ResolveLicenseTenantAsync(db, tenantId, ct);
        if (tenant == null) return (LicenseApplyResult.Fail("LIC_WRONG_TARGET", "Workspace not found."), null);

        // 1. signature
        var v = verifier.Verify(token);
        if (!v.Ok) return (LicenseApplyResult.Fail("LIC_INVALID", "This key isn't valid. Check you copied all of it, or upload the .lic file instead."), tenant);
        var p = v.Payload!;
        // 2. product
        if (p.Product != LicenseFormat.Product || p.MajorVersion != LicenseFormat.MajorVersion)
            return (LicenseApplyResult.Fail("LIC_INVALID", "This key is for another product or version."), tenant);
        // 3. binding
        if (p.Binding.Mode != LicenseDeploymentMode.Cloud || p.Binding.TenantId != tenant.Id)
            return (LicenseApplyResult.Fail("LIC_WRONG_TARGET", $"This key belongs to a different workspace. Check that EZOFIS issued it for Tenant ID {tenant.Id}."), tenant);
        // 4. once only
        var used = await db.LicAppliedKeys.AsNoTracking().FirstOrDefaultAsync(a => a.KeyId == p.KeyId, ct);
        if (used != null)
            return (LicenseApplyResult.Fail("LIC_USED", $"This key was already applied on {used.AppliedAt:dd MMM yyyy} by {used.AppliedBy}. Each key can be used once."), tenant);
        // 5. revocation (Cloud: the issuing table is in the same database)
        var issued = await db.LaLicenseKeys.AsNoTracking().FirstOrDefaultAsync(k => k.KeyId == p.KeyId, ct);
        if (issued?.Status is LicenseKeyStatus.Revoked or LicenseKeyStatus.Rejected or LicenseKeyStatus.Superseded)
            return (LicenseApplyResult.Fail("LIC_REVOKED", "EZOFIS has cancelled this key. Contact your EZOFIS account manager."), tenant);
        // 6. activation window
        if (p.ActivateBy is { } by && Today > by)
            return (LicenseApplyResult.Fail("LIC_EXPIRED", $"This key's activation window ended on {by:dd MMM yyyy}. Ask EZOFIS to reissue it."), tenant);
        // 7. business rules
        var before = await GetStateAsync(db, tenant, clock.GetUtcNow().UtcDateTime, ct);
        var plans = await db.LaPlans.AsNoTracking().ToDictionaryAsync(x => x.PlanCode, ct);
        var features = await db.LaFeatures.AsNoTracking().ToDictionaryAsync(x => x.FeatureCode, ct);
        var errors = LicenseRules.Check(p, before, plans, features);
        if (errors.Count > 0) return (new LicenseApplyResult(false, errors, before, null, p), tenant);

        return (new LicenseApplyResult(true, [], before, ComputeAfter(before, p, Today), p), tenant);
    }

    /// <summary>The license after applying a key (pure; spec section 14).</summary>
    public static LicenseState ComputeAfter(LicenseState cur, LicensePayload p, DateOnly today)
    {
        var features = p.Features.ToList();
        var mode = p.Credits?.Mode ?? cur.CreditMode;
        return p.Type switch
        {
            LicenseKeyType.PlanActivation or LicenseKeyType.PlanUpgrade or LicenseKeyType.Renewal =>
                cur with
                {
                    Plan = p.Plan!, Status = LicenseSubscriptionStatus.Active, CreditMode = mode, MaxUsers = p.Users ?? cur.MaxUsers,
                    Features = features, TermStart = p.Type == LicenseKeyType.PlanUpgrade && cur.TermStart != null ? cur.TermStart : p.Term?.Start,
                    TermEnd = p.Term?.End, IsLegacy = false,
                },
            LicenseKeyType.AddonUsers => cur with { MaxUsers = cur.MaxUsers + (p.Users ?? 0) },
            LicenseKeyType.Feature => cur with
            {
                Features = cur.Features.Concat(features).GroupBy(f => f.Code)
                    .Select(g => new LicenseFeatureQty { Code = g.Key, Qty = g.Sum(x => x.Qty) }).ToList(),
            },
            LicenseKeyType.TrialExtension => cur with
            {
                Status = LicenseSubscriptionStatus.Trial, TermEnd = p.Term?.End, TrialExtensions = cur.TrialExtensions + 1,
            },
            _ => cur, // ADDON_CREDITS: credits only
        };
    }

    /// <summary>Monthly allowance a key gives in the current month (the credit charger spends per IST month).</summary>
    public static int MonthlyCredits(LicensePayload p) => p.Credits switch
    {
        null => 0,
        { Mode: LicenseCreditMode.FairUsage } => FairUsageMonthlyCredits,
        { Amount: null } => 0,
        { Cycle: "MONTHLY" } c => c.Amount!.Value,
        { Cycle: "YEARLY" } c => (int)Math.Ceiling(c.Amount!.Value / 12m),
        var c => c.Amount!.Value, // ONE_OFF top-up
    };

    /// <summary>Fair Usage has no balance; until enforcement skips the check (phase 4) it gets a very large one.</summary>
    public const int FairUsageMonthlyCredits = 1_000_000_000;

    /// <summary>
    /// Writes the grant into this IST month's "Standard" creditMaster row. Plan keys set the month's allowance
    /// (what was already used this month still counts); ADDON_CREDITS adds to the balance. Later months are
    /// allocated by the daily job (phase 4).
    /// </summary>
    private static async Task GrantCreditsAsync(CatalogDbContext db, Guid tenantId, LicensePayload p, LicenseState after, DateTime nowUtc, CancellationToken ct)
    {
        var amount = MonthlyCredits(p);
        if (amount <= 0) return;
        var ist = TimeZoneInfo.ConvertTimeFromUtc(nowUtc, IndiaTimeZone());
        var row = await db.CreditMasters
            .Where(c => c.TenantId == tenantId && c.AllocationMonth == ist.Month && c.AllocationYear == ist.Year && !c.IsDeleted && c.CreditType == "Standard")
            .OrderByDescending(c => c.Id).FirstOrDefaultAsync(ct);
        if (row == null)
        {
            row = new CreditMaster
            {
                TenantId = tenantId, AllocationMonth = ist.Month, AllocationYear = ist.Year, CreditType = "Standard",
                Status = "Active", CreatedAt = nowUtc, CreatedBy = "license", OverallConsumedCredit = 0, ValidFromDate = nowUtc,
            };
            db.CreditMasters.Add(row);
        }
        var used = row.OverallConsumedCredit ?? 0;
        if (p.Type == LicenseKeyType.AddonCredits)
        {
            row.InitialCredit += amount;
            row.BalanceCredit += amount;
            row.TopUpBalanceCredit = (row.TopUpBalanceCredit ?? 0) + amount;
        }
        else
        {
            row.InitialCredit = amount;
            row.BalanceCredit = Math.Max(0, amount - used);
            row.SubscriptionType = after.Plan;
        }
        row.ValidToDate = after.TermEnd?.ToDateTime(new TimeOnly(23, 59, 59), DateTimeKind.Utc) ?? row.ValidToDate;
        row.Remarks = $"License {p.KeyId} ({p.Type})";
        row.ModifiedAt = nowUtc;
        row.ModifiedBy = "license";
    }

    private static TimeZoneInfo IndiaTimeZone()
    {
        try { return TimeZoneInfo.FindSystemTimeZoneById("India Standard Time"); }
        catch (TimeZoneNotFoundException) { return TimeZoneInfo.FindSystemTimeZoneById("Asia/Kolkata"); }
    }
}
