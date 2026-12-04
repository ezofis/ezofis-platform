using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.Requests;
using SaaSApp.Workflow.Application.Workflows.Commands.PerformAction;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Request routes and rules added for coding assistants (MCP server design, <c>docs/architecture/mcp-server-design.md</c>
/// 6.3 and 9.6): what happens next (N-10), field corrections by a person (N-09), acting on many requests at once (open
/// question 3), the password rule for key calls (N-07) and the "via" history writer (N-06). Browser calls behave as before.
/// </summary>
public sealed partial class WorkflowsController
{
    /// <summary>
    /// What happens next on a request (N-10): the step(s) it waits at, and for each way out (optionally only those
    /// <c>action</c> takes) the next step, who gets the request, and whether the web app asks for the password first.
    /// <c>text</c> is one plain line for a confirmation.
    /// </summary>
    [HttpGet("instances/{instanceId:guid}/next")]
    [ProducesResponseType(typeof(RequestNext), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetRequestNext(Guid instanceId, [FromQuery] string? action, CancellationToken cancellationToken)
    {
        if (_requestAct is null || GetWorkflowUserId() is not { } userId)
            return Unauthorized();
        var next = await _requestAct.GetNextAsync(instanceId, userId, action, cancellationToken);
        return next is null ? NotFound(new { error = "not_found", message = "Request not found." }) : Ok(next);
    }

    /// <summary>What happens next on several requests (at most 50; comma-separated <c>ids</c>), with one line per request.</summary>
    [HttpGet("instances/next")]
    [ProducesResponseType(typeof(RequestNextMany), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> GetRequestsNext([FromQuery] string? ids, [FromQuery] string? action, CancellationToken cancellationToken)
    {
        if (_requestAct is null || GetWorkflowUserId() is not { } userId)
            return Unauthorized();
        var parsed = ParseIds(ids);
        if (parsed is null)
            return BadRequest(new { error = "invalid", message = "ids must be a comma-separated list of request ids." });
        if (parsed.Count == 0 || parsed.Count > RequestActService.MaxBulk)
            return BadRequest(new { error = "invalid", message = $"Name 1 to {RequestActService.MaxBulk} requests." });
        return Ok(await _requestAct.GetNextManyAsync(parsed, userId, action, cancellationToken));
    }

    /// <summary>
    /// Change form values on a request that waits for you (N-09), under the step's edit rules: form settings first (read-only,
    /// hidden, calculated), then the step's Security &amp; Form Access (Editable fields All / Custom / None). Keys are field
    /// ids or labels. The request stays at its step. 422 <c>invalid</c> with <c>issues</c> changes nothing.
    /// </summary>
    [HttpPatch("{workflowId:guid}/instances/{instanceId:guid}/fields")]
    [ProducesResponseType(typeof(RequestFieldsResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    [ProducesResponseType(StatusCodes.Status422UnprocessableEntity)]
    public async Task<IActionResult> UpdateRequestFields(
        Guid workflowId,
        Guid instanceId,
        [FromBody] UpdateRequestFieldsRequest? request,
        CancellationToken cancellationToken)
    {
        if (_requestAct is null || GetWorkflowUserId() is not { } userId)
            return Unauthorized();
        try
        {
            var fields = request?.Fields ?? new Dictionary<string, JsonElement>();
            return Ok(await _requestAct.UpdateFieldsAsync(workflowId, instanceId, userId, fields, cancellationToken));
        }
        catch (RequestRuleException ex)
        {
            return StatusCode(ex.Status, ex.Body());
        }
    }

    /// <summary>
    /// Take one action (Approve, Reject, Hold, Resume, Cancel, …) on up to 50 requests (open question 3: one confirmation
    /// lists every request). Each request is acted on by itself; the answer lists each result. With a key, the call is refused
    /// as a whole (409 <c>action_needs_person</c>) when any of the requests asks for the password first.
    /// </summary>
    [HttpPost("instances/bulk-actions")]
    [ProducesResponseType(typeof(BulkPerformActionResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> BulkPerformAction([FromBody] BulkPerformActionRequest? request, CancellationToken cancellationToken)
    {
        var ids = request?.InstanceIds?.Where(id => id != Guid.Empty).Distinct().ToList() ?? [];
        if (request is null || ids.Count == 0 || ids.Count > RequestActService.MaxBulk)
            return BadRequest(new { error = "invalid", message = $"Name 1 to {RequestActService.MaxBulk} requests in instanceIds." });
        if (!Enum.IsDefined(request.Action))
            return BadRequest(new { error = "invalid", message = "action is not a known action." });

        if (await OlderActRefusalAsync(ids, request.Action.ToString(), cancellationToken) is { } refused)
            return refused;

        var mark = await ViaBeginAsync(cancellationToken);
        var results = new List<BulkPerformActionItem>();
        foreach (var id in ids)
        {
            try
            {
                var result = await _mediator.Send(
                    new PerformActionCommand(id, request.Action, request.Comments, request.AssignToUserId, request.MoveToNextStep),
                    cancellationToken);
                results.Add(new BulkPerformActionItem(id, result.Success, result.Message, null));
            }
            catch (InvalidOperationException ex)
            {
                results.Add(new BulkPerformActionItem(id, false, null, ex.Message));
            }
        }

        await ViaRecordAsync(mark, results.Where(r => r.Ok).Select(r => r.InstanceId));
        return Ok(new BulkPerformActionResult(results.Count(r => r.Ok), results.Count(r => !r.Ok), results));
    }

    // ------------------------------------------------------------------------------------------------ helpers

    /// <summary>
    /// N-07 for key calls (MCP and public-API keys): a 409 <c>action_needs_person</c> answer when the web app would ask the
    /// person's password before this action on any of these requests; null to go ahead. Browser calls are never checked here
    /// (the web app asks for the password itself).
    /// </summary>
    private async Task<IActionResult?> KeyCallRefusalAsync(
        IEnumerable<Guid> instanceIds,
        string? activityId,
        string? action,
        CancellationToken cancellationToken)
    {
        if (_requestAct is null || RequestVia.From(HttpContext) is null || GetWorkflowUserId() is not { } userId)
            return null;
        foreach (var id in instanceIds)
        {
            try
            {
                await _requestAct.EnsureYourStepAsync(id, activityId, userId, cancellationToken);
                await _requestAct.EnsureNoPasswordAsync(id, activityId, action, userId, cancellationToken);
            }
            catch (RequestRuleException ex)
            {
                return StatusCode(ex.Status, new { error = ex.Error, message = ex.Message, instance_id = id });
            }
        }
        return null;
    }

    /// <summary>
    /// The older act routes write the step records directly, so they check who is asking: key calls by the key rules
    /// (<see cref="KeyCallRefusalAsync"/>), signed-in people by "your step, or an admin". Null to go ahead.
    /// </summary>
    private async Task<IActionResult?> OlderActRefusalAsync(
        IReadOnlyList<Guid> instanceIds,
        string action,
        CancellationToken cancellationToken)
    {
        if (RequestVia.From(HttpContext) is not null)
            return await KeyCallRefusalAsync(instanceIds, null, action, cancellationToken);
        if (_requestAct is null || GetWorkflowUserId() is not { } userId)
            return null;
        var isAdmin = User.Claims.Any(c =>
            (c.Type == ClaimTypes.Role || c.Type == "role")
            && AdminRoleNames.Contains(c.Value, StringComparer.OrdinalIgnoreCase));
        foreach (var id in instanceIds)
        {
            try
            {
                await _requestAct.EnsureMayUseOlderActAsync(id, userId, isAdmin, cancellationToken);
            }
            catch (RequestRuleException ex)
            {
                return StatusCode(ex.Status, new { error = ex.Error, message = ex.Message, instance_id = id });
            }
        }
        return null;
    }

    private static readonly string[] AdminRoleNames = ["Admin", "Administrator", "TenantAdmin"];

    /// <summary>
    /// The step a move-next acts on. A key call may leave activityid out and gets the person's own open step; anyone
    /// else must name it, as before.
    /// </summary>
    private async Task<(string? ActivityId, IActionResult? Refused)> MoveNextStepAsync(
        Guid instanceId,
        string? activityId,
        CancellationToken cancellationToken)
    {
        if (!string.IsNullOrWhiteSpace(activityId))
            return (activityId, null);

        if (_requestAct is not null && RequestVia.From(HttpContext) is not null && GetWorkflowUserId() is { } userId)
        {
            try
            {
                if (await _requestAct.ResolveYourStepAsync(instanceId, userId, cancellationToken) is { } mine)
                    return (mine, null);
                return (null, NotFound(new { error = "not_found", message = "Request not found." }));
            }
            catch (RequestRuleException ex)
            {
                return (null, StatusCode(ex.Status, ex.Body()));
            }
        }

        ModelState.AddModelError("activityid", "activityid is required.");
        return (null, ValidationProblem(ModelState));
    }

    /// <summary>Key calls: at most 50 requests in one bulk call (open question 3). Null to go ahead.</summary>
    private IActionResult? KeyCallBulkLimit(int count) =>
        RequestVia.From(HttpContext) is not null && count > RequestActService.MaxBulk
            ? BadRequest(new { error = "invalid", message = $"Act on at most {RequestActService.MaxBulk} requests at a time." })
            : null;

    private Task<RequestViaMark?> ViaBeginAsync(CancellationToken cancellationToken) =>
        _viaRecorder is null ? Task.FromResult<RequestViaMark?>(null) : _viaRecorder.BeginAsync(HttpContext, cancellationToken);

    private Task ViaRecordAsync(RequestViaMark? mark, IEnumerable<Guid> instanceIds, Guid? workflowId = null) =>
        _viaRecorder is null || mark is null ? Task.CompletedTask : _viaRecorder.RecordAsync(mark, instanceIds, workflowId);

    /// <summary>Most staged uploads one request start may take.</summary>
    private const int MaxStartUploads = 10;

    private sealed record StartUploads(
        IReadOnlyList<Guid> Ids,
        SaaSApp.Workflow.Application.Workflows.Commands.StartWorkflow.StartWorkflowAttachmentPayload? First,
        IReadOnlyList<SaaSApp.Workflow.Application.Workflows.Commands.StartWorkflow.StartWorkflowAttachmentPayload>? Extra,
        IActionResult? Refusal);

    /// <summary>
    /// N-05: opens the caller's finished staged uploads named in <c>uploadIds</c> (S5's <c>IStagedUploads</c>: only theirs,
    /// in this organization, finished as <c>staged</c>, unused, within 24 hours). Nothing is used up here; see
    /// <see cref="MarkStartUploadsUsedAsync"/>.
    /// </summary>
    private async Task<StartUploads> OpenStartUploadsAsync(StartWorkflowRequest? request, CancellationToken cancellationToken)
    {
        var ids = request?.UploadIds?.Where(i => i != Guid.Empty).Distinct().ToList() ?? [];
        if (ids.Count == 0)
            return new StartUploads([], null, null, null);
        if (request?.Attachment is not null)
            return new StartUploads([], null, null, BadRequest(new { error = "invalid", message = "Send either uploadIds or attachment, not both." }));
        if (ids.Count > MaxStartUploads)
            return new StartUploads([], null, null, BadRequest(new { error = "invalid", message = $"At most {MaxStartUploads} uploads per request." }));

        var (tenantId, connection, userId) = (_tenantProvider.GetTenantId(), _connectionProvider.ConnectionString, GetWorkflowUserId());
        if (_stagedUploads is null || tenantId is null || string.IsNullOrWhiteSpace(connection) || userId is null)
            return new StartUploads([], null, null, BadRequest(new { error = "invalid", message = "Uploads can't be used here." }));

        var files = new List<SaaSApp.Workflow.Application.Workflows.Commands.StartWorkflow.StartWorkflowAttachmentPayload>();
        foreach (var uploadId in ids)
        {
            var (upload, error) = await _stagedUploads.OpenStagedUploadAsync(tenantId.Value, connection, userId.Value, uploadId, cancellationToken);
            if (error is not null)
                return new StartUploads([], null, null, StatusCode(error.Status, error.Body));
            await using var stream = await upload!.OpenAsync(cancellationToken);
            using var buffer = new MemoryStream();
            await stream.CopyToAsync(buffer, cancellationToken);
            files.Add(new(buffer.ToArray(), upload.FileName, upload.ContentType));
        }
        return new StartUploads(ids, files[0], files.Count > 1 ? files.Skip(1).ToList() : null, null);
    }

    /// <summary>After the request started: each staged upload is used up, so a second start can't take the same file.</summary>
    private async Task MarkStartUploadsUsedAsync(IReadOnlyList<Guid> ids)
    {
        if (ids.Count == 0 || _stagedUploads is null || _tenantProvider.GetTenantId() is not { } tenantId
            || _connectionProvider.ConnectionString is not { Length: > 0 } connection)
            return;
        foreach (var id in ids)
            await _stagedUploads.MarkStagedUploadUsedAsync(tenantId, connection, id, "request_start", CancellationToken.None);
    }

    private static IReadOnlyList<Guid>? ParseIds(string? ids)
    {
        var list = new List<Guid>();
        foreach (var part in (ids ?? string.Empty).Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (!Guid.TryParse(part, out var id))
                return null;
            if (!list.Contains(id))
                list.Add(id);
        }
        return list;
    }
}

/// <summary>Field values to change: <c>{ "fields": { "&lt;field id or label&gt;": value } }</c>.</summary>
public sealed class UpdateRequestFieldsRequest
{
    [JsonPropertyName("fields")] public Dictionary<string, JsonElement>? Fields { get; set; }
}

/// <summary>One action on many requests (at most 50).</summary>
public sealed record BulkPerformActionRequest(
    IReadOnlyList<Guid>? InstanceIds,
    /// <summary>Approve, Reject, Hold, Resume, Cancel, Reassign, RequestInfo or Complete (the numbers 1-8 still work).</summary>
    [property: JsonConverter(typeof(JsonStringEnumConverter))]
    WorkflowAction Action,
    string? Comments = null,
    Guid? AssignToUserId = null,
    bool MoveToNextStep = true);

public sealed record BulkPerformActionItem(
    [property: JsonPropertyName("instance_id")] Guid InstanceId,
    [property: JsonPropertyName("ok")] bool Ok,
    [property: JsonPropertyName("message")] string? Message,
    [property: JsonPropertyName("error")] string? Error);

public sealed record BulkPerformActionResult(
    [property: JsonPropertyName("done")] int Done,
    [property: JsonPropertyName("failed")] int Failed,
    [property: JsonPropertyName("results")] IReadOnlyList<BulkPerformActionItem> Results);
