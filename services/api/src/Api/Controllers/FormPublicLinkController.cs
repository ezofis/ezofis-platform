using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using SaaSApp.Api.Services.Forms;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// A form's shared link. Owners turn it on and set its limits; anyone with the link (and its key) can then read the
/// published form and send entries without signing in. The visitor's page sends the organization as X-Tenant-Id.
/// </summary>
[ApiController]
[Route("api/form-link")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class FormPublicLinkController : ControllerBase
{
    /// <summary>Entries one visitor (IP address) can send to one form in a minute.</summary>
    public const int MaxEntriesPerMinute = 10;

    private const string NotFoundMessage = "This form link is not valid.";
    private const string CannotEditMessage = "You don't have permission to share this form.";
    private const string WorkflowFormMessage =
        "A workflow form is filled in by starting a request, so it has no shared link. Share the workflow instead.";

    private readonly IFormPublicLinkService _links;
    private readonly IFormService _forms;
    private readonly IFormEntryService _entries;
    private readonly ITenantProvider _tenant;
    private readonly JobExecutionContext _actAs;
    private readonly IMemoryCache _cache;

    public FormPublicLinkController(
        IFormPublicLinkService links,
        IFormService forms,
        IFormEntryService entries,
        ITenantProvider tenant,
        JobExecutionContext actAs,
        IMemoryCache cache)
    {
        _links = links;
        _forms = forms;
        _entries = entries;
        _tenant = tenant;
        _actAs = actAs;
        _cache = cache;
    }

    /// <summary>The form's shared link settings and how many entries came in through it.</summary>
    [HttpGet("{formId}")]
    public async Task<IActionResult> Get(string formId, CancellationToken ct)
    {
        if (await DenyUnlessEditorAsync(formId, ct) is { } denied)
            return denied;
        var link = await _links.GetOrCreateAsync(formId, CurrentUserId()!.Value, ct);
        return Ok(await ViewAsync(link, ct));
    }

    /// <summary>Turns the link on or off and sets its limits. <c>newKey</c> makes a new link; the old one stops working.</summary>
    [HttpPut("{formId}")]
    public async Task<IActionResult> Save(string formId, [FromBody] FormPublicLinkUpdate body, CancellationToken ct)
    {
        if (await DenyUnlessEditorAsync(formId, ct) is { } denied)
            return denied;
        try
        {
            var link = await _links.SaveAsync(formId, body, CurrentUserId()!.Value, ct);
            return Ok(await ViewAsync(link, ct));
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Entry id → Link or Embedded, for entries sent through the shared link.</summary>
    [HttpGet("{formId}/sources")]
    public async Task<IActionResult> Sources(string formId, CancellationToken ct)
    {
        var access = await _forms.GetAccessAsync(formId, CurrentUserId(), ct);
        if (access is { CanViewEntries: false })
            return StatusCode(StatusCodes.Status403Forbidden, new { error = "You don't have permission to see this form's entries." });
        return Ok(await _links.SourcesAsync(formId, ct));
    }

    /// <summary>The published form for the link's page. Closed links answer 410 with the reason.</summary>
    [HttpGet("public/{formId}")]
    [AllowAnonymous]
    public async Task<IActionResult> PublicForm(string formId, [FromQuery] string? k, CancellationToken ct)
    {
        if (await OpenLinkAsync(formId, k, ct) is not { } open)
            return NotFound(new { error = NotFoundMessage });
        var (link, form) = open;
        var reason = await _links.ClosedReasonAsync(link, ct);
        var result = new JsonObject
        {
            ["id"] = form.Id,
            ["name"] = form.Name,
            ["description"] = form.Description,
            ["layout"] = form.Layout,
            ["thanksMessage"] = link.ThanksMessage,
            ["closed"] = reason != FormPublicLinkClosedReason.None,
            ["closedReason"] = ReasonText(reason),
            ["formJson"] = reason == FormPublicLinkClosedReason.None && form.FormJson is { } json
                ? JsonNode.Parse(json.GetRawText())
                : null,
        };
        return Ok(result);
    }

    /// <summary>Saves one entry sent from the link or an embedded form. Body: <c>{ "fields": { … }, "via": "Link" }</c>.</summary>
    [HttpPost("public/{formId}/entries")]
    [AllowAnonymous]
    public async Task<IActionResult> PublicEntry(string formId, [FromQuery] string? k, [FromBody] JsonElement body, CancellationToken ct)
    {
        if (await OpenLinkAsync(formId, k, ct) is not { } open)
            return NotFound(new { error = NotFoundMessage });
        var (link, _) = open;
        if (await _links.ClosedReasonAsync(link, ct) is var reason and not FormPublicLinkClosedReason.None)
            return StatusCode(StatusCodes.Status410Gone, new { error = ReasonText(reason) });
        if (!TakeSendSlot(formId))
            return StatusCode(StatusCodes.Status429TooManyRequests, new { error = "Too many entries from here. Try again in a minute." });
        if (body.ValueKind != JsonValueKind.Object
            || !body.TryGetProperty("fields", out var fields)
            || fields.ValueKind != JsonValueKind.Object)
            return BadRequest(new { error = "fields are required." });
        if (_tenant.GetTenantId() is not { } tenantId || link.UpdatedBy is not { } owner)
            return NotFound(new { error = NotFoundMessage });

        // Only the answers are passed on; the entry is saved as the person who turned the link on.
        var entryBody = JsonSerializer.SerializeToElement(new { fields });
        _actAs.Set(tenantId, owner);
        FormEntryResult result;
        try
        {
            result = await _entries.UpsertEntryAsync(formId, Guid.Empty, entryBody, ct);
        }
        catch (Exception ex) when (ex is InvalidOperationException or ArgumentException)
        {
            return BadRequest(new { error = ex.Message });
        }
        finally
        {
            _actAs.Clear();
        }

        // The v5 result: id 1 = created (output is the new entry id), 3 = a unique answer is already used.
        if (result.Id == 3)
            return Conflict(new { error = "An entry with one of these answers already exists." });
        if (result.Id != 1 || !Guid.TryParse(result.Output, out var entryId))
            return BadRequest(new { error = result.Output ?? "The entry could not be saved." });

        var via = body.TryGetProperty("via", out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        await _links.RecordEntryAsync(formId, entryId, FormPublicLinkService.NormalizeVia(via), ct);
        return StatusCode(StatusCodes.Status201Created, new { entryId });
    }

    private async Task<(FormPublicLink Link, FormByIdResult Form)?> OpenLinkAsync(string formId, string? key, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(formId) || _tenant.GetTenantId() is null)
            return null;
        var link = await _links.GetAsync(formId, ct);
        if (link == null || !_links.KeyMatches(link, key))
            return null;
        var form = await _forms.GetByIdAsync(formId, ct);
        if (form == null
            || !string.Equals(form.PublishOption, "PUBLISHED", StringComparison.OrdinalIgnoreCase)
            || IsWorkflowForm(form))
            return null;
        return (link, form);
    }

    private async Task<object> ViewAsync(FormPublicLink link, CancellationToken ct)
    {
        var counts = await _links.CountAsync(link.FormId, ct);
        var reason = await _links.ClosedReasonAsync(link, ct);
        return new
        {
            link.FormId,
            link.Enabled,
            link.Key,
            closeOn = link.CloseOn?.ToString("yyyy-MM-dd"),
            link.MaxEntries,
            link.ThanksMessage,
            link.UpdatedAt,
            tenantId = _tenant.GetTenantId(),
            entries = counts.Total,
            entriesByVia = counts.ByVia,
            closed = reason != FormPublicLinkClosedReason.None,
            closedReason = ReasonText(reason),
        };
    }

    private bool TakeSendSlot(string formId)
    {
        var ip = HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        var key = $"form-link-send:{_tenant.GetTenantId()}:{formId}:{ip}";
        var count = _cache.GetOrCreate(key, entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(1);
            return new SendCount();
        })!;
        return Interlocked.Increment(ref count.Value) <= MaxEntriesPerMinute;
    }

    private sealed class SendCount
    {
        public int Value;
    }

    private static string? ReasonText(FormPublicLinkClosedReason reason) => reason switch
    {
        FormPublicLinkClosedReason.TurnedOff => "This form is not taking entries now.",
        FormPublicLinkClosedReason.PastCloseDate => "The last day for entries has passed.",
        FormPublicLinkClosedReason.Full => "This form has all the entries it can take.",
        _ => null,
    };

    private async Task<IActionResult?> DenyUnlessEditorAsync(string formId, CancellationToken ct)
    {
        if (CurrentUserId() is not { } userId)
            return Unauthorized(new { error = "Sign in to share this form." });
        var access = await _forms.GetAccessAsync(formId, userId, ct);
        if (access is { CanEditForm: false })
            return StatusCode(StatusCodes.Status403Forbidden, new { error = CannotEditMessage });
        var form = await _forms.GetByIdAsync(formId, ct);
        if (form == null)
            return NotFound(new { error = "Form not found." });
        if (IsWorkflowForm(form))
            return BadRequest(new { error = WorkflowFormMessage });
        return null;
    }

    /// <summary>Workflow forms are filled in by starting a request; their entries are requests, not form entries.</summary>
    private static bool IsWorkflowForm(FormByIdResult form) =>
        string.Equals(form.Type, "WORKFLOW", StringComparison.OrdinalIgnoreCase);

    private Guid? CurrentUserId()
    {
        var sub = User.FindFirstValue(ClaimTypes.NameIdentifier)
            ?? User.FindFirstValue("sub")
            ?? User.FindFirstValue("userId");
        return Guid.TryParse(sub, out var id) ? id : null;
    }
}
