using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.Sandbox;
using SaaSApp.Catalog;
using SaaSApp.Catalog.Persistence;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>Sandbox / Live: trial status, one-time extension, go-live request and switching between the pair.</summary>
[ApiController]
[Route("api/sandbox")]
// TenantUser accepts every sign-in type; a bare [Authorize] only tries the default (Entra) scheme and rejects EZOFIS logins.
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class SandboxController(SandboxService sandbox, ITenantProvider tenantProvider, ILogger<SandboxController> logger) : ControllerBase
{
    /// <summary>Environment, trial days left, lock and go-live state of the current tenant.</summary>
    [HttpGet("status")]
    [ProducesResponseType(typeof(SandboxStatus), StatusCodes.Status200OK)]
    public async Task<IActionResult> Status(CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var status = await sandbox.GetStatusAsync(tenantId, Email(), ct);
        return status is null ? NotFound() : Ok(status);
    }

    /// <summary>"Request 7 more days": once per sandbox, also after the trial ended.</summary>
    [HttpPost("extend")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Extend(CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var error = await sandbox.ExtendAsync(tenantId, ct);
        return error is null ? Ok(await sandbox.GetStatusAsync(tenantId, Email(), ct)) : BadRequest(new { error });
    }

    /// <summary>Self-serve "Move to App": creates the App (live) tenant in the background. Poll GET move-job for progress.</summary>
    [HttpPost("move-to-app")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(TenantJobView), StatusCodes.Status202Accepted)]
    public async Task<IActionResult> MoveToApp([FromBody] MoveToAppRequest request, CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var (job, error) = await sandbox.StartMoveToAppAsync(tenantId, Email() ?? "", request, ct);
        return job is null ? BadRequest(new { error }) : Accepted(TenantJobView.From(job));
    }

    /// <summary>For the ⋯ menus: id → new | changed | same (as App) for every sandbox workflow, folder or form.</summary>
    [HttpGet("item-states")]
    [ProducesResponseType(typeof(IReadOnlyDictionary<string, string>), StatusCodes.Status200OK)]
    public async Task<IActionResult> ItemStates(
        [FromQuery] string kind,
        [FromServices] IDbContextFactory<CatalogDbContext> catalogFactory,
        [FromServices] SandboxSetupCopier copier,
        CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        kind = kind?.Trim().ToLowerInvariant() ?? "";
        if (kind is not ("workflow" or "folder" or "form")) return BadRequest(new { error = "Kind must be workflow, folder or form." });
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var sbx = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tenantId, ct);
        if (sbx is null || sbx.Environment != SaaSApp.Catalog.Entities.TenantEnvironment.Sandbox || sbx.PairedTenantId is not { } appId)
            return Ok(new Dictionary<string, string>());
        var app = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == appId && t.IsActive, ct);
        if (app is null) return Ok(new Dictionary<string, string>());
        return Ok(await copier.ItemStatesAsync(sbx.ConnectionString, sbx.Id, app.ConnectionString, app.Id, Email() ?? "", kind, ct));
    }

    /// <summary>Push to App popup: the item and what it uses, each marked new or already in App.</summary>
    [HttpGet("push-preview")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(IReadOnlyList<PushPreviewItem>), StatusCodes.Status200OK)]
    public async Task<IActionResult> PushPreview(
        [FromQuery] string kind, [FromQuery] string id,
        [FromServices] IDbContextFactory<CatalogDbContext> catalogFactory,
        [FromServices] SandboxSetupCopier copier,
        CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        kind = kind?.Trim().ToLowerInvariant() ?? "";
        if (kind is not ("workflow" or "folder" or "form") || string.IsNullOrWhiteSpace(id))
            return BadRequest(new { error = "Choose a workflow, folder or form to push." });
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var sbx = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tenantId, ct);
        if (sbx is null || sbx.Environment != SaaSApp.Catalog.Entities.TenantEnvironment.Sandbox || sbx.PairedTenantId is not { } appId)
            return BadRequest(new { error = "Push to App works in a sandbox that has an App. Move to App first." });
        var app = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == appId && t.IsActive, ct);
        if (app is null) return NotFound(new { error = "The App is not available." });
        return Ok(await copier.PreviewAsync(sbx.ConnectionString, sbx.Id, app.ConnectionString, kind, id.Trim(), ct));
    }

    /// <summary>
    /// Push to App: copy one workflow, folder or form (and what it uses) from this sandbox to its App, updating the
    /// App's copy. Setup only; documents and requests in App are not touched.
    /// </summary>
    [HttpPost("push")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(SetupCopyResult), StatusCodes.Status200OK)]
    public async Task<IActionResult> Push(
        [FromBody] SandboxPushRequest request,
        [FromServices] IDbContextFactory<CatalogDbContext> catalogFactory,
        [FromServices] SandboxSetupCopier copier,
        CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var kind = request.Kind?.Trim().ToLowerInvariant() ?? "";
        if (kind is not ("workflow" or "folder" or "form") || string.IsNullOrWhiteSpace(request.Id))
            return BadRequest(new { error = "Choose a workflow, folder or form to push." });

        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var sbx = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tenantId, ct);
        if (sbx is null || sbx.Environment != SaaSApp.Catalog.Entities.TenantEnvironment.Sandbox || sbx.PairedTenantId is not { } appId)
            return BadRequest(new { error = "Push to App works in a sandbox that has an App. Move to App first." });
        var app = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == appId && t.IsActive, ct);
        if (app is null) return NotFound(new { error = "The App is not available." });

        try
        {
            var result = await copier.PushAsync(sbx.ConnectionString, sbx.Id, app.ConnectionString, app.Id, Email() ?? "", kind, request.Id.Trim(), ct);
            if (result.Workflows + result.Forms + result.Folders == 0)
                return NotFound(new { error = $"That {kind} was not found in the sandbox." });
            logger.LogInformation("Pushed {Kind} {Id} from sandbox {Sandbox} to App {App} by {Email}.", kind, request.Id, sbx.Id, app.Id, Email());
            return Ok(result);
        }
        catch (Exception ex) when (ex is Npgsql.PostgresException or InvalidOperationException)
        {
            logger.LogError(ex, "Push of {Kind} {Id} to App failed.", kind, request.Id);
            return StatusCode(StatusCodes.Status500InternalServerError, new { error = "Push to App failed. Nothing was changed in App." });
        }
    }

    /// <summary>Latest Move to App job of the current tenant (null when none).</summary>
    [HttpGet("move-job")]
    [ProducesResponseType(typeof(TenantJobView), StatusCodes.Status200OK)]
    public async Task<IActionResult> MoveJob(CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var job = await sandbox.GetLatestJobAsync(tenantId, ct);
        return Ok(job is null ? null : TenantJobView.From(job));
    }

    /// <summary>
    /// Switch to the paired tenant (Live ↔ Sandbox) without a second password. The caller's email must be a user
    /// of the target tenant. Returns a token for the target; the client then sends X-Tenant-Id = targetTenantId.
    /// </summary>
    [HttpPost("switch")]
    [ProducesResponseType(typeof(SandboxSwitchResponse), StatusCodes.Status200OK)]
    public async Task<IActionResult> Switch(
        [FromServices] IDbContextFactory<CatalogDbContext> catalogFactory,
        [FromServices] IServiceScopeFactory scopeFactory,
        CancellationToken ct)
    {
        var email = Email();
        if (tenantProvider.GetTenantId() is not { } tenantId || string.IsNullOrEmpty(email)) return Unauthorized();

        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var current = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tenantId, ct);
        if (current?.PairedTenantId is not { } targetId) return BadRequest(new { error = "This organization has no paired sandbox or live." });
        var target = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == targetId && t.IsActive, ct);
        if (target is null) return NotFound(new { error = "The paired organization is not available." });
        var member = await db.UserTenants.AsNoTracking().AnyAsync(u => u.TenantId == targetId && u.Email.ToLower() == email.ToLower(), ct);
        if (!member) return StatusCode(StatusCodes.Status403Forbidden, new { error = $"Your account is not a user in {target.Environment}." });

        // The tenant provider reads this item first; point it at the target so the users query filter matches.
        var tenantItemKey = HttpTenantProvider.ResolvedTenantIdFromEmailItemKey;
        var hadItem = HttpContext.Items.TryGetValue(tenantItemKey, out var previousItem);
        HttpContext.Items[tenantItemKey] = targetId;
        try
        {
            // Fresh scope so the auth service and its DbContexts use the TARGET tenant connection.
            await using var scope = scopeFactory.CreateAsyncScope();
            scope.ServiceProvider.GetRequiredService<ITenantConnectionProvider>()
                .SetConnectionString(TenantConnectionPool.Apply(target.ConnectionString));
            var auth = scope.ServiceProvider.GetRequiredService<IEzofisAuthService>();
            var token = await auth.IssueApiKeyAccessTokenAsync(targetId, email, ct);
            return Ok(new SandboxSwitchResponse(targetId, target.Name, target.Environment, token));
        }
        catch (UnauthorizedAccessException ex)
        {
            logger.LogWarning(ex, "Sandbox switch to {TargetId} refused for {Email}.", targetId, email);
            return StatusCode(StatusCodes.Status403Forbidden, new { error = ex.Message });
        }
        finally
        {
            if (hadItem) HttpContext.Items[tenantItemKey] = previousItem;
            else HttpContext.Items.Remove(tenantItemKey);
        }
    }

    private string? Email() =>
        (User.FindFirst("email")?.Value
         ?? User.FindFirst("preferred_username")?.Value
         ?? User.FindFirst("http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress")?.Value)?.Trim();
}

public sealed record SandboxPushRequest(string? Kind, string? Id);

public sealed record TenantJobView(Guid Id, string Kind, string Status, string? Step, int Progress, string? Error, DateTime CreatedAtUtc, DateTime? FinishedAtUtc)
{
    public static TenantJobView From(SaaSApp.Catalog.Entities.TenantJob j) =>
        new(j.Id, j.Kind, j.Status, j.Step, j.Progress, j.Error, j.CreatedAtUtc, j.FinishedAtUtc);
}

public sealed record SandboxSwitchResponse(Guid TenantId, string TenantName, string Environment, LoginSuccess Login);
