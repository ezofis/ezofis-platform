using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using SaaSApp.Api.Services.Forms;
using SaaSApp.Api.Filters;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// A form's shared link. Owners turn it on and set its limits; anyone with the link (and its key) can then read the
/// published form and send entries. The owner can ask people to sign in first (Google, Microsoft or an emailed code);
/// that gives a pass for this form only, sent as X-Form-Pass. The visitor's page sends the organization as X-Tenant-Id.
/// These endpoints never answer 401: the web app takes a 401 as "the EZOFIS user's session ended".
/// </summary>
[ApiController]
[Route("api/form-link")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class FormPublicLinkController : ControllerBase
{
    /// <summary>Entries one visitor (IP address) can send to one form in a minute.</summary>
    public const int MaxEntriesPerMinute = 10;

    /// <summary>Files one visitor (IP address) can send to one form in a minute.</summary>
    public const int MaxFilesPerMinute = 20;

    /// <summary>Codes one visitor (IP address) can ask for on one form in a minute.</summary>
    public const int MaxCodesPerMinute = 5;

    public const string PassHeader = "X-Form-Pass";
    public const string PageHeader = "X-Form-Page";
    public const string SignInCode = "sign_in_required";

    private const string NotFoundMessage = "This form link is not valid.";
    private const string CannotEditMessage = "You don't have permission to share this form.";
    private const string ChooseFolderMessage = "This form has a file upload field. Choose the folder for uploaded files first.";

    private readonly IFormPublicLinkService _links;
    private readonly IFormService _forms;
    private readonly IFormEntryService _entries;
    private readonly ITenantProvider _tenant;
    private readonly JobExecutionContext _actAs;
    private readonly IMemoryCache _cache;
    private readonly ILogger<FormPublicLinkController> _logger;
    private readonly IFormVisitorSignIn _signIn;
    private readonly IStaticRepositoryProvisioner _folders;
    private readonly IRepositorySecurityService _folderSecurity;
    private readonly IRepositoryFileUploadService _files;

    public FormPublicLinkController(
        IFormPublicLinkService links,
        IFormService forms,
        IFormEntryService entries,
        ITenantProvider tenant,
        JobExecutionContext actAs,
        IMemoryCache cache,
        IFormVisitorSignIn signIn,
        IStaticRepositoryProvisioner folders,
        IRepositorySecurityService folderSecurity,
        IRepositoryFileUploadService files,
        ILogger<FormPublicLinkController> logger)
    {
        _links = links;
        _forms = forms;
        _entries = entries;
        _tenant = tenant;
        _actAs = actAs;
        _cache = cache;
        _signIn = signIn;
        _folders = folders;
        _folderSecurity = folderSecurity;
        _files = files;
        _logger = logger;
    }

    /// <summary>The form's shared link settings and how many entries came in through it.</summary>
    [HttpGet("{formId}")]
    public async Task<IActionResult> Get(string formId, CancellationToken ct)
    {
        if (await DenyUnlessEditorAsync(formId, ct) is { } denied)
            return denied;
        var link = await _links.GetOrCreateAsync(formId, CurrentUserId()!.Value, ct);
        return Ok(await ViewAsync(link, await _forms.GetByIdAsync(formId, ct), ct));
    }

    /// <summary>Turns the link on or off and sets its limits. <c>newKey</c> makes a new link; the old one stops working.</summary>
    [HttpPut("{formId}")]
    public async Task<IActionResult> Save(string formId, [FromBody] FormPublicLinkUpdate body, CancellationToken ct)
    {
        if (await DenyUnlessEditorAsync(formId, ct) is { } denied)
            return denied;
        var userId = CurrentUserId()!.Value;
        var form = await _forms.GetByIdAsync(formId, ct);
        if (body.Enabled && body.UploadFolderId is null && FormFileFields.Read(form?.FormJson).Count > 0)
            return BadRequest(new { error = ChooseFolderMessage });
        var before = await _links.GetOrCreateAsync(formId, userId, ct);
        if (body.UploadFolderId is { } folderId && folderId != before.UploadFolderId
            && await DenyUnlessCanUploadAsync(folderId, userId, ct) is { } folderDenied)
            return folderDenied;
        try
        {
            var link = await _links.SaveAsync(formId, body, userId, ct);
            return Ok(await ViewAsync(link, form, ct));
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Entry id → how it came in (Link or Embedded) and the sender's email, for entries sent through the shared link.</summary>
    [HttpGet("{formId}/sources")]
    public async Task<IActionResult> Sources(string formId, CancellationToken ct)
    {
        var access = await _forms.GetAccessAsync(formId, CurrentUserId(), ct);
        if (access is { CanViewEntries: false })
            return StatusCode(StatusCodes.Status403Forbidden, new { error = "You don't have permission to see this form's entries." });
        return Ok(await _links.SourcesAsync(formId, ct));
    }

    /// <summary>Ids of the forms whose shared link is on or that have entries sent through it.</summary>
    [HttpGet("shared")]
    public async Task<IActionResult> Shared(CancellationToken ct) =>
        Ok(await _links.SharedFormIdsAsync(ct));

    /// <summary>The published form for the link's page. Closed links answer 410 with the reason.</summary>
    [HttpGet("public/{formId}")]
    [AllowAnonymous]
    public async Task<IActionResult> PublicForm(string formId, [FromQuery] string? k, CancellationToken ct)
    {
        if (await OpenLinkAsync(formId, k, ct) is not { } open)
            return NotFound(new { error = NotFoundMessage });
        var (link, form) = open;
        var reason = await _links.ClosedReasonAsync(link, ct);
        var visitor = Visitor(formId);
        var needsSignIn = link.RequireSignIn && visitor == null;
        var result = new JsonObject
        {
            ["id"] = form.Id,
            ["name"] = form.Name,
            ["description"] = form.Description,
            ["layout"] = form.Layout,
            ["thanksMessage"] = link.ThanksMessage,
            ["closed"] = reason != FormPublicLinkClosedReason.None,
            ["closedReason"] = ReasonText(reason),
            ["needsSignIn"] = needsSignIn && reason == FormPublicLinkClosedReason.None,
            ["signedInAs"] = link.RequireSignIn ? visitor?.Email : null,
            ["takesFiles"] = link.UploadFolderId != null,
            ["formJson"] = reason == FormPublicLinkClosedReason.None && !needsSignIn && form.FormJson is { } json
                ? JsonNode.Parse(json.GetRawText())
                : null,
        };
        return Ok(result);
    }

    /// <summary>Emails a sign-in code to someone who opened the link.</summary>
    [HttpPost("public/{formId}/sign-in/code")]
    [AllowAnonymous]
    public Task<IActionResult> SendCode(string formId, [FromQuery] string? k, [FromBody] FormLinkCodeRequest body, CancellationToken ct) =>
        SignInAsync(formId, k, async tenantId =>
        {
            if (!TakeSlot("code", formId, MaxCodesPerMinute))
                throw new FormVisitorLockedException();
            await _signIn.SendCodeAsync(tenantId, formId, body.Email, ct);
            return NoContent();
        }, ct);

    /// <summary>Checks the emailed code. The pass opens this form only.</summary>
    [HttpPost("public/{formId}/sign-in/code/verify")]
    [AllowAnonymous]
    public Task<IActionResult> VerifyCode(string formId, [FromQuery] string? k, [FromBody] FormLinkCodeVerifyRequest body, CancellationToken ct) =>
        SignInAsync(formId, k, async tenantId =>
            Ok(new { pass = await _signIn.VerifyCodeAsync(tenantId, formId, body.Email, body.Code, ct) }), ct);

    /// <summary>Signs in with Google or Microsoft; the server checks their token itself. No code is asked for.</summary>
    [HttpPost("public/{formId}/sign-in/social")]
    [AllowAnonymous]
    public Task<IActionResult> Social(string formId, [FromQuery] string? k, [FromBody] FormLinkSocialRequest body, CancellationToken ct) =>
        SignInAsync(formId, k, async tenantId =>
            Ok(new
            {
                pass = await _signIn.VerifySocialAsync(
                    tenantId, formId, body.Provider, body.Email, new SocialProof(body.IdToken, body.AccessToken), ct),
            }), ct);

    /// <summary>Puts one file for a file field in the folder the owner chose. The entry then refers to it by itemId.</summary>
    [HttpPost("public/{formId}/files")]
    [AllowAnonymous]
    [RequiresCredits]
    [RequestSizeLimit(FormFileFields.MaxBytes + 1_048_576)]
    [RequestFormLimits(MultipartBodyLengthLimit = FormFileFields.MaxBytes + 1_048_576)]
    public async Task<IActionResult> PublicFile(string formId, [FromQuery] string? k, IFormFile? file, [FromForm] string? fieldId, CancellationToken ct)
    {
        if (await OpenLinkAsync(formId, k, ct) is not { } open)
            return NotFound(new { error = NotFoundMessage });
        var (link, form) = open;
        if (await _links.ClosedReasonAsync(link, ct) is var reason and not FormPublicLinkClosedReason.None)
            return StatusCode(StatusCodes.Status410Gone, new { error = ReasonText(reason) });
        var visitor = Visitor(formId);
        if (link.RequireSignIn && visitor == null)
            return SignInFirst();
        if (VisitorKey(link, visitor) is not { } visitorKey)
            return BadRequest(new { error = "Open the form again and try once more." });
        if (link.UploadFolderId is not { } folderId || link.UpdatedBy is not { } owner || _tenant.GetTenantId() is not { } tenantId)
            return BadRequest(new { error = "This form does not take files." });
        if (FormFileFields.Read(form.FormJson).FirstOrDefault(f => f.Id == fieldId) is not { } field)
            return BadRequest(new { error = "This form has no such file field." });
        if (file == null || file.Length == 0)
            return BadRequest(new { error = "Choose a file that is not empty." });
        var name = FormFileFields.CleanName(file.FileName);
        if (field.Refuse(name, file.Length) is { } refused)
            return BadRequest(new { error = refused });
        if (!TakeSlot("file", formId, MaxFilesPerMinute))
            return StatusCode(StatusCodes.Status429TooManyRequests, new { error = "Too many files from here. Try again in a minute." });

        _actAs.Set(tenantId, owner);
        try
        {
            await using var stream = file.OpenReadStream();
            var saved = await _files.UploadItemAsync(
                folderId,
                tenantId,
                new RepositoryUploadItemRequest(
                    stream,
                    FormFileFields.StoredName(name),
                    file.ContentType,
                    FileSize: file.Length,
                    AllowIncompleteFolderMetadata: true),
                owner,
                ct);
            await _links.AddFileAsync(new FormPublicFile(saved.ItemId, formId, field.Id, folderId, name, file.Length, visitorKey), ct);
            return Ok(new { itemId = saved.ItemId, fileName = name, fileSize = file.Length });
        }
        catch (Exception ex) when (ex is InvalidOperationException or ArgumentException or NotSupportedException)
        {
            _logger.LogWarning(ex, "A file sent through a form link could not be saved. Form {FormId}", formId);
            return BadRequest(new { error = "The file could not be saved. Tell the person who sent you this form." });
        }
        finally
        {
            _actAs.Clear();
        }
    }

    /// <summary>Saves one entry sent from the link or an embedded form. Body: <c>{ "fields": { … }, "via": "Link" }</c>.</summary>
    [HttpPost("public/{formId}/entries")]
    [AllowAnonymous]
    public async Task<IActionResult> PublicEntry(string formId, [FromQuery] string? k, [FromBody] JsonElement body, CancellationToken ct)
    {
        if (await OpenLinkAsync(formId, k, ct) is not { } open)
            return NotFound(new { error = NotFoundMessage });
        var (link, form) = open;
        if (await _links.ClosedReasonAsync(link, ct) is var reason and not FormPublicLinkClosedReason.None)
            return StatusCode(StatusCodes.Status410Gone, new { error = ReasonText(reason) });
        var visitor = Visitor(formId);
        if (link.RequireSignIn && visitor == null)
            return SignInFirst();
        if (!TakeSlot("send", formId, MaxEntriesPerMinute))
            return StatusCode(StatusCodes.Status429TooManyRequests, new { error = "Too many entries from here. Try again in a minute." });
        if (body.ValueKind != JsonValueKind.Object
            || !body.TryGetProperty("fields", out var fields)
            || fields.ValueKind != JsonValueKind.Object)
            return BadRequest(new { error = "fields are required." });
        if (_tenant.GetTenantId() is not { } tenantId || link.UpdatedBy is not { } owner)
            return NotFound(new { error = NotFoundMessage });

        // Only the answers are passed on; the entry is saved as the person who turned the link on.
        // File answers are rebuilt from the files this visitor really sent, so an entry cannot point at other documents.
        var answers = JsonNode.Parse(fields.GetRawText())!.AsObject();
        var usedFiles = new List<Guid>();
        var fileFields = FormFileFields.Read(form.FormJson);
        if (fileFields.Any(f => answers.ContainsKey(f.Id)))
        {
            IReadOnlyDictionary<Guid, FormPublicFile> sent = VisitorKey(link, visitor) is { } visitorKey
                ? await _links.UnusedFilesAsync(formId, visitorKey, ct)
                : new Dictionary<Guid, FormPublicFile>();
            foreach (var field in fileFields)
            {
                if (!answers.TryGetPropertyValue(field.Id, out var answer))
                    continue;
                var itemId = FormFileFields.ItemId(answer);
                if (itemId == null)
                {
                    answers.Remove(field.Id);
                    continue;
                }
                if (!sent.TryGetValue(itemId.Value, out var sentFile) || sentFile.FieldId != field.Id)
                    return BadRequest(new { error = "Add the file again, then send the form." });
                answers[field.Id] = new JsonObject
                {
                    ["fileId"] = sentFile.ItemId,
                    ["itemId"] = sentFile.ItemId,
                    ["repositoryId"] = sentFile.RepositoryId,
                    ["fileName"] = sentFile.FileName,
                    ["fileSize"] = sentFile.FileSize,
                    ["ocrChecked"] = true,
                };
                usedFiles.Add(sentFile.ItemId);
            }
        }
        var entryBody = JsonSerializer.SerializeToElement(new { fields = answers });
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
        await _links.RecordEntryAsync(formId, entryId, FormPublicLinkService.NormalizeVia(via), link.RequireSignIn ? visitor : null, ct);
        await _links.UseFilesAsync(entryId, usedFiles, ct);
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
            || !string.Equals(form.PublishOption, "PUBLISHED", StringComparison.OrdinalIgnoreCase))
            return null;
        return (link, form);
    }

    private async Task<IActionResult> SignInAsync(string formId, string? key, Func<Guid, Task<IActionResult>> signIn, CancellationToken ct)
    {
        if (await OpenLinkAsync(formId, key, ct) is not { } open || _tenant.GetTenantId() is not { } tenantId)
            return NotFound(new { error = NotFoundMessage });
        var (link, _) = open;
        if (!link.RequireSignIn)
            return BadRequest(new { error = "This form does not need sign-in." });
        if (await _links.ClosedReasonAsync(link, ct) is var reason and not FormPublicLinkClosedReason.None)
            return StatusCode(StatusCodes.Status410Gone, new { error = ReasonText(reason) });
        try
        {
            return await signIn(tenantId);
        }
        catch (FormVisitorLockedException ex)
        {
            return StatusCode(StatusCodes.Status429TooManyRequests, new { error = ex.Message });
        }
        catch (Exception ex) when (ex is ArgumentException or UnauthorizedAccessException)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Net.Mail.SmtpException)
        {
            _logger.LogError(ex, "Sign-in on a form link failed. Form {FormId}", formId);
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "Sign-in is not available right now. Try again later." });
        }
    }

    private FormVisitor? Visitor(string formId) =>
        _tenant.GetTenantId() is { } tenantId ? _signIn.Read(tenantId, formId, Request.Headers[PassHeader].ToString()) : null;

    /// <summary>Who a file belongs to until the form is sent: the signed-in email, else the open page's own random id.</summary>
    private string? VisitorKey(FormPublicLink link, FormVisitor? visitor)
    {
        if (link.RequireSignIn)
            return visitor == null ? null : "email:" + visitor.Email;
        return Guid.TryParse(Request.Headers[PageHeader].ToString(), out var page) && page != Guid.Empty ? "page:" + page.ToString("N") : null;
    }

    private ObjectResult SignInFirst() =>
        StatusCode(StatusCodes.Status403Forbidden, new { error = "Sign in to fill in this form.", code = SignInCode });

    private async Task<IActionResult?> DenyUnlessCanUploadAsync(Guid folderId, Guid userId, CancellationToken ct)
    {
        if (_tenant.GetTenantId() is not { } tenantId || await _folders.GetRepositoryAsync(folderId, tenantId, ct) == null)
            return BadRequest(new { error = "This folder no longer exists. Choose another one." });
        var isAdmin = User.Claims.Any(c => c.Type is ClaimTypes.Role or "role" && c.Value is "Admin" or "Administrator");
        return isAdmin || await _folderSecurity.CanAccessRepositoryAsync(
                folderId, tenantId, userId, isAdmin: false, RepositorySecurityPermissions.Upload, ct)
            ? null
            : StatusCode(StatusCodes.Status403Forbidden, new { error = "You can't upload to this folder. Choose another one." });
    }

    private async Task<object> ViewAsync(FormPublicLink link, FormByIdResult? form, CancellationToken ct)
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
            link.RequireSignIn,
            link.UploadFolderId,
            hasFileFields = FormFileFields.Read(form?.FormJson).Count > 0,
            link.UpdatedAt,
            tenantId = _tenant.GetTenantId(),
            entries = counts.Total,
            entriesByVia = counts.ByVia,
            closed = reason != FormPublicLinkClosedReason.None,
            closedReason = ReasonText(reason),
        };
    }

    private bool TakeSlot(string what, string formId, int max)
    {
        // The address the outermost of our own proxies saw; a visitor cannot choose it.
        var hops = Request.Headers["X-Forwarded-For"].ToString()
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var address = hops.Length >= 2 ? hops[^2] : HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        var ip = System.Net.IPEndPoint.TryParse(address, out var endpoint) ? endpoint.Address.ToString() : address;
        var key = $"form-link-{what}:{_tenant.GetTenantId()}:{formId}:{ip}";
        var count = _cache.GetOrCreate(key, entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(1);
            return new SendCount();
        })!;
        return Interlocked.Increment(ref count.Value) <= max;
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
        return null;
    }

    private Guid? CurrentUserId()
    {
        var sub = User.FindFirstValue(ClaimTypes.NameIdentifier)
            ?? User.FindFirstValue("sub")
            ?? User.FindFirstValue("userId");
        return Guid.TryParse(sub, out var id) ? id : null;
    }
}

public sealed record FormLinkCodeRequest(string Email);

public sealed record FormLinkCodeVerifyRequest(string Email, string Code);

public sealed record FormLinkSocialRequest(string Provider, string Email, string? IdToken, string? AccessToken);
