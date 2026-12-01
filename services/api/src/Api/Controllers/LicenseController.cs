using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Api.Services.Licensing;
using SaaSApp.Api.Services.Sandbox;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Customer side of the License Module: current plan, self-serve upgrade from the trial, and applying a key
/// (activation code or .lic) with a before/after preview. A sandbox reads its paired App's license.
/// </summary>
[ApiController]
[Route("api/license")]
[Authorize]
public sealed class LicenseController(
    ITenantProvider tenantProvider,
    IDbContextFactory<CatalogDbContext> dbFactory,
    LicenseApplyService apply,
    LicenseCenterService center,
    LicenseCodeService codes,
    LicenseKeyMailer mailer,
    SandboxService sandbox,
    StarterPlanCatalog starterPlan,
    ILogger<LicenseController> logger) : ControllerBase
{
    private string Actor =>
        User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email)
        ?? User.FindFirstValue("sub") ?? User.FindFirstValue(ClaimTypes.NameIdentifier) ?? "admin";

    /// <summary>Plan, status, seats and term of this workspace. <c>canCreateSandbox</c> = any active paid plan (Starter, Business or Enterprise).</summary>
    [HttpGet("current")]
    [ProducesResponseType(typeof(CurrentLicense), StatusCodes.Status200OK)]
    public async Task<IActionResult> Current(CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var current = await apply.GetCurrentAsync(tenantId, ct);
        return current is null ? NotFound() : Ok(current);
    }

    /// <summary>Paid plans for the Upgrade dialog (from the plan catalogue).</summary>
    [HttpGet("plans")]
    public async Task<IActionResult> Plans(CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var plans = await db.LaPlans.AsNoTracking().Where(p => p.IsActive && p.PlanCode != LicensePlanCode.Trial)
            .OrderBy(p => p.Rank).ToListAsync(ct);
        return Ok(plans.Select(p => new
        {
            p.PlanCode, p.Name, p.MinUsers, p.MaxUsers, p.MinCredits, p.CreditsPerUser, p.CreditCycle,
            features = JsonDocument.Parse(p.FeaturesJson).RootElement,
        }));
    }

    /// <summary>The plan and users, plus who EZOFIS sales should contact (organisation name, phone, email).</summary>
    public sealed record UpgradeRequest(string Plan, int Users, string? OrgName = null, string? Phone = null, string? Email = null);

    /// <summary>Starter is a flat number of named users (from the plan in Stripe, else this default), whatever the request says.</summary>
    public const int StarterUsers = LicensePlanLimits.StarterUsers;

    /// <summary>
    /// "Request upgrade" from the trial (License Module spec: EZOFIS issues every key; the customer cannot create one).
    /// Records the chosen plan and users as a PLAN_ACTIVATION key waiting in License Center → Approvals. EZOFIS staff
    /// approve and sign it, then send the activation code; the admin applies it in License &amp; Subscription.
    /// A newer request replaces an older one still waiting. Payment happens outside the app. The contact details go
    /// with the request to EZOFIS sales (email and the Approvals card).
    /// </summary>
    [HttpPost("upgrade")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Upgrade([FromBody] UpgradeRequest req, CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var plan = (req.Plan ?? "").Trim().ToUpperInvariant();
        if (plan is not (LicensePlanCode.Starter or LicensePlanCode.Business or LicensePlanCode.Enterprise))
            return BadRequest(new { error = "Choose Starter, Business or Enterprise." });
        var (contact, contactError) = UpgradeContact.Create(req.OrgName, req.Phone, req.Email);
        if (contact == null) return BadRequest(new { error = contactError });
        var users = plan == LicensePlanCode.Starter
            ? (await starterPlan.TryGetAsync(ct))?.Users ?? StarterUsers
            : req.Users;

        Tenant? tenant;
        await using (var db = await dbFactory.CreateDbContextAsync(ct))
            tenant = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tenantId, ct);
        if (tenant == null) return NotFound();
        if (tenant.Environment == TenantEnvironment.Sandbox)
            return BadRequest(new { error = "Request the upgrade from your App workspace, not the sandbox." });

        var deployment = await center.EnsureDeploymentAsync(tenant, Actor, ct);
        await center.CancelPendingRequestsAsync(deployment.DeploymentId, Actor, ct);
        var created = await center.CreateKeyAsync(
            new KeyRequest(deployment.DeploymentId, LicenseKeyType.PlanActivation, Plan: plan, Users: users,
                CreditMode: LicenseCreditMode.Metered, OrderRef: "CUSTOMER-REQUEST"),
            Actor, LicenseKeySource.SelfUpgrade, ct, requireApprovalReason: CustomerRequestReason,
            requestContactJson: contact.ToJson());
        if (created.Errors.Count > 0)
            return UnprocessableEntity(new { error = created.Errors[0].Message, errors = created.Errors });
        logger.LogInformation("Upgrade request {KeyId} for {TenantId}: {Plan}, {Users} users.", created.Key.KeyId, tenantId, plan, users);
        await mailer.SendRequestEmailsAsync(created.Key.KeyId, Actor, ct);
        return Ok(RequestView(created.Key));
    }

    /// <summary>
    /// Prefill for the request form: the contact from this workspace's last request, else the workspace name and the
    /// signed-in admin's email (phone empty).
    /// </summary>
    [HttpGet("request-contact")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> RequestContact(CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var last = await (from k in db.LaLicenseKeys.AsNoTracking()
                          join d in db.LaDeployments.AsNoTracking() on k.DeploymentId equals d.DeploymentId
                          where d.TenantId == tenantId && k.Source == LicenseKeySource.SelfUpgrade && k.RequestContactJson != null
                          orderby k.CreatedAt descending
                          select k.RequestContactJson).FirstOrDefaultAsync(ct);
        if (UpgradeContact.FromJson(last) is { } saved) return Ok(saved);
        var name = await db.Tenants.AsNoTracking().Where(t => t.Id == tenantId).Select(t => t.Name).FirstOrDefaultAsync(ct);
        var email = User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email) ?? "";
        return Ok(new UpgradeContact(name ?? "", "", email));
    }

    /// <summary>Approval reason shown to staff on a customer's own request.</summary>
    public const string CustomerRequestReason = "CUSTOMER_REQUEST";

    /// <summary>The latest upgrade request of this workspace that is not applied yet (null when there is none).</summary>
    [HttpGet("request")]
    public async Task<IActionResult> LatestRequest(CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var key = await (from k in db.LaLicenseKeys.AsNoTracking()
                         join d in db.LaDeployments.AsNoTracking() on k.DeploymentId equals d.DeploymentId
                         where d.TenantId == tenantId && k.Source == LicenseKeySource.SelfUpgrade
                         orderby k.CreatedAt descending
                         select k).FirstOrDefaultAsync(ct);
        if (key == null || key.Status is not (LicenseKeyStatus.PendingApproval or LicenseKeyStatus.Issued or LicenseKeyStatus.Rejected))
            return Ok(null);
        return Ok(RequestView(key));
    }

    private static object RequestView(LaLicenseKey k)
    {
        var p = JsonSerializer.Deserialize<LicensePayload>(k.PayloadJson, LicenseFormat.Json)!;
        var status = k.Status switch
        {
            LicenseKeyStatus.PendingApproval => "pending",
            LicenseKeyStatus.Issued => "approved",
            _ => "rejected",
        };
        return new { keyId = k.KeyId, plan = p.Plan, users = p.Users, status, requestedAt = k.CreatedAt, approvedAt = k.IssuedAt };
    }

    /// <summary>Activation code (EZV6-…) or the content of a .lic file.</summary>
    public sealed record ApplyRequest(string? Code, string? License);

    /// <summary>Checks a key against this workspace and returns the before/after summary. Nothing changes.</summary>
    [HttpPost("preview")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Preview([FromBody] ApplyRequest req, CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var token = await ResolveTokenAsync(req, ct);
        if (token == null) return UnprocessableEntity(InvalidKey());
        var r = await apply.PreviewAsync(tenantId, token, ct);
        return r.Ok ? Ok(new { r.Payload, r.Before, r.After }) : UnprocessableEntity(new { error = r.Errors[0].Message, errors = r.Errors });
    }

    /// <summary>Applies the key (one transaction). Same checks as preview.</summary>
    [HttpPost("apply")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Apply([FromBody] ApplyRequest req, CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var token = await ResolveTokenAsync(req, ct);
        if (token == null) return UnprocessableEntity(InvalidKey());
        var r = await apply.ApplyAsync(tenantId, token, Actor, ct);
        if (r.Ok) ForgetLocks(tenantId, r);
        return r.Ok
            ? Ok(new { keyId = r.Payload!.KeyId, r.Before, r.After, license = await apply.GetCurrentAsync(tenantId, ct) })
            : UnprocessableEntity(new { error = r.Errors[0].Message, errors = r.Errors });
    }

    /// <summary>The trial lock is cached for 60 s; drop it so writes work right after the upgrade.</summary>
    private void ForgetLocks(Guid tenantId, LicenseApplyResult r)
    {
        sandbox.ForgetLock(tenantId);
        if (r.Payload?.Binding.TenantId is { } licensed && licensed != tenantId) sandbox.ForgetLock(licensed);
    }

    private static object InvalidKey() => new
    {
        error = "This key isn't valid. Check you copied all of it, or upload the .lic file instead.",
        errors = new[] { new LicenseRuleError("LIC_INVALID", "This key isn't valid. Check you copied all of it, or upload the .lic file instead.") },
    };

    /// <summary>Code → signed token via its hash (Cloud: same database as the issuing side); .lic → token.</summary>
    private async Task<string?> ResolveTokenAsync(ApplyRequest req, CancellationToken ct)
    {
        if (!string.IsNullOrWhiteSpace(req.License)) return LicenseFile.Read(req.License);
        var code = LicenseCodeService.Normalize(req.Code);
        if (code == null) return null;
        var hash = codes.Hash(code);
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        return await db.LaLicenseKeys.AsNoTracking().Where(k => k.CodeHash == hash).Select(k => k.SignedToken).FirstOrDefaultAsync(ct);
    }
}
