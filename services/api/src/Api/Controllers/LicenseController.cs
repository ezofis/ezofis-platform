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
    SandboxService sandbox,
    ILogger<LicenseController> logger) : ControllerBase
{
    private string Actor =>
        User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email)
        ?? User.FindFirstValue("sub") ?? User.FindFirstValue(ClaimTypes.NameIdentifier) ?? "admin";

    /// <summary>Plan, status, seats and term of this workspace. <c>canCreateSandbox</c> = active Business or Enterprise.</summary>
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

    public sealed record UpgradeRequest(string Plan, int Users);

    /// <summary>
    /// Self-serve upgrade from the trial: issues a PLAN_ACTIVATION key for this tenant (no sales approval) and
    /// applies it at once. The workspace becomes paid and the trial lock is cleared; data is kept.
    /// Payment is not collected yet (later step).
    /// </summary>
    [HttpPost("upgrade")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Upgrade([FromBody] UpgradeRequest req, CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var plan = (req.Plan ?? "").Trim().ToUpperInvariant();
        if (plan is not (LicensePlanCode.Starter or LicensePlanCode.Business or LicensePlanCode.Enterprise))
            return BadRequest(new { error = "Choose Starter, Business or Enterprise." });

        Tenant? tenant;
        await using (var db = await dbFactory.CreateDbContextAsync(ct))
            tenant = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tenantId, ct);
        if (tenant == null) return NotFound();
        if (tenant.Environment == TenantEnvironment.Sandbox)
            return BadRequest(new { error = "Upgrade from your App workspace, not the sandbox." });

        var deployment = await center.EnsureDeploymentAsync(tenant, Actor, ct);
        var issued = await center.CreateKeyAsync(
            new KeyRequest(deployment.DeploymentId, LicenseKeyType.PlanActivation, Plan: plan, Users: req.Users,
                CreditMode: LicenseCreditMode.Metered, OrderRef: "SELF-SERVE"),
            Actor, LicenseKeySource.SelfUpgrade, ct, skipApproval: true);
        if (issued.Errors.Count > 0)
            return UnprocessableEntity(new { error = issued.Errors[0].Message, errors = issued.Errors });

        LicenseApplyResult result;
        try
        {
            result = await apply.ApplyAsync(tenantId, issued.Key.SignedToken!, Actor, ct);
        }
        catch
        {
            await center.RevokeAsync(issued.Key.KeyId, "Self-serve upgrade failed while applying", "system", CancellationToken.None);
            throw;
        }
        if (!result.Ok)
        {
            logger.LogWarning("Self-serve key {KeyId} was issued but not applied to {TenantId}: {Error}", issued.Key.KeyId, tenantId, result.Errors[0].Message);
            await center.RevokeAsync(issued.Key.KeyId, $"Self-serve upgrade could not be applied: {result.Errors[0].Code}", "system", ct);
            return UnprocessableEntity(new { error = result.Errors[0].Message, errors = result.Errors });
        }
        ForgetLocks(tenantId, result);
        return Ok(new { keyId = issued.Key.KeyId, before = result.Before, after = result.After, license = await apply.GetCurrentAsync(tenantId, ct) });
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
