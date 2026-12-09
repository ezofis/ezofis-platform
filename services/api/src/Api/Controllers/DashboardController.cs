using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Middleware;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Proxies EZOFIS v6 dashboard schema/data/prompts to the Python API and persists
/// schema + HTML in catalog DB per tenant + repository/workflow.
/// Every route works on the signed-in token's organization (<c>tid</c>) only; a <c>tenant_id</c> or
/// <c>X-Tenant-Id</c> naming another one is refused. The only exception is <c>POST data</c> with a dashboard share link.
/// </summary>
[ApiController]
[Route("api/dashboard")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class DashboardController : ControllerBase
{
    private readonly IDashboardPythonClient _client;
    private readonly IDashboardSchemaService _schemaService;
    private readonly ITenantProvider _tenantProvider;
    private readonly IRepositoryItemShareService _itemShares;
    private readonly ITenantConnectionStringResolver _connectionResolver;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IActivityCreditCharger _credits;

    public DashboardController(
        IDashboardPythonClient client,
        IDashboardSchemaService schemaService,
        ITenantProvider tenantProvider,
        IRepositoryItemShareService itemShares,
        ITenantConnectionStringResolver connectionResolver,
        ITenantConnectionProvider connectionProvider,
        IActivityCreditCharger credits)
    {
        _credits = credits;
        _client = client;
        _schemaService = schemaService;
        _tenantProvider = tenantProvider;
        _itemShares = itemShares;
        _connectionResolver = connectionResolver;
        _connectionProvider = connectionProvider;
    }

    /// <summary>
    /// Suggest KPIs and charts for a repository or workflow. Response is JSON
    /// (<c>dashboard_result</c> with <c>data: null</c>). No numeric values.
    /// </summary>
    /// <remarks>
    /// Proxies agents <c>POST {Agents:ChatUrl}</c> with <c>intent=dashboard</c>, <c>payload.phase=schema</c>.
    /// Required: <c>session_id</c>, <c>tenant_id</c> (filled from the current tenant when omitted),
    /// and one of <c>repository_id</c> or <c>workflow_id</c>. Prefer <c>message</c> from the prompts phase.
    /// </remarks>
    [SaaSApp.Api.Filters.RequiresCredits]
    [HttpPost("schema")]
    [Produces("application/json")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status502BadGateway)]
    [ProducesResponseType(StatusCodes.Status504GatewayTimeout)]
    public async Task<IActionResult> Schema(
        [FromBody] DashboardSchemaRequest? request,
        CancellationToken cancellationToken = default)
    {
        request ??= new DashboardSchemaRequest();
        if (RefuseOtherTenant(request.TenantId, out var tenantId) is { } refusal)
            return refusal;
        request.TenantId = tenantId;

        if (!TryValidate(request, requireDashboardJson: false, dashboardJson: default, out var error))
            return BadRequest(new { error });

        try
        {
            var result = await _client.GetSchemaAsync(request, cancellationToken);
            await ChargeAsync(result, request.TenantId, ActivityCreditTypes.DashboardSchemaSubActivity, request.RepositoryId, request.WorkflowId, cancellationToken);
            return ToActionResult(result, fallbackContentType: "application/json");
        }
        catch (InvalidOperationException ex)
        {
            return StatusCode(StatusCodes.Status502BadGateway, new { error = ex.Message });
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return StatusCode(StatusCodes.Status504GatewayTimeout, new { error = "Dashboard schema service timed out." });
        }
    }

    /// <summary>
    /// Suggest a natural-language dashboard prompt from repository/workflow metadata.
    /// Proxies agents <c>POST {Agents:ChatUrl}</c> with <c>intent=dashboard</c>, <c>payload.phase=prompts</c>.
    /// Use the returned <c>dashboard_result.prompt</c> as <c>message</c> on <c>POST /api/dashboard/schema</c>.
    /// </summary>
    [SaaSApp.Api.Filters.RequiresCredits]
    [HttpPost("prompts")]
    [Produces("application/json")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status502BadGateway)]
    [ProducesResponseType(StatusCodes.Status504GatewayTimeout)]
    public async Task<IActionResult> Prompts(
        [FromBody] DashboardPromptRequest? request,
        CancellationToken cancellationToken = default)
    {
        request ??= new DashboardPromptRequest();
        if (RefuseOtherTenant(request.TenantId, out var tenantId) is { } refusal)
            return refusal;
        request.TenantId = tenantId;

        if (request.RepositoryId is null && request.WorkflowId is null)
            return BadRequest(new { error = "repository_id or workflow_id is required." });

        try
        {
            var result = await _client.GetPromptAsync(request, cancellationToken);
            await ChargeAsync(result, request.TenantId, ActivityCreditTypes.DashboardPromptsSubActivity, request.RepositoryId, request.WorkflowId, cancellationToken);
            return ToActionResult(result, fallbackContentType: "application/json");
        }
        catch (InvalidOperationException ex)
        {
            return StatusCode(StatusCodes.Status502BadGateway, new { error = ex.Message });
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return StatusCode(StatusCodes.Status504GatewayTimeout, new { error = "Dashboard prompt service timed out." });
        }
    }

    [HttpPost("schema/save")]
    [HttpPut("schema/save")]
    [Produces("application/json")]
    [ProducesResponseType(typeof(DashboardSchemaSnapshotDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> SaveSchema(
        [FromBody] SaveDashboardSchemaApiRequest? request,
        CancellationToken cancellationToken = default)
    {
        request ??= new SaveDashboardSchemaApiRequest();
        if (RefuseOtherTenant(request.TenantId, out var tenantId) is { } refusal)
            return refusal;
        request.TenantId = tenantId;

        if (request.RepositoryId is null && request.WorkflowId is null)
            return BadRequest(new { error = "repository_id or workflow_id is required." });

        try
        {
            var schemaJson = DashboardSchemaJsonResolver.ResolveSchemaJson(
                request.DashboardJson,
                request.DashboardResult);

            using var doc = JsonDocument.Parse(schemaJson);
            var (repoFromJson, workflowFromJson) = DashboardSchemaJsonResolver.ExtractScopeIds(doc.RootElement);

            // Optional If-Match with the ETag of GET schema/saved: 409 stale_etag when it changed since.
            var ifMatch = ContentEtag.IfMatch(this);
            var repositoryId = request.RepositoryId ?? repoFromJson;
            var workflowId = request.WorkflowId ?? workflowFromJson;
            using var gate = ifMatch is null ? null : await ContentEtag.LockAsync($"dashboard-schema:{request.TenantId}:{repositoryId}:{workflowId}", cancellationToken);
            if (ifMatch is not null
                && await _schemaService.GetAsync(request.TenantId.Value, repositoryId, workflowId, cancellationToken) is { } current
                && ContentEtag.Stale(ifMatch, ContentEtag.Of(current.SchemaJson)) is { } stale)
                return stale;

            var saved = await _schemaService.SaveAsync(
                new SaveDashboardSchemaRequest(
                    request.TenantId.Value,
                    request.RepositoryId ?? repoFromJson,
                    request.WorkflowId ?? workflowFromJson,
                    schemaJson),
                cancellationToken);

            ContentEtag.Set(this, ContentEtag.Of(saved.SchemaJson));
            return Ok(saved);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [HttpGet("schema/saved")]
    [Produces("application/json")]
    [ProducesResponseType(typeof(DashboardSchemaSnapshotDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetSavedSchema(
        [FromQuery] Guid? tenantId,
        [FromQuery] Guid? repositoryId,
        [FromQuery] Guid? workflowId,
        CancellationToken cancellationToken = default)
    {
        if (RefuseOtherTenant(tenantId, out var callerTenantId) is { } refusal)
            return refusal;

        if (repositoryId is null && workflowId is null)
            return BadRequest(new { error = "repository_id or workflow_id is required." });

        var snapshot = await _schemaService.GetAsync(callerTenantId, repositoryId, workflowId, cancellationToken);
        if (snapshot == null)
            return NotFound(new { error = "No saved dashboard schema found for this tenant and scope." });

        ContentEtag.Set(this, ContentEtag.Of(snapshot.SchemaJson));

        return Ok(snapshot);
    }

    /// <summary>
    /// Fetch dashboard HTML via agents <c>intent=dashboard</c>, <c>payload.phase=data</c>
    /// (saved schema or pass <c>dashboard_json</c>). session_id is optional.
    /// Does not persist HTML — call POST /data/save to store it.
    /// </summary>
    [SaaSApp.Api.Filters.RequiresCredits]
    [HttpPost("data")]
    [Produces("text/html", "application/json")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status502BadGateway)]
    [ProducesResponseType(StatusCodes.Status504GatewayTimeout)]
    public async Task<IActionResult> Data(
        [FromBody] DashboardDataRequest? request,
        CancellationToken cancellationToken = default)
    {
        request ??= new DashboardDataRequest();
        if (!string.IsNullOrWhiteSpace(RepositoryShareTokenReader.Read(HttpContext)))
        {
            // The share link, checked against the signed-in email, decides the organization and scope.
            if (await TryApplyDashboardShareScopeAsync(request, cancellationToken) is { } shareError)
                return shareError;
        }
        else
        {
            if (RefuseOtherTenant(request.TenantId, out var tenantId) is { } refusal)
                return refusal;
            request.TenantId = tenantId;
        }

        if (request.RepositoryId is null && request.WorkflowId is null)
            return BadRequest(new { error = "repository_id or workflow_id is required." });

        if (request.DashboardJson.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
        {
            var saved = await _schemaService.GetAsync(
                request.TenantId!.Value,
                request.RepositoryId,
                request.WorkflowId,
                cancellationToken);

            if (saved == null)
                return NotFound(new { error = "No saved dashboard schema found. Save schema first or pass dashboard_json." });

            request.DashboardJson = DashboardSchemaJsonResolver.ParseStoredSchema(saved.SchemaJson);
        }

        try
        {
            var result = await _client.GetDataAsync(request, cancellationToken);
            await ChargeAsync(result, request.TenantId, ActivityCreditTypes.DashboardDataSubActivity, request.RepositoryId, request.WorkflowId, cancellationToken);
            return ToActionResult(result, fallbackContentType: "text/html");
        }
        catch (InvalidOperationException ex)
        {
            return StatusCode(StatusCodes.Status502BadGateway, new { error = ex.Message });
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return StatusCode(StatusCodes.Status504GatewayTimeout, new { error = "Dashboard data service timed out." });
        }
    }

    /// <summary>
    /// Explicitly save dashboard HTML for a tenant + repository or workflow.
    /// Call this only when the user clicks Save (not from POST /data).
    /// </summary>
    [HttpPost("data/save")]
    [HttpPut("data/save")]
    [Produces("application/json")]
    [ProducesResponseType(typeof(DashboardHtmlSnapshotDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> SaveData(
        [FromBody] SaveDashboardHtmlApiRequest? request,
        CancellationToken cancellationToken = default)
    {
        request ??= new SaveDashboardHtmlApiRequest();
        if (RefuseOtherTenant(request.TenantId, out var tenantId) is { } refusal)
            return refusal;
        request.TenantId = tenantId;

        if (request.RepositoryId is null && request.WorkflowId is null)
            return BadRequest(new { error = "repository_id or workflow_id is required." });

        if (string.IsNullOrWhiteSpace(request.DashboardHtml))
            return BadRequest(new { error = "dashboard_html is required." });

        try
        {
            // Optional If-Match with the ETag of GET data/saved: 409 stale_etag when it changed since.
            var ifMatch = ContentEtag.IfMatch(this);
            using var gate = ifMatch is null ? null : await ContentEtag.LockAsync($"dashboard-html:{request.TenantId}:{request.RepositoryId}:{request.WorkflowId}", cancellationToken);
            if (ifMatch is not null
                && await _schemaService.GetHtmlAsync(request.TenantId.Value, request.RepositoryId, request.WorkflowId, cancellationToken) is { } current
                && ContentEtag.Stale(ifMatch, ContentEtag.Of(current.DashboardHtml)) is { } stale)
                return stale;

            await _schemaService.SaveHtmlAsync(
                new SaveDashboardHtmlRequest(
                    request.TenantId.Value,
                    request.RepositoryId,
                    request.WorkflowId,
                    request.DashboardHtml),
                cancellationToken);

            var saved = await _schemaService.GetHtmlAsync(
                request.TenantId.Value,
                request.RepositoryId,
                request.WorkflowId,
                cancellationToken);

            if (saved is not null)
                ContentEtag.Set(this, ContentEtag.Of(saved.DashboardHtml));
            return Ok(saved);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Get saved dashboard HTML for a tenant + repository or workflow.</summary>
    [HttpGet("data/saved")]
    [Produces("application/json", "text/html")]
    [ProducesResponseType(typeof(DashboardHtmlSnapshotDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetSavedData(
        [FromQuery] Guid? tenantId,
        [FromQuery] Guid? repositoryId,
        [FromQuery] Guid? workflowId,
        [FromQuery] bool raw = false,
        CancellationToken cancellationToken = default)
    {
        if (RefuseOtherTenant(tenantId, out var callerTenantId) is { } refusal)
            return refusal;

        if (repositoryId is null && workflowId is null)
            return BadRequest(new { error = "repository_id or workflow_id is required." });

        var snapshot = await _schemaService.GetHtmlAsync(
            callerTenantId,
            repositoryId,
            workflowId,
            cancellationToken);

        if (snapshot == null)
            return NotFound(new { error = "No saved dashboard HTML found for this tenant and scope." });

        if (raw || Request.Headers.Accept.Any(h => h?.Contains("text/html", StringComparison.OrdinalIgnoreCase) == true))
        {
            return Content(snapshot.DashboardHtml, "text/html");
        }

        return Ok(snapshot);
    }

    /// <summary>
    /// Share this dashboard with an external user (same invite flow as file/filter share).
    /// Guest can open the dashboard and browse documents in the dashboard's repository.
    /// Requires a saved schema for the given repository/workflow (or dashboardId).
    /// </summary>
    [HttpPost("share")]
    [Produces("application/json")]
    [ProducesResponseType(typeof(CreateRepositoryItemShareResult), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Share(
        [FromBody] CreateDashboardShareApiRequest? request,
        CancellationToken cancellationToken = default)
    {
        request ??= new CreateDashboardShareApiRequest();
        if (RefuseOtherTenant(request.TenantId, out var tenantId) is { } refusal)
            return refusal;

        var userId = GetUserId();
        if (userId is null || userId == Guid.Empty)
            return Unauthorized(new { error = "User id is required." });

        if (string.IsNullOrWhiteSpace(request.Email))
            return BadRequest(new { error = "email is required." });

        DashboardSchemaSnapshotDto? snapshot;
        if (request.DashboardId is Guid dashboardId && dashboardId != Guid.Empty)
        {
            snapshot = await _schemaService.GetByIdAsync(tenantId, dashboardId, cancellationToken);
        }
        else
        {
            if (request.RepositoryId is null && request.WorkflowId is null)
                return BadRequest(new { error = "repository_id, workflow_id, or dashboard_id is required." });

            snapshot = await _schemaService.GetAsync(
                tenantId, request.RepositoryId, request.WorkflowId, cancellationToken);
        }

        if (snapshot == null)
            return NotFound(new { error = "No saved dashboard found for this scope. Save schema first." });

        var repositoryId = request.RepositoryId ?? snapshot.RepositoryId;
        if (repositoryId is null || repositoryId == Guid.Empty)
            return BadRequest(new { error = "repository_id is required to share dashboard documents." });

        try
        {
            var result = await _itemShares.CreateDashboardShareAsync(
                tenantId,
                userId.Value,
                new CreateDashboardShareRequest
                {
                    Email = request.Email,
                    RepositoryId = repositoryId,
                    WorkflowId = request.WorkflowId ?? snapshot.WorkflowId,
                    Message = request.Message,
                    ProvisionGuestUser = request.ProvisionGuestUser,
                    Action = request.Action
                },
                snapshot.Id,
                repositoryId.Value,
                request.WorkflowId ?? snapshot.WorkflowId,
                cancellationToken);

            return StatusCode(StatusCodes.Status201Created, result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// The organization this call works on is the signed-in token's (<c>tid</c>). <c>X-Tenant-Id</c> picks the tenant
    /// database and <c>tenant_id</c> picks the catalog rows, so either one naming another organization is refused.
    /// </summary>
    private IActionResult? RefuseOtherTenant(Guid? requested, out Guid tenantId)
    {
        var raw = User.FindFirstValue("tid")
            ?? User.FindFirstValue("http://schemas.microsoft.com/identity/claims/tenantid");
        if (Guid.TryParse(raw, out tenantId) && tenantId != Guid.Empty
            && (_tenantProvider.GetTenantId() ?? tenantId) == tenantId
            && (requested is null || requested == Guid.Empty || requested == tenantId))
            return null;

        return StatusCode(StatusCodes.Status403Forbidden, new { error = "tenant_mismatch" });
    }

    private bool TryValidate(
        DashboardSchemaRequest request,
        bool requireDashboardJson,
        JsonElement dashboardJson,
        out string error)
    {
        error = string.Empty;

        if (string.IsNullOrWhiteSpace(request.SessionId))
        {
            error = "session_id is required.";
            return false;
        }

        if (request.RepositoryId is null && request.WorkflowId is null)
        {
            error = "repository_id or workflow_id is required.";
            return false;
        }

        if (requireDashboardJson
            && dashboardJson.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
        {
            error = "dashboard_json is required.";
            return false;
        }

        return true;
    }

    private async Task<IActionResult?> TryApplyDashboardShareScopeAsync(
        DashboardDataRequest request,
        CancellationToken cancellationToken)
    {
        var shareToken = RepositoryShareTokenReader.Read(HttpContext);
        if (string.IsNullOrWhiteSpace(shareToken))
            return null;

        var email = User.FindFirstValue("email")
            ?? User.FindFirstValue(ClaimTypes.Email)
            ?? User.FindFirstValue("http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress");
        if (string.IsNullOrWhiteSpace(email))
            return Unauthorized(new { error = "Login required to view shared dashboard." });

        var access = await _itemShares.ResolveShareAccessAsync(shareToken.Trim(), email, cancellationToken: cancellationToken);
        if (access == null || !access.IsDashboardShare)
            return StatusCode(StatusCodes.Status403Forbidden, new { error = "Invalid or unauthorized dashboard share link." });

        var sourceConnection = await _connectionResolver.GetConnectionStringAsync(access.SourceTenantId, cancellationToken);
        if (string.IsNullOrWhiteSpace(sourceConnection))
            return NotFound(new { error = "Source organization not found." });

        _connectionProvider.SetConnectionString(sourceConnection);
        HttpContext.Items[RepositoryShareContext.HttpContextItemKey] = new RepositoryShareContext(access);

        request.TenantId = access.SourceTenantId;
        request.RepositoryId = access.SourceRepositoryId;
        // Nothing else from the guest may widen the share: its own workflow (or none), the saved schema, no free text.
        request.WorkflowId = access.SourceWorkflowId is Guid wf && wf != Guid.Empty ? wf : null;
        request.DashboardJson = default;
        request.Message = null;

        return null;
    }

    /// <summary>
    /// 1 credit per 2,000 tokens (<see cref="ActivityCreditTypes.CreditsForTokens"/>) once the dashboard agent answered. A shared dashboard is charged
    /// to the workspace that owns it (the request's tenant). A failed call is free.
    /// </summary>
    private async Task ChargeAsync(
        DashboardPythonProxyResult result,
        Guid? tenantId,
        string subActivity,
        Guid? repositoryId,
        Guid? workflowId,
        CancellationToken cancellationToken)
    {
        if (result.StatusCode is < 200 or >= 300 || tenantId is not { } tid || tid == Guid.Empty)
            return;
        await _credits.TryConsumeAsync(
            tid,
            GetUserId(),
            ActivityCreditTypes.DashboardActivity,
            subActivity,
            $"AI dashboard {subActivity.ToLowerInvariant()}",
            AiTokenUsage.FromAgentJson(result.Body),
            workflowId is { } wf ? $"workflow/{wf:D}" : ActivityCreditTypes.RepositoryItem(repositoryId),
            cancellationToken);
    }

    private Guid? GetUserId()
    {
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub") ?? User.FindFirstValue("oid");
        return Guid.TryParse(raw, out var id) ? id : null;
    }

    private static IActionResult ToActionResult(DashboardPythonProxyResult result, string fallbackContentType)
    {
        if (string.IsNullOrWhiteSpace(result.Body))
            return new StatusCodeResult(result.StatusCode);

        var contentType = string.IsNullOrWhiteSpace(result.ContentType)
            ? fallbackContentType
            : result.ContentType;

        return new ContentResult
        {
            StatusCode = result.StatusCode,
            Content = result.Body,
            ContentType = contentType
        };
    }
}

public sealed class SaveDashboardSchemaApiRequest
{
    [JsonPropertyName("tenant_id")]
    public Guid? TenantId { get; set; }

    [JsonPropertyName("repository_id")]
    public Guid? RepositoryId { get; set; }

    [JsonPropertyName("workflow_id")]
    public Guid? WorkflowId { get; set; }

    [JsonPropertyName("dashboard_json")]
    public JsonElement? DashboardJson { get; set; }

    [JsonPropertyName("dashboard_result")]
    public JsonElement? DashboardResult { get; set; }

    [JsonPropertyName("tenantId")]
    public Guid? TenantIdCamel
    {
        get => null;
        set { if (value is { } id && id != Guid.Empty) TenantId = id; }
    }

    [JsonPropertyName("repositoryId")]
    public Guid? RepositoryIdCamel
    {
        get => null;
        set { if (value is { } id && id != Guid.Empty) RepositoryId = id; }
    }

    [JsonPropertyName("workflowId")]
    public Guid? WorkflowIdCamel
    {
        get => null;
        set { if (value is { } id && id != Guid.Empty) WorkflowId = id; }
    }

    [JsonPropertyName("dashboardJson")]
    public JsonElement? DashboardJsonCamel
    {
        get => null;
        set
        {
            if (value is { ValueKind: not JsonValueKind.Undefined and not JsonValueKind.Null })
                DashboardJson = value;
        }
    }

    [JsonPropertyName("dashboardResult")]
    public JsonElement? DashboardResultCamel
    {
        get => null;
        set
        {
            if (value is { ValueKind: not JsonValueKind.Undefined and not JsonValueKind.Null })
                DashboardResult = value;
        }
    }
}

public sealed class SaveDashboardHtmlApiRequest
{
    [JsonPropertyName("tenant_id")]
    public Guid? TenantId { get; set; }

    [JsonPropertyName("repository_id")]
    public Guid? RepositoryId { get; set; }

    [JsonPropertyName("workflow_id")]
    public Guid? WorkflowId { get; set; }

    [JsonPropertyName("dashboard_html")]
    public string? DashboardHtml { get; set; }

    [JsonPropertyName("tenantId")]
    public Guid? TenantIdCamel
    {
        get => null;
        set { if (value is { } id && id != Guid.Empty) TenantId = id; }
    }

    [JsonPropertyName("repositoryId")]
    public Guid? RepositoryIdCamel
    {
        get => null;
        set { if (value is { } id && id != Guid.Empty) RepositoryId = id; }
    }

    [JsonPropertyName("workflowId")]
    public Guid? WorkflowIdCamel
    {
        get => null;
        set { if (value is { } id && id != Guid.Empty) WorkflowId = id; }
    }

    [JsonPropertyName("dashboardHtml")]
    public string? DashboardHtmlCamel
    {
        get => null;
        set { if (!string.IsNullOrWhiteSpace(value)) DashboardHtml = value; }
    }

    [JsonPropertyName("html")]
    public string? HtmlAlias
    {
        get => null;
        set { if (!string.IsNullOrWhiteSpace(value)) DashboardHtml = value; }
    }
}

/// <summary>Body for <c>POST /api/dashboard/share</c>.</summary>
public sealed class CreateDashboardShareApiRequest
{
    [JsonPropertyName("email")]
    public string Email { get; set; } = "";

    [JsonPropertyName("tenant_id")]
    public Guid? TenantId { get; set; }

    [JsonPropertyName("repository_id")]
    public Guid? RepositoryId { get; set; }

    [JsonPropertyName("workflow_id")]
    public Guid? WorkflowId { get; set; }

    [JsonPropertyName("dashboard_id")]
    public Guid? DashboardId { get; set; }

    [JsonPropertyName("message")]
    public string? Message { get; set; }

    [JsonPropertyName("provisionGuestUser")]
    public bool ProvisionGuestUser { get; set; } = true;

    /// <summary>0 = Can View, 1 = Can Edit (upload).</summary>
    [JsonPropertyName("action")]
    public int Action { get; set; }

    [JsonPropertyName("tenantId")]
    public Guid? TenantIdCamel
    {
        get => null;
        set { if (value is { } id && id != Guid.Empty) TenantId = id; }
    }

    [JsonPropertyName("repositoryId")]
    public Guid? RepositoryIdCamel
    {
        get => null;
        set { if (value is { } id && id != Guid.Empty) RepositoryId = id; }
    }

    [JsonPropertyName("workflowId")]
    public Guid? WorkflowIdCamel
    {
        get => null;
        set { if (value is { } id && id != Guid.Empty) WorkflowId = id; }
    }

    [JsonPropertyName("dashboardId")]
    public Guid? DashboardIdCamel
    {
        get => null;
        set { if (value is { } id && id != Guid.Empty) DashboardId = id; }
    }
}
