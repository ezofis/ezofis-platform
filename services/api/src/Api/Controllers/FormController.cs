using System.IdentityModel.Tokens.Jwt;
using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Helpers;
using SaaSApp.Api.Services;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Application.Forms.Design;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Api.Controllers;

/// <summary>v5-compatible form designer API (create, list all, get by id with formJson).</summary>
[ApiController]
[Route("api/form")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class FormController : ControllerBase
{
    private readonly IFormService _formService;
    private readonly IFormEntryService _formEntryService;
    private readonly IFormMasterFileUploadService _formMasterFileUpload;
    private readonly IPortalMasterLookupAccess _portalMasterLookup;
    private readonly IFormJsonStorageService _formJsonStorage;
    private readonly IFormDesignStore _designStore;
    private readonly IFormTableAccess _tableAccess;

    public FormController(
        IFormService formService,
        IFormEntryService formEntryService,
        IFormMasterFileUploadService formMasterFileUpload,
        IPortalMasterLookupAccess portalMasterLookup,
        IFormJsonStorageService formJsonStorage,
        IFormDesignStore designStore,
        IFormTableAccess tableAccess)
    {
        _formService = formService;
        _formEntryService = formEntryService;
        _formMasterFileUpload = formMasterFileUpload;
        _portalMasterLookup = portalMasterLookup;
        _formJsonStorage = formJsonStorage;
        _designStore = designStore;
        _tableAccess = tableAccess;
    }

    /// <summary>
    /// A master entry changed: open requests with fields filled from this form (opted in) get the new values.
    /// Never fails the save.
    /// </summary>
    private async Task RefreshOpenRequestsAsync(string formId, CancellationToken cancellationToken)
    {
        if (HttpContext?.RequestServices.GetService(typeof(IMasterOpenRequestRefreshService)) is not IMasterOpenRequestRefreshService refresh)
            return;
        try { await refresh.RefreshAsync(formId, cancellationToken); }
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
        {
            HttpContext.RequestServices.GetService<ILogger<FormController>>()?.LogWarning(ex, "Open-request refresh failed for master {FormId}", formId);
        }
    }

    /// <summary>
    /// Upload master CSV/XLSX for a form (v5 POST /api/form/uploadMasterFile).
    /// Stores file in tenant blob, creates dbo.masterFileprocess + dbo.notification rows, enqueues Hangfire Python import.
    /// Response includes <c>pythonInput</c> — the JSON body posted to <c>ezDataImport</c>.
    /// </summary>
    [HttpPost("uploadMasterFile")]
    [DisableRequestSizeLimit]
    [RequestFormLimits(MultipartBodyLengthLimit = 104_857_600)]
    [ProducesResponseType(typeof(FormMasterFileUploadResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> UploadMasterFile(
        [FromForm] string? formId,
        [FromForm] string? workflowId,
        [FromForm] string? instanceId,
        [FromForm] string? importStrategy,
        [FromForm] string? matchColumns,
        IFormFile? file,
        CancellationToken cancellationToken)
    {
        if (file == null || file.Length == 0)
            return BadRequest("No file received.");

        if (string.IsNullOrWhiteSpace(formId))
            return BadRequest(new { error = "formId is required." });

        var userId = GetCurrentUserId()
            ?? throw new InvalidOperationException("Authenticated user is required.");

        try
        {
            if (await DenyUnlessAsync(formId.Trim(), a => a.CanAddEntries, CannotChangeEntriesMessage, cancellationToken) is { } denied)
                return denied;

            await using var stream = file.OpenReadStream();
            var request = new FormMasterFileUploadRequest(
                formId.Trim(),
                string.IsNullOrWhiteSpace(workflowId) ? null : workflowId.Trim(),
                string.IsNullOrWhiteSpace(instanceId) ? null : instanceId.Trim(),
                stream,
                file.FileName,
                file.ContentType,
                file.Length,
                importStrategy,
                matchColumns);

            var result = await _formMasterFileUpload.UploadMasterFileAsync(request, userId, cancellationToken);
            return Ok(new FormMasterFileUploadResponse(
                result.MasterFileProcessId,
                result.FilePath,
                result.NotificationId,
                result.HangfireJobId,
                result.PythonInput));
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Add new form from designer JSON (v5 POST /api/form).</summary>
    [HttpPost]
    [Consumes("application/json")]
    [ProducesResponseType(typeof(string), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status406NotAcceptable)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> PostForm([FromBody] JsonElement body, CancellationToken cancellationToken)
    {
        if (body.ValueKind != JsonValueKind.Object)
            return BadRequest(new { error = "Body must be a JSON object." });

        var designerRaw = FormJsonBodyHelper.ExtractDesignerJsonRaw(body);
        if (string.IsNullOrWhiteSpace(designerRaw))
            return BadRequest(new { error = "Invalid form JSON. Send designer payload with settings/panels or wrap in formJson." });

        FormJsonDto formJson;
        try
        {
            using var document = JsonDocument.Parse(designerRaw);
            formJson = FormJsonBodyHelper.NormalizeForCreate(document.RootElement);
        }
        catch (JsonException)
        {
            return BadRequest(new { error = "Invalid form JSON." });
        }

        try
        {
            var result = await _formService.CreateFormAsync(formJson, designerRaw, cancellationToken);

            return result.Status switch
            {
                FormCreateStatus.Created when !string.IsNullOrWhiteSpace(result.FormId) =>
                    Created($"/api/form/{result.FormId}", result.FormId),
                FormCreateStatus.NameConflict =>
                    StatusCode(StatusCodes.Status406NotAcceptable, result.Message ?? "Not Acceptable"),
                _ => NotFound(result.Message ?? "Not Found")
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>List forms for the current tenant (formId and formName only).</summary>
    [HttpGet("all")]
    [ProducesResponseType(typeof(FormListResponse), StatusCodes.Status200OK)]
    public async Task<IActionResult> ListForms(CancellationToken cancellationToken)
    {
        try
        {
            var result = await _formService.ListAsync(cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Forms with filter, sort, group, pagination (same shape as POST /api/workflow/all).</summary>
    [HttpPost("all")]
    [ProducesResponseType(typeof(FormAllResponse), StatusCodes.Status200OK)]
    public async Task<IActionResult> QueryForms([FromBody] FormAllRequest request, CancellationToken cancellationToken)
    {
        try
        {
            var result = await _formService.QueryAllAsync(
                request,
                GetCurrentUserId(),
                IsCurrentUserAdmin(),
                cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Update an existing form from designer JSON (v5 PUT /api/form/{id}). Optional <c>If-Match</c> with the <c>etag</c> of
    /// <c>GET /api/form/{id}</c>: 409 <c>stale_etag</c> when the form changed since.
    /// </summary>
    [HttpPut("{id}")]
    [Consumes("application/json")]
    [ProducesResponseType(typeof(string), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status406NotAcceptable)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> PutForm(string id, [FromBody] JsonElement body, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(id))
            return NotFound();

        if (body.ValueKind != JsonValueKind.Object)
            return BadRequest(new { error = "Body must be a JSON object." });

        var designerRaw = FormJsonBodyHelper.ExtractDesignerJsonRaw(body);
        if (string.IsNullOrWhiteSpace(designerRaw))
            return BadRequest(new { error = "Invalid form JSON. Send designer payload with settings/panels or wrap in formJson." });

        FormJsonDto formJson;
        try
        {
            using var document = JsonDocument.Parse(designerRaw);
            formJson = FormJsonBodyHelper.NormalizeForCreate(document.RootElement);
        }
        catch (JsonException)
        {
            return BadRequest(new { error = "Invalid form JSON." });
        }

        try
        {
            if (await DenyUnlessAsync(id, a => a.CanEditForm, CannotEditFormMessage, cancellationToken) is { } denied)
                return denied;

            // Held until the save is done, so the field-level design routes cannot write in between.
            var ifMatch = Request.Headers.IfMatch.FirstOrDefault();
            await using var gate = await _designStore.LockAsync(id, cancellationToken);
            if (!string.IsNullOrWhiteSpace(ifMatch) && await _formService.GetByIdAsync(id, cancellationToken) is { } current)
            {
                var etag = FormDesignDocument.Etag(await _formJsonStorage.GetFormJsonAsync(current.Id, cancellationToken) ?? "");
                if (!FormDesignDocument.Matches(ifMatch, etag))
                    return Conflict(FormDesignController.Error(FormDesignService.Stale(etag)));
            }

            var result = await _formService.UpdateFormAsync(id, formJson, designerRaw, cancellationToken);

            return result.Status switch
            {
                FormUpdateStatus.Updated when !string.IsNullOrWhiteSpace(result.FormId) =>
                    Ok(result.FormId),
                FormUpdateStatus.NameConflict =>
                    StatusCode(StatusCodes.Status406NotAcceptable, result.Message ?? "Not Acceptable"),
                _ => NotFound(result.Message ?? "Not Found")
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Soft-delete a form by id.</summary>
    [HttpDelete("{id}")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> DeleteForm(string id, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(id))
            return NotFound();

        try
        {
            if (await DenyUnlessAsync(id, a => a.CanEditForm, CannotEditFormMessage, cancellationToken) is { } denied)
                return denied;
            var result = await _formService.DeleteFormAsync(id, cancellationToken);
            return result.Status switch
            {
                FormDeleteStatus.Deleted => NoContent(),
                _ => NotFound(result.Message ?? "Not Found")
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Add or update a form entry (v5 POST/PUT /api/form/{id}/entry/{entryId}).
    /// Use <c>entryId=00000000-0000-0000-0000-000000000000</c> to create; existing item id (GUID) to update.
    /// Body: <c>{ "fields": { "Column": "value", ... } }</c> (label, jsonId, or physical column).
    /// A flat field map at the root is also accepted for master-form edit.
    /// </summary>
    [HttpPost("{id}/entry/{entryId:guid}")]
    [HttpPut("{id}/entry/{entryId:guid}")]
    [ProducesResponseType(typeof(FormEntryResult), StatusCodes.Status201Created)]
    [ProducesResponseType(typeof(FormEntryResult), StatusCodes.Status202Accepted)]
    [ProducesResponseType(typeof(FormEntryResult), StatusCodes.Status409Conflict)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> UpsertEntry(
        string id,
        Guid entryId,
        [FromBody] JsonElement body,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(id))
            return NotFound("ID mismatch");

        try
        {
            if (await DenyUnlessAsync(id, a => a.CanAddEntries, CannotChangeEntriesMessage, cancellationToken) is { } denied)
                return denied;
            var result = await _formEntryService.UpsertEntryAsync(id, entryId, body, cancellationToken);
            if (result.Id is 1 or 2)
                await RefreshOpenRequestsAsync(id, cancellationToken);
            return result.Id switch
            {
                1 => StatusCode(StatusCodes.Status201Created, result),
                2 => StatusCode(StatusCodes.Status202Accepted, result),
                3 => StatusCode(StatusCodes.Status409Conflict, result),
                _ => StatusCode(StatusCodes.Status404NotFound, result)
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Soft-delete a form entry (<c>is_deleted = true</c>). The row is kept; get/list omit it.
    /// </summary>
    [HttpDelete("{id}/entry/{entryId:guid}")]
    [ProducesResponseType(typeof(FormEntryDeleteResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> DeleteEntry(string id, Guid entryId, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(id) || entryId == Guid.Empty)
            return NotFound();

        try
        {
            if (await DenyUnlessAsync(id, a => a.CanAddEntries, CannotChangeEntriesMessage, cancellationToken) is { } denied)
                return denied;
            var result = await _formEntryService.DeleteEntryAsync(id, entryId, cancellationToken);
            return result.Status switch
            {
                FormEntryDeleteStatus.Deleted => Ok(result),
                _ => NotFound(new { error = result.Message })
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Permanently delete a form entry that is already in the Trash. Admin only.
    /// Returns 409 while a workflow record still points at the entry.
    /// </summary>
    [HttpDelete("{id}/entry/{entryId:guid}/permanent")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(FormEntryPermanentDeleteResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> PermanentlyDeleteEntry(string id, Guid entryId, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(id) || entryId == Guid.Empty)
            return NotFound();

        try
        {
            if (await DenyUnlessAsync(id, a => a.CanAddEntries, CannotChangeEntriesMessage, cancellationToken) is { } denied)
                return denied;
            var result = await _formEntryService.PermanentlyDeleteEntryAsync(id, entryId, cancellationToken);
            return result.Status switch
            {
                FormEntryPermanentDeleteStatus.Deleted => Ok(result),
                FormEntryPermanentDeleteStatus.InUse => Conflict(new { error = result.Message }),
                _ => NotFound(new { error = result.Message })
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Restore a soft-deleted form entry (<c>is_deleted = false</c>).</summary>
    [HttpPost("{id}/entry/{entryId:guid}/restore")]
    [ProducesResponseType(typeof(FormEntryRestoreResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> RestoreEntry(string id, Guid entryId, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(id) || entryId == Guid.Empty)
            return NotFound();

        try
        {
            if (await DenyUnlessAsync(id, a => a.CanAddEntries, CannotChangeEntriesMessage, cancellationToken) is { } denied)
                return denied;
            var result = await _formEntryService.RestoreEntryAsync(id, entryId, cancellationToken);
            return result.Status switch
            {
                FormEntryRestoreStatus.Restored => Ok(result),
                _ => NotFound(new { error = result.Message })
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Form entry schema: all wFormControl rows for this formId (jsonId, name, type, parentId, etc.).
    /// </summary>
    [HttpGet("{id}/entry/controls")]
    [HttpGet("{id}/controls")]
    [ProducesResponseType(typeof(FormControlsResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> GetFormControls(string id, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(id))
            return NotFound();

        try
        {
            var result = await _formService.GetControlsAsync(id, cancellationToken);
            if (result == null)
                return NotFound();

            return Ok(result);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// List all form entries for a form (v5 POST /api/form/{id}/entry/all).
    /// Pass <paramref name="id"/> (formId) to get entry rows from dbo.ezfb_{form}_items.
    /// </summary>
    [HttpPost("{id}/entry/all")]
    [ProducesResponseType(typeof(FormEntryAllResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> ListEntries(
        string id,
        [FromBody] FormEntryAllRequest? request,
        CancellationToken cancellationToken)
    {
        if (IsExternalUser())
            return Forbid();
        if (string.IsNullOrWhiteSpace(id))
            return NotFound();

        try
        {
            var result = await _formEntryService.ListEntriesAsync(
                id,
                request ?? new FormEntryAllRequest(),
                cancellationToken);
            if (result.Status != FormEntryGetStatus.Found)
                return NotFound();

            return await OkLimitedAsync(id, result, cancellationToken);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Simple list of form entries by formId (GET shortcut for entry/all).</summary>
    [HttpGet("{id}/entry/all")]
    [ProducesResponseType(typeof(FormEntryAllResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> ListEntriesGet(
        string id,
        [FromQuery] int currentPage = 1,
        [FromQuery] int itemsPerPage = 20,
        [FromQuery] bool includeFormJson = true,
        CancellationToken cancellationToken = default)
    {
        if (IsExternalUser())
            return Forbid();
        if (string.IsNullOrWhiteSpace(id))
            return NotFound();

        try
        {
            var result = await _formEntryService.ListEntriesAsync(
                id,
                new FormEntryAllRequest(
                    CurrentPage: currentPage,
                    ItemsPerPage: itemsPerPage,
                    IncludeFormJson: includeFormJson),
                cancellationToken);
            if (result.Status != FormEntryGetStatus.Found)
                return NotFound();

            return await OkLimitedAsync(id, result, cancellationToken);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Load by column instead of item_id. Target column is <c>columnName</c> and/or <c>columnId</c>
    /// (physical ezfb column, control label, stored columnName, or jsonId).
    /// Omit <c>columnValue</c> to get distinct non-empty values (<c>values</c>); supply it to get
    /// matching entry rows (<c>entries</c>). Optional <c>filters</c> AND-narrow either result
    /// (each filter also accepts name or id).
    /// </summary>
    [HttpPost("{id}/entry/by-column")]
    [ProducesResponseType(typeof(FormEntryByColumnResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> GetEntriesByColumn(
        string id,
        [FromBody] FormEntryByColumnRequest request,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(id))
            return NotFound();

        // Portal visitors: only the master columns a portal workflow's form uses (never passwords),
        // for the target column and every filter; rows come back with only those columns.
        // The same goes for people who fill in a form that reads a table they have no rights on.
        var (limited, portalScope) = await GetLimitAsync(id, cancellationToken);
        if (limited)
        {
            var keys = new List<string?> { request.ColumnName, request.ColumnId }
                .Concat((request.Filters ?? []).SelectMany(f => new[] { f.ColumnName, f.ColumnId }))
                .Where(k => !string.IsNullOrWhiteSpace(k))
                .ToList();
            if (portalScope == null || keys.Count == 0 || !keys.All(portalScope.Allows))
                return Forbid();

            // The portal signs in with this master form: the visitor only sees their own rows.
            if (portalScope.OwnerColumn != null)
            {
                var email = User.FindFirstValue("email")
                    ?? User.FindFirstValue(ClaimTypes.Email)
                    ?? User.FindFirstValue(JwtRegisteredClaimNames.Email);
                if (string.IsNullOrWhiteSpace(email))
                    return Forbid();
                request = request with
                {
                    Filters = (request.Filters ?? [])
                        .Append(new FormEntryColumnFilter(ColumnName: portalScope.OwnerColumn, ColumnValue: email.Trim()))
                        .ToList()
                };
            }
        }

        try
        {
            var result = await _formEntryService.GetEntriesByColumnAsync(
                id,
                request.ColumnName,
                request.ColumnValue,
                request.Filters,
                request.ColumnId,
                cancellationToken);

            if (portalScope != null && result.Status == FormEntryByColumnStatus.Found)
            {
                if (!string.IsNullOrWhiteSpace(result.ResolvedColumn)
                    && !portalScope.AllowedColumns.Contains(result.ResolvedColumn))
                    return Forbid();
                if (result.Entries != null)
                    result = result with { Entries = portalScope.Trim(result.Entries) };
            }

            return result.Status switch
            {
                FormEntryByColumnStatus.Found => Ok(result),
                FormEntryByColumnStatus.InvalidRequest => BadRequest(new { error = result.Message }),
                _ => NotFound(new { error = result.Message })
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Update the single form entry matching an arbitrary column value (v5 master-form-by-column
    /// parity). Fails with 400 when zero or more than one entry matches the given value, so an
    /// ambiguous lookup never silently updates the wrong (or several) records.
    /// </summary>
    [HttpPut("{id}/entry/by-column")]
    [ProducesResponseType(typeof(FormEntryByColumnResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> UpdateEntriesByColumn(
        string id,
        [FromBody] FormEntryByColumnRequest request,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(id))
            return NotFound();

        try
        {
            if (await DenyUnlessAsync(id, a => a.CanAddEntries, CannotChangeEntriesMessage, cancellationToken) is { } denied)
                return denied;
            var result = await _formEntryService.UpdateEntriesByColumnAsync(
                id,
                request.ColumnName ?? string.Empty,
                request.ColumnValue ?? string.Empty,
                new FormEntryUpsertRequest { Fields = request.Fields },
                cancellationToken);
            if (result.Status == FormEntryByColumnStatus.Found)
                await RefreshOpenRequestsAsync(id, cancellationToken);

            return result.Status switch
            {
                FormEntryByColumnStatus.Found => Ok(result),
                FormEntryByColumnStatus.InvalidRequest => BadRequest(new { error = result.Message }),
                _ => NotFound(new { error = result.Message })
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Master-form insert/update by column names and values (label, jsonId, or physical column).
    /// With <c>matchColumn</c> / <c>matchFilters</c>: update the matching row, or insert when none
    /// matches. Without a match key: always insert. Returns the saved entry row.
    /// </summary>
    [HttpPost("{id}/entry/upsert")]
    [ProducesResponseType(typeof(FormEntryByColumnResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> UpsertEntryByColumns(
        string id,
        [FromBody] FormEntryUpsertByColumnsRequest request,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(id))
            return NotFound();

        try
        {
            if (await DenyUnlessAsync(id, a => a.CanAddEntries, CannotChangeEntriesMessage, cancellationToken) is { } denied)
                return denied;
            var result = await _formEntryService.UpsertEntryByColumnsAsync(id, request, cancellationToken);
            if (result.Status == FormEntryByColumnStatus.Found)
                await RefreshOpenRequestsAsync(id, cancellationToken);
            return result.Status switch
            {
                FormEntryByColumnStatus.Found => Ok(result),
                FormEntryByColumnStatus.InvalidRequest => BadRequest(new { error = result.Message }),
                _ => NotFound(new { error = result.Message })
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Get form entry by itemId (v5 GET /api/form/{id}/entry/{entryId}).</summary>
    [HttpGet("{id}/entry/{entryId:guid}")]
    [ProducesResponseType(typeof(IReadOnlyList<Dictionary<string, object?>>), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> GetEntry(string id, Guid entryId, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(id) || entryId == Guid.Empty)
            return NotFound();

        try
        {
            var result = await _formEntryService.GetEntriesAsync(
                id,
                entryId.ToString("D"),
                cancellationToken);
            if (result.Status != FormEntryGetStatus.Found || result.Entries == null || result.Entries.Count == 0)
                return NotFound();

            return Ok(result.Entries);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// The current user's access to a form. For Master forms <c>role</c> is owner (creator), coordinator,
    /// editor (Editable Users), viewer (View Only) or none; it is null for other form types.
    /// </summary>
    [HttpGet("{id}/access")]
    [ProducesResponseType(typeof(FormAccessResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetAccess(string id, CancellationToken cancellationToken)
    {
        try
        {
            var access = await _formService.GetAccessAsync(id, GetCurrentUserId(), cancellationToken);
            if (access == null)
                return NotFound();
            return Ok(new FormAccessResponse(
                access.FormId,
                access.Type,
                access.Role,
                access.CanEditForm,
                access.CanAddEntries,
                access.CanViewEntries));
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Get a form by id with designer JSON (<c>formJson</c>) from blob/file storage.</summary>
    [HttpGet("{id}")]
    [ProducesResponseType(typeof(FormByIdResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetById(string id, CancellationToken cancellationToken)
    {
        try
        {
            var result = await _formService.GetByIdAsync(id, cancellationToken);
            if (result == null)
                return NotFound();
            if (SlaDataTable.TryParse(id, out _))
            {
                var (limited, scope) = await GetLimitAsync(id, cancellationToken);
                return !limited ? Ok(result) : scope == null ? Forbid() : Ok(result with { FormJson = scope.TrimFields(result.FormJson) });
            }

            if (await _formJsonStorage.GetFormJsonAsync(result.Id, cancellationToken) is { } stored)
            {
                result = result with { Etag = FormDesignDocument.Etag(stored) };
                Response.Headers.ETag = $"\"{result.Etag}\"";
            }

            return Ok(result);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    private const string CannotEditFormMessage = "You don't have permission to edit this form.";
    private const string CannotChangeEntriesMessage = "You don't have permission to add or change entries in this form.";

    /// <summary>
    /// Master-form access check (creator / Coordinators / Editable Users / View Only).
    /// Returns a 403 result when the user lacks the right, or null to continue.
    /// Unknown form ids continue so the service returns its usual 404.
    /// </summary>
    private async Task<IActionResult?> DenyUnlessAsync(
        string formId,
        Func<FormAccessResult, bool> isAllowed,
        string message,
        CancellationToken cancellationToken)
    {
        var access = await _formService.GetAccessAsync(formId, GetCurrentUserId(), cancellationToken);
        if (access == null || isAllowed(access))
            return null;
        return StatusCode(StatusCodes.Status403Forbidden, new { error = message });
    }

    /// <summary>
    /// Which columns of a master form or table the caller may read. Not limited: everything. Limited without a scope: nothing.
    /// </summary>
    private async Task<(bool Limited, PortalMasterLookupScope? Scope)> GetLimitAsync(string id, CancellationToken cancellationToken)
    {
        if (IsExternalUser())
            return (true, await _portalMasterLookup.GetScopeAsync(id, cancellationToken));
        if (!SlaDataTable.TryParse(id, out var tableId)
            || await _tableAccess.LimitAsync(tableId, cancellationToken) is not { } columns)
            return (false, null);
        var fields = await _formEntryService.GetFieldLabelsAsync(id, cancellationToken);
        return (true, PortalMasterLookupScope.ForColumns(fields, columns));
    }

    private async Task<IActionResult> OkLimitedAsync(string id, FormEntryAllResult result, CancellationToken cancellationToken)
    {
        var (limited, scope) = await GetLimitAsync(id, cancellationToken);
        if (!limited)
            return Ok(result);
        return scope == null ? Forbid() : Ok(result with { Entries = scope.Trim(result.Entries ?? []) });
    }

    private Guid? GetCurrentUserId()
    {
        var sub = User.FindFirstValue(ClaimTypes.NameIdentifier)
            ?? User.FindFirstValue("sub")
            ?? User.FindFirstValue("userId");
        return Guid.TryParse(sub, out var id) ? id : null;
    }

    /// <summary>Portal/share guests (ExternalUser) must not bulk-read other people's form data (e.g. master-form passwords).</summary>
    private bool IsExternalUser() =>
        User.Claims.Any(c =>
            (c.Type == ClaimTypes.Role || c.Type == "role") &&
            string.Equals(c.Value, "ExternalUser", StringComparison.OrdinalIgnoreCase));

    private bool IsCurrentUserAdmin() =>
        User.Claims.Any(c =>
            (c.Type == ClaimTypes.Role || c.Type == "role") &&
            (string.Equals(c.Value, "Admin", StringComparison.OrdinalIgnoreCase) ||
             string.Equals(c.Value, "Administrator", StringComparison.OrdinalIgnoreCase)));
}

/// <summary>
/// Body for POST/PUT /api/form/{id}/entry/by-column.
/// Target column: <see cref="ColumnName"/> and/or <see cref="ColumnId"/> (ezfb column, label, or jsonId).
/// POST: omit <see cref="ColumnValue"/> for distinct <c>values</c>; optional <see cref="Filters"/>
/// AND-narrow those values (or entries when <see cref="ColumnValue"/> is set).
/// </summary>
public sealed record FormEntryByColumnRequest(
    string? ColumnName = null,
    string? ColumnValue = null,
    string? ColumnId = null,
    IReadOnlyList<FormEntryColumnFilter>? Filters = null,
    Dictionary<string, JsonElement>? Fields = null);

public sealed record FormAccessResponse(
    string FormId,
    string? Type,
    string? Role,
    bool CanEditForm,
    bool CanAddEntries,
    bool CanViewEntries);

public sealed record FormMasterFileUploadResponse(
    int MasterFileProcessId,
    string FilePath,
    int? NotificationId,
    string? HangfireJobId,
    /// <summary>Exact JSON body Hangfire POSTs to Python <c>ezDataImport</c>.</summary>
    object? PythonInput = null);
