using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Api.Services.Licensing;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers.Admin;

/// <summary>License Center (EZOFIS staff): customers → entities → deployments → keys, and approvals.</summary>
[ApiController]
[Route("api/admin/license")]
[Authorize(Policy = AuthorizationPolicies.PlatformStaff)]
[LicenseCenterErrors]
public sealed class LicenseCenterController(
    LicenseCenterService center,
    LicenseKeyMailer mailer,
    IDbContextFactory<CatalogDbContext> dbFactory) : ControllerBase
{
    private string Actor =>
        User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email)
        ?? User.FindFirstValue("sub") ?? User.FindFirstValue(ClaimTypes.NameIdentifier) ?? "staff";

    // ───────── catalogue ─────────
    [HttpGet("catalogue")]
    public async Task<IActionResult> Catalogue(CancellationToken ct)
    {
        var (plans, features) = await center.GetCatalogueAsync(ct);
        return Ok(new
        {
            plans = plans.Select(p => new
            {
                p.PlanCode, p.Name, p.Rank, p.MinUsers, p.MaxUsers, p.MinCredits, p.CreditsPerUser, p.CreditCycle,
                p.DefaultTermDays, p.DefaultGraceDays, p.MaxExtensions, p.BaselineActionsLow, p.BaselineActionsHigh,
                features = JsonDocument.Parse(p.FeaturesJson).RootElement,
            }),
            features,
            keyTypes = LicenseRules.SupportedTypes,
        });
    }

    // ───────── customers ─────────
    [HttpGet("customers")]
    public async Task<IActionResult> Customers([FromQuery] string? search, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var q = db.LaCustomers.AsNoTracking();
        if (!string.IsNullOrWhiteSpace(search))
        {
            var s = $"%{search.Trim()}%";
            q = q.Where(c => EF.Functions.ILike(c.Name, s) || EF.Functions.ILike(c.CustomerId, s) || (c.CrmRef != null && EF.Functions.ILike(c.CrmRef, s)));
        }
        var rows = await q.OrderBy(c => c.Name).Take(200)
            .Select(c => new
            {
                c.CustomerId, c.Name, c.Region, c.CrmRef, c.ContactEmail, c.CreatedAt,
                entities = db.LaEntities.Count(e => e.CustomerId == c.CustomerId),
                deployments = db.LaDeployments.Count(d => db.LaEntities.Any(e => e.EntityId == d.EntityId && e.CustomerId == c.CustomerId)),
            }).ToListAsync(ct);
        return Ok(rows);
    }

    [HttpPost("customers")]
    public async Task<IActionResult> CreateCustomer([FromBody] CreateCustomerRequest req, CancellationToken ct) =>
        Ok(await center.CreateCustomerAsync(req, Actor, ct));

    /// <summary>Customer with entities, deployments (tenant name + current license) and key history.</summary>
    [HttpGet("customers/{customerId}")]
    public async Task<IActionResult> Customer(string customerId, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var c = await db.LaCustomers.AsNoTracking().FirstOrDefaultAsync(x => x.CustomerId == customerId, ct);
        if (c == null) return NotFound();
        var entities = await db.LaEntities.AsNoTracking().Where(e => e.CustomerId == customerId).OrderBy(e => e.EntityId).ToListAsync(ct);
        var entityIds = entities.Select(e => e.EntityId).ToList();
        var deps = await db.LaDeployments.AsNoTracking().Where(d => entityIds.Contains(d.EntityId)).OrderBy(d => d.DeploymentId).ToListAsync(ct);
        var tenantIds = deps.Where(d => d.TenantId != null).Select(d => d.TenantId!.Value).ToList();
        var tenants = await db.Tenants.AsNoTracking().Where(t => tenantIds.Contains(t.Id))
            .Select(t => new { t.Id, t.Name, t.PairedTenantId }).ToDictionaryAsync(t => t.Id, ct);
        var subs = await db.LicSubscriptions.AsNoTracking().Where(s => tenantIds.Contains(s.TenantId)).ToDictionaryAsync(s => s.TenantId, ct);
        var depIds = deps.Select(d => d.DeploymentId).ToList();
        var keys = await db.LaLicenseKeys.AsNoTracking().Where(k => depIds.Contains(k.DeploymentId))
            .OrderByDescending(k => k.CreatedAt).ToListAsync(ct);

        return Ok(new
        {
            customer = c,
            entities = entities.Select(e => new
            {
                e.EntityId, e.LegalName, e.Country, e.CreatedAt,
                deployments = deps.Where(d => d.EntityId == e.EntityId).Select(d => new
                {
                    d.DeploymentId, d.Mode, d.TenantId, d.InstallationId, d.CreatedAt,
                    tenantName = d.TenantId is { } t && tenants.TryGetValue(t, out var tn) ? tn.Name : null,
                    sandboxTenantId = d.TenantId is { } t2 && tenants.TryGetValue(t2, out var tn2) ? tn2.PairedTenantId : null,
                    license = d.TenantId is { } t3 && subs.TryGetValue(t3, out var s) ? LicenseState.From(s) : null,
                }),
            }),
            keys = keys.Select(KeyRow),
        });
    }

    [HttpPost("customers/{customerId}/entities")]
    public async Task<IActionResult> CreateEntity(string customerId, [FromBody] CreateEntityRequest req, CancellationToken ct) =>
        Ok(await center.CreateEntityAsync(customerId, req, ct));

    [HttpPost("entities/{entityId}/deployments")]
    public async Task<IActionResult> CreateDeployment(string entityId, [FromBody] CreateDeploymentRequest req, CancellationToken ct) =>
        Ok(await center.CreateDeploymentAsync(entityId, req, Actor, ct));

    /// <summary>App tenants for the deployment picker (search by name or id); shows if already registered.</summary>
    [HttpGet("tenants")]
    public async Task<IActionResult> Tenants([FromQuery] string? search, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var q = db.Tenants.AsNoTracking().Where(t => t.Environment != TenantEnvironment.Sandbox);
        if (!string.IsNullOrWhiteSpace(search))
        {
            var s = search.Trim();
            q = Guid.TryParse(s, out var id) ? q.Where(t => t.Id == id || t.PairedTenantId == id)
                : q.Where(t => EF.Functions.ILike(t.Name, $"%{s}%") || (t.Email != null && EF.Functions.ILike(t.Email, $"%{s}%")));
        }
        var rows = await q.OrderBy(t => t.Name).Take(50).Select(t => new
        {
            t.Id, t.Name, t.Email, t.SubscriptionStatus, t.CreatedAtUtc,
            deploymentId = db.LaDeployments.Where(d => d.TenantId == t.Id).Select(d => d.DeploymentId).FirstOrDefault(),
        }).ToListAsync(ct);
        return Ok(rows);
    }

    // ───────── keys ─────────
    [HttpPost("keys/preview")]
    public async Task<IActionResult> Preview([FromBody] KeyRequest req, CancellationToken ct) =>
        Ok(await center.PreviewAsync(req, Actor, ct));

    /// <summary>Creates the key. Response has the activation code only when it was signed now (shown once).</summary>
    [HttpPost("keys")]
    public async Task<IActionResult> CreateKey([FromBody] KeyRequest req, CancellationToken ct)
    {
        var r = await center.CreateKeyAsync(req, Actor, LicenseKeySource.LicenseCenter, ct);
        if (r.Errors.Count > 0) return UnprocessableEntity(new { errors = r.Errors });
        var email = r.ActivationCode == null ? null : await mailer.SendAsync(r.Key.KeyId, r.ActivationCode, Actor, ct);
        return Ok(new { key = KeyRow(r.Key), activationCode = r.ActivationCode, approvalReasons = r.ApprovalReasons, email });
    }

    [HttpGet("keys")]
    public async Task<IActionResult> Keys([FromQuery] string? status, [FromQuery] string? deploymentId, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var q = db.LaLicenseKeys.AsNoTracking();
        if (!string.IsNullOrWhiteSpace(status)) q = q.Where(k => k.Status == status.ToUpper());
        if (!string.IsNullOrWhiteSpace(deploymentId)) q = q.Where(k => k.DeploymentId == deploymentId);
        var keys = await q.OrderByDescending(k => k.CreatedAt).Take(200).ToListAsync(ct);
        return Ok(keys.Select(KeyRow));
    }

    [HttpGet("keys/{keyId}")]
    public async Task<IActionResult> Key(string keyId, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var k = await db.LaLicenseKeys.AsNoTracking().FirstOrDefaultAsync(x => x.KeyId == keyId, ct);
        if (k == null) return NotFound();
        var approvals = await db.LaApprovals.AsNoTracking().Where(a => a.KeyId == keyId).OrderBy(a => a.RequestedAt).ToListAsync(ct);
        var audit = await db.LaAuditLog.AsNoTracking().Where(a => a.KeyId == keyId).OrderBy(a => a.At).ToListAsync(ct);
        return Ok(new { key = KeyRow(k), approvals, audit });
    }

    /// <summary>The signed key as a .lic file (On-prem / fallback).</summary>
    [HttpGet("keys/{keyId}/lic")]
    public async Task<IActionResult> LicFile(string keyId, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var k = await db.LaLicenseKeys.AsNoTracking().FirstOrDefaultAsync(x => x.KeyId == keyId, ct);
        if (k?.SignedToken == null) return NotFound();
        var dep = await db.LaDeployments.AsNoTracking().FirstAsync(d => d.DeploymentId == k.DeploymentId, ct);
        var name = LicenseFile.FileName(dep.TenantId?.ToString() ?? dep.InstallationId ?? dep.DeploymentId, k.KeyId);
        return File(Encoding.UTF8.GetBytes(LicenseFile.Write(k.SignedToken)), "application/octet-stream", name);
    }

    /// <summary>A new code for an issued key (the old one stops working); it is emailed to the customer like a new key.</summary>
    [HttpPost("keys/{keyId}/regenerate-code")]
    public async Task<IActionResult> RegenerateCode(string keyId, CancellationToken ct)
    {
        var code = await center.RegenerateCodeAsync(keyId, Actor, ct);
        return Ok(new { activationCode = code, email = await mailer.SendAsync(keyId, code, Actor, ct) });
    }

    public sealed record RevokeRequest(string Reason);

    [HttpPost("keys/{keyId}/revoke")]
    public async Task<IActionResult> Revoke(string keyId, [FromBody] RevokeRequest req, CancellationToken ct) =>
        Ok(KeyRow(await center.RevokeAsync(keyId, req.Reason, Actor, ct)));

    /// <summary>Counts for the staff console badges: keys waiting for approval, and how many are customer requests.</summary>
    [HttpGet("pending")]
    public async Task<IActionResult> Pending(CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var pending = db.LaApprovals.AsNoTracking().Where(a => a.Status == LicenseApprovalStatus.Pending);
        var approvals = await pending.CountAsync(ct);
        var requests = await (from a in pending
                              join k in db.LaLicenseKeys.AsNoTracking() on a.KeyId equals k.KeyId
                              where k.Source == LicenseKeySource.SelfUpgrade
                              select a).CountAsync(ct);
        return Ok(new { approvals, customerRequests = requests });
    }

    // ───────── approvals ─────────
    [HttpGet("approvals")]
    public async Task<IActionResult> Approvals([FromQuery] string? status, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var st = string.IsNullOrWhiteSpace(status) ? LicenseApprovalStatus.Pending : status.ToUpper();
        var rows = await (from a in db.LaApprovals.AsNoTracking()
                          join k in db.LaLicenseKeys.AsNoTracking() on a.KeyId equals k.KeyId
                          join d in db.LaDeployments.AsNoTracking() on k.DeploymentId equals d.DeploymentId
                          join e in db.LaEntities.AsNoTracking() on d.EntityId equals e.EntityId
                          join c in db.LaCustomers.AsNoTracking() on e.CustomerId equals c.CustomerId
                          where a.Status == st
                          orderby a.RequestedAt
                          select new { approval = a, key = k, customerName = c.Name, c.CustomerId, entityName = e.LegalName })
            .Take(200).ToListAsync(ct);
        return Ok(rows.Select(r => new { r.approval, key = KeyRow(r.key), r.customerName, r.CustomerId, r.entityName }));
    }

    public sealed record DecideRequest(bool Approve, string? Comment);

    [HttpPost("approvals/{approvalId:guid}/decide")]
    public async Task<IActionResult> Decide(Guid approvalId, [FromBody] DecideRequest req, CancellationToken ct)
    {
        var (key, code) = await center.DecideAsync(approvalId, req.Approve, req.Comment, Actor, ct);
        var email = code == null ? null : await mailer.SendAsync(key.KeyId, code, Actor, ct);
        return Ok(new { key = KeyRow(key), activationCode = code, email });
    }

    private static object KeyRow(LaLicenseKey k) => new
    {
        k.KeyId, k.DeploymentId, k.Type, k.PlanCode, k.Status, k.OrderRef, k.Source, k.Kid,
        k.ActivationWindowEnd, k.CreatedBy, k.CreatedAt, k.IssuedAt, k.ActivatedAt, k.ActivatedBy,
        k.RevokedAt, k.RevokedBy, k.RevokeReason,
        hasCode = k.CodeHash != null,
        hasToken = k.SignedToken != null,
        payload = JsonDocument.Parse(k.PayloadJson).RootElement,
        requestContact = k.RequestContactJson is { } rc ? JsonDocument.Parse(rc).RootElement : (JsonElement?)null,
    };
}

/// <summary>Maps <see cref="LicenseCenterException"/> to its status with {"message"}.</summary>
public sealed class LicenseCenterErrorsAttribute : ExceptionFilterAttribute
{
    public override void OnException(ExceptionContext context)
    {
        if (context.Exception is not LicenseCenterException ex) return;
        context.Result = new ObjectResult(new { message = ex.Message }) { StatusCode = ex.Status };
        context.ExceptionHandled = true;
    }
}
