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

/// <summary>Trial status, one-time extension, Create sandbox, Push to App and switching between App and Sandbox.</summary>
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

    /// <summary>"Request 7 more days": once per trial App, also after the trial ended. From a sandbox it extends the App.</summary>
    [HttpPost("extend")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Extend(CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var error = await sandbox.ExtendAsync(tenantId, ct);
        return error is null ? Ok(await sandbox.GetStatusAsync(tenantId, Email(), ct)) : BadRequest(new { error });
    }

    /// <summary>"Create sandbox" (any App: open trial or paid plan): creates the sandbox in the background. Poll GET job.</summary>
    [HttpPost("create")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(TenantJobView), StatusCodes.Status202Accepted)]
    public async Task<IActionResult> Create(CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var (job, error) = await sandbox.StartCreateSandboxAsync(tenantId, Email() ?? "", ct);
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
            return BadRequest(new { error = "Push to App works in a sandbox of an App." });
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
            return BadRequest(new { error = "Push to App works in a sandbox of an App." });
        var app = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == appId && t.IsActive, ct);
        if (app is null) return NotFound(new { error = "The App is not available." });

        try
        {
            var result = await copier.PushAsync(sbx.ConnectionString, sbx.Id, app.ConnectionString, app.Id, Email() ?? "", kind, request.Id.Trim(), ct);
            if (result.Workflows + result.Forms + result.Folders == 0)
                return NotFound(new { error = $"That {kind} was not found in the sandbox." });
            await MarkAppSetUpAsync(app.ConnectionString, ct);
            logger.LogInformation("Pushed {Kind} {Id} from sandbox {Sandbox} to App {App} by {Email}.", kind, request.Id, sbx.Id, app.Id, Email());
            return Ok(result);
        }
        catch (Exception ex) when (ex is Npgsql.PostgresException or InvalidOperationException)
        {
            logger.LogError(ex, "Push of {Kind} {Id} to App failed.", kind, request.Id);
            return StatusCode(StatusCodes.Status500InternalServerError, new { error = "Push to App failed. Nothing was changed in App." });
        }
    }

    /// <summary>
    /// Push everything to App, step 1: what would move. Per kind, the sandbox items that are new (not in App) or
    /// changed (setup differs from App). Items that are the same as App are left out.
    /// </summary>
    [HttpGet("push-all-preview")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(PushAllPreview), StatusCodes.Status200OK)]
    public async Task<IActionResult> PushAllPreview(
        [FromServices] IDbContextFactory<CatalogDbContext> catalogFactory,
        [FromServices] SandboxSetupCopier copier,
        CancellationToken ct)
    {
        // Sign-up sandbox without an App yet: everything in it is new.
        if (await PreLiveSandboxAsync(catalogFactory, ct) is { } preLive)
        {
            var (w0, r0, f0) = await copier.AllIdsAsync(preLive.ConnectionString, ct);
            return Ok(new PushAllPreview(w0.Length, 0, r0.Length, 0, f0.Length, 0));
        }
        var (pair, error) = await SandboxPairAsync(catalogFactory, ct);
        if (pair is not var (sbx, app)) return error!;
        var changes = await ChangesAsync(copier, sbx, app, ct);
        return Ok(new PushAllPreview(
            Count(changes, "workflow", "new"), Count(changes, "workflow", "changed"),
            Count(changes, "folder", "new"), Count(changes, "folder", "changed"),
            Count(changes, "form", "new"), Count(changes, "form", "changed")));
    }

    /// <summary>
    /// Push everything to App: every new or changed workflow, folder and form (and what they use) goes to App in one
    /// run. Setup only; documents and requests in App are not touched.
    /// </summary>
    [HttpPost("push-all")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(SetupCopyResult), StatusCodes.Status200OK)]
    public async Task<IActionResult> PushAll(
        [FromServices] IDbContextFactory<CatalogDbContext> catalogFactory,
        [FromServices] SandboxSetupCopier copier,
        CancellationToken ct)
    {
        var (pair, error) = await SandboxPairAsync(catalogFactory, ct);
        if (pair is not var (sbx, app)) return error!;
        var changes = await ChangesAsync(copier, sbx, app, ct);
        string[] Ids(string kind) => changes.TryGetValue(kind, out var m) ? m.Where(x => x.Value != "same").Select(x => x.Key).ToArray() : [];
        var (w, r, f) = (Ids("workflow"), Ids("folder"), Ids("form"));
        if (w.Length + r.Length + f.Length == 0)
            return Ok(new SetupCopyResult(0, 0, 0, 0, 0, ["App already has everything from the sandbox."]));
        try
        {
            var result = await copier.PushManyAsync(sbx.ConnectionString, sbx.Id, app.ConnectionString, app.Id, Email() ?? "", w, r, f, ct);
            await MarkAppSetUpAsync(app.ConnectionString, ct);
            logger.LogInformation("Pushed everything from sandbox {Sandbox} to App {App} by {Email}: {Workflows} workflows, {Folders} folders, {Forms} forms.",
                sbx.Id, app.Id, Email(), w.Length, r.Length, f.Length);
            return Ok(result);
        }
        catch (Exception ex) when (ex is Npgsql.PostgresException or InvalidOperationException)
        {
            logger.LogError(ex, "Push everything to App failed for sandbox {Sandbox}.", sbx.Id);
            return StatusCode(StatusCodes.Status500InternalServerError, new { error = "Push to App failed. Nothing was changed in App." });
        }
    }

    /// <summary>
    /// Go live: the first "Push everything to App" of a sandbox made at sign-up. Creates the App (7-day trial) with the
    /// sandbox's users and all its setup, in the background. Poll GET job; then Switch to App works.
    /// </summary>
    [HttpPost("go-live")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(TenantJobView), StatusCodes.Status202Accepted)]
    public async Task<IActionResult> GoLive(CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var (job, error) = await sandbox.StartGoLiveAsync(tenantId, Email() ?? "", ct);
        return job is null ? BadRequest(new { error }) : Accepted(TenantJobView.From(job));
    }

    private async Task<SaaSApp.Catalog.Entities.Tenant?> PreLiveSandboxAsync(IDbContextFactory<CatalogDbContext> catalogFactory, CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return null;
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var t = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        return t is not null && SandboxService.IsPreLiveSandbox(t) ? t : null;
    }

    /// <summary>
    /// Setup pushed from the sandbox: the App's users skip the Accounts Payable setup wizard (users.Configuration = 1),
    /// as a sandbox made from a set-up App does. Without this the App would ask for the setup that was just pushed.
    /// </summary>
    private static async Task MarkAppSetUpAsync(string appConnectionString, CancellationToken ct)
    {
        await using var conn = new Npgsql.NpgsqlConnection(appConnectionString);
        await conn.OpenAsync(ct);
        await using var cmd = new Npgsql.NpgsqlCommand("UPDATE users.\"Users\" SET \"Configuration\" = 1 WHERE \"Configuration\" = 0", conn);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static int Count(IReadOnlyDictionary<string, IReadOnlyDictionary<string, string>> changes, string kind, string state) =>
        changes.TryGetValue(kind, out var m) ? m.Count(x => x.Value == state) : 0;

    private async Task<IReadOnlyDictionary<string, IReadOnlyDictionary<string, string>>> ChangesAsync(
        SandboxSetupCopier copier, SaaSApp.Catalog.Entities.Tenant sbx, SaaSApp.Catalog.Entities.Tenant app, CancellationToken ct)
    {
        var result = new Dictionary<string, IReadOnlyDictionary<string, string>>();
        foreach (var kind in new[] { "folder", "form", "workflow" })
            result[kind] = await copier.ItemStatesAsync(sbx.ConnectionString, sbx.Id, app.ConnectionString, app.Id, Email() ?? "", kind, ct);
        return result;
    }

    /// <summary>The current tenant as a sandbox and its App, or the error to return.</summary>
    private async Task<((SaaSApp.Catalog.Entities.Tenant Sandbox, SaaSApp.Catalog.Entities.Tenant App)? Pair, IActionResult? Error)> SandboxPairAsync(
        IDbContextFactory<CatalogDbContext> catalogFactory, CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return (null, BadRequest(new { error = "Tenant not resolved." }));
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var sbx = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tenantId, ct);
        if (sbx is null || sbx.Environment != SaaSApp.Catalog.Entities.TenantEnvironment.Sandbox || sbx.PairedTenantId is not { } appId)
            return (null, BadRequest(new { error = "Push to App works in a sandbox of an App." }));
        var app = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == appId && t.IsActive, ct);
        if (app is null) return (null, NotFound(new { error = "The App is not available." }));
        return ((sbx, app), null);
    }

    /// <summary>Latest Create sandbox job of the current tenant (null when none).</summary>
    [HttpGet("job")]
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
        [FromServices] SandboxSetupCopier copier,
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

        // App → its sandbox: a sandbox that existed before the App was set up gets the App's setup now (once), so it
        // opens on the dashboard rather than the setup wizard. Before the token, so the new session reads Configuration = 1.
        if (target.Environment == SaaSApp.Catalog.Entities.TenantEnvironment.Sandbox && target.PairedTenantId == current.Id)
        {
            try
            {
                await copier.SyncAppSetupIntoSandboxAsync(current.ConnectionString, current.Id, target.ConnectionString, target.Id,
                    current.Email ?? email, ct);
            }
            catch (Exception ex) when (ex is Npgsql.NpgsqlException or InvalidOperationException)
            {
                // Never block the switch: the sandbox still opens, with the setup wizard as before.
                logger.LogError(ex, "Copying App {App} setup into sandbox {Sandbox} failed.", current.Id, target.Id);
            }
        }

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

/// <summary>Push everything to App: how many sandbox items are new / changed compared with App, per kind.</summary>
public sealed record PushAllPreview(
    int NewWorkflows, int ChangedWorkflows, int NewFolders, int ChangedFolders, int NewForms, int ChangedForms);

public sealed record TenantJobView(Guid Id, string Kind, string Status, string? Step, int Progress, string? Error, DateTime CreatedAtUtc, DateTime? FinishedAtUtc)
{
    public static TenantJobView From(SaaSApp.Catalog.Entities.TenantJob j) =>
        new(j.Id, j.Kind, j.Status, j.Step, j.Progress, j.Error, j.CreatedAtUtc, j.FinishedAtUtc);
}

public sealed record SandboxSwitchResponse(Guid TenantId, string TenantName, string Environment, LoginSuccess Login);
