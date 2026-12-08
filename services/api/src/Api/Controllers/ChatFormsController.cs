using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Nodes;
using MediatR;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.ChatForms;
using SaaSApp.BlobStorage;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows.Queries.GetWorkflowById;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Filling a request form by chat (contracts/agent-builder/chat-api.md). For any signed-in person who may start the workflow; no Agent
/// Builder permission is needed. The agent and the fields it may fill come from the stored form and workflow, never from the request.
/// </summary>
[ApiController]
[Route("api/chat-forms")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class ChatFormsController : ControllerBase
{
    public const int MaxFiles = 5;
    public const long MaxFileBytes = 20L * 1024 * 1024;
    private const string FilesFolder = "chat-form";
    private const int MaxMessage = 4000;
    private const int MaxValuesChars = 100_000;

    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    private readonly IAgentBuilderClient _client;
    private readonly IOptions<AgentBuilderOptions> _options;
    private readonly ITenantProvider _tenant;
    private readonly IEzofisBlobStorageService _blobs;
    private readonly IMediator _mediator;
    private readonly IWorkflowSecurityService _security;
    private readonly IFormJsonStorageService _forms;
    private readonly IWorkflowJsonStorageService _workflows;

    public ChatFormsController(
        IAgentBuilderClient client,
        IOptions<AgentBuilderOptions> options,
        ITenantProvider tenant,
        IEzofisBlobStorageService blobs,
        IMediator mediator,
        IWorkflowSecurityService security,
        IFormJsonStorageService forms,
        IWorkflowJsonStorageService workflows)
    {
        _client = client;
        _options = options;
        _tenant = tenant;
        _blobs = blobs;
        _mediator = mediator;
        _security = security;
        _forms = forms;
        _workflows = workflows;
    }

    public sealed record ChatFile(string? Name, string? BlobPath);
    public sealed record ChatTurnRequest(string? Message, List<ChatFile>? Files, JsonElement? Values, List<string>? Edited);

    /// <summary>Files a person adds to the chat, stored in the tenant's own container.</summary>
    [HttpPost("files")]
    [RequestSizeLimit(MaxFiles * MaxFileBytes + 1_000_000)]
    [RequestFormLimits(MultipartBodyLengthLimit = MaxFiles * MaxFileBytes + 1_000_000)]
    public async Task<IActionResult> UploadFiles([FromForm] List<IFormFile> files, CancellationToken cancellationToken)
    {
        var (caller, denied) = Caller();
        if (denied != null)
            return denied;
        if (files.Count is 0 or > MaxFiles)
            return BadRequest(new { error = "files_invalid", max = MaxFiles });
        if (files.Any(f => f.Length > MaxFileBytes))
            return StatusCode(StatusCodes.Status413PayloadTooLarge, new { error = "file_too_large", maxBytes = MaxFileBytes });
        if (!_blobs.IsConfigured)
            return StatusCode(503, new { error = "storage_unavailable" });

        var saved = new List<object>();
        foreach (var file in files)
        {
            var name = Path.GetFileName(file.FileName);
            var path = $"{UserFolder(caller!)}{Guid.NewGuid():N}{Path.GetExtension(name).ToLowerInvariant()}";
            await using var stream = file.OpenReadStream();
            await _blobs.GetBlobClient(caller!.TenantId, path).UploadAsync(stream, overwrite: true, cancellationToken);
            saved.Add(new { name, blobPath = path, size = file.Length });
        }
        return Ok(new { files = saved });
    }

    /// <summary>The first message of a conversation about the start form of a workflow.</summary>
    [HttpPost("{workflowId:guid}/conversations")]
    public async Task<IActionResult> Start(Guid workflowId, [FromBody] ChatTurnRequest request, CancellationToken cancellationToken)
    {
        var (caller, denied) = Caller();
        if (denied != null)
            return denied;
        if (Problem(caller!, request) is { } bad)
            return bad;

        var userId = Guid.Parse(caller!.UserId);
        var workflow = await _mediator.Send(new GetWorkflowByIdQuery(workflowId), cancellationToken);
        if (workflow == null)
            return NotFound(new { error = "not_found" });
        if (!await _security.CanAccessWorkflowAsync(workflowId, userId, cancellationToken))
            return StatusCode(403, new { error = "forbidden" });
        if (workflow.Status != WorkflowStatus.Active)
            return StatusCode(409, new { error = "workflow_not_active" });

        var formJson = string.IsNullOrWhiteSpace(workflow.FormId) ? null : await _forms.GetFormJsonAsync(workflow.FormId, cancellationToken);
        var described = ChatFormDescriber.Describe(formJson, await _workflows.GetWorkflowJsonAsync(workflowId, cancellationToken), userId);
        if (described == null)
            return StatusCode(409, new { error = "not_conversational" });

        var body = Body(request);
        body["agent"] = described.AgentSlug;
        body["form"] = JsonSerializer.SerializeToNode(described.Fields, Web);
        return await Send(caller, HttpMethod.Post, $"chat-forms/{workflowId:D}/conversations", body.ToJsonString(), cancellationToken);
    }

    /// <summary>The next message of a conversation.</summary>
    [HttpPost("conversations/{conversationId:guid}/turns")]
    public async Task<IActionResult> Turn(Guid conversationId, [FromBody] ChatTurnRequest request, CancellationToken cancellationToken)
    {
        var (caller, denied) = Caller();
        if (denied != null)
            return denied;
        if (Problem(caller!, request) is { } bad)
            return bad;
        var body = Body(request);
        body["edited"] = JsonSerializer.SerializeToNode(request.Edited ?? [], Web);
        return await Send(caller!, HttpMethod.Post, $"chat-forms/conversations/{conversationId:D}/turns", body.ToJsonString(), cancellationToken);
    }

    /// <summary>The current turn: running, done or failed. The screen reads this while a slow turn runs.</summary>
    [HttpGet("conversations/{conversationId:guid}")]
    public async Task<IActionResult> Read(Guid conversationId, CancellationToken cancellationToken)
    {
        var (caller, denied) = Caller();
        if (denied != null)
            return denied;
        return await Send(caller!, HttpMethod.Get, $"chat-forms/conversations/{conversationId:D}", null, cancellationToken);
    }

    private (AgentBuilderCaller? Caller, IActionResult? Denied) Caller()
    {
        var opts = _options.Value;
        var tid = Guid.TryParse(User.FindFirstValue("tid") ?? User.FindFirstValue("http://schemas.microsoft.com/identity/claims/tenantid"), out var id)
            ? id : (Guid?)null;
        if (!opts.Enabled || tid == null || !opts.IsTenantAllowed(tid.Value))
            return (null, NotFound(new { error = "agent_builder_disabled" }));
        if (_tenant.GetTenantId() is { } resolved && resolved != tid)
            return (null, StatusCode(403, new { error = "tenant_mismatch" }));
        var userId = AgentBuilderAuthorizer.UserId(User);
        if (userId == null)
            return (null, Unauthorized());
        // The API has checked the person; the agents service sees the workflow engine acting for them.
        return (new AgentBuilderCaller(tid.Value, userId.Value.ToString("D"), false, [], HttpContext.TraceIdentifier, AsEngine: true), null);
    }

    private static string UserFolder(AgentBuilderCaller caller) => $"{FilesFolder}/{caller.UserId}/";

    private IActionResult? Problem(AgentBuilderCaller caller, ChatTurnRequest request)
    {
        if (request.Message is { Length: > MaxMessage })
            return BadRequest(new { error = "message_too_long", max = MaxMessage });
        if (request.Values is { } values && (values.ValueKind != JsonValueKind.Object || values.GetRawText().Length > MaxValuesChars))
            return BadRequest(new { error = "values_invalid" });
        // Only files this person uploaded to the chat: never another path of the tenant's storage.
        var folder = UserFolder(caller);
        if (request.Files is { } files && (files.Count > MaxFiles || files.Any(f =>
                f.BlobPath == null || !f.BlobPath.StartsWith(folder, StringComparison.Ordinal) || f.BlobPath.Contains("..", StringComparison.Ordinal))))
            return BadRequest(new { error = "files_invalid" });
        return null;
    }

    private static JsonObject Body(ChatTurnRequest request)
    {
        var body = new JsonObject();
        if (!string.IsNullOrWhiteSpace(request.Message))
            body["message"] = request.Message;
        if (request.Files is { Count: > 0 } files)
            body["files"] = new JsonArray(files.Select(f => (JsonNode)new JsonObject { ["name"] = f.Name, ["blob_path"] = f.BlobPath }).ToArray());
        if (request.Values is { } values)
            body["values"] = JsonNode.Parse(values.GetRawText());
        return body;
    }

    private async Task<IActionResult> Send(AgentBuilderCaller caller, HttpMethod method, string path, string? body, CancellationToken cancellationToken)
    {
        var reply = await _client.SendAsync(caller, method, path, body, cancellationToken);
        return new ContentResult { StatusCode = reply.Status, Content = reply.Body, ContentType = "application/json" };
    }
}
