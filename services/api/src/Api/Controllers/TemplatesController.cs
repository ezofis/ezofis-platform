using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.Templates;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Design;
using SaaSApp.Api.Helpers;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Application.Forms.Design;
using SaaSApp.Workflow.Application.Workflows.AgentUse;
using SaaSApp.Workflow.Infrastructure.Persistence;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// System templates for Workflows, Agents, Folders, Forms and Tables. Both routes need the caller's create permission for the
/// module (403 otherwise). Using a template makes a new, editable copy; the template itself never changes.
/// Agents are copied through the Agent Builder's own create endpoint, which enforces the same permission.
/// </summary>
[ApiController]
[Route("api/templates")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class TemplatesController : ControllerBase
{
    private const int CopyAttempts = 6;

    private readonly ITemplateCreateAccess _access;
    private readonly ITenantProvider _tenantProvider;
    private readonly IWorkflowDesignService _workflows;
    private readonly IFormDesignService _forms;
    private readonly IDataTableService _tables;
    private readonly IStaticRepositoryProvisioner _folders;
    private readonly ISystemTemplateStore _store;
    private readonly IWorkflowJsonStorageService _workflowJson;
    private readonly IFormJsonStorageService _formJson;
    private readonly IFormService _formService;
    private readonly IAgentUseWorkflowStore _workflowStore;
    private readonly WorkflowDbContext _workflowDb;

    public TemplatesController(
        ITemplateCreateAccess access,
        ITenantProvider tenantProvider,
        IWorkflowDesignService workflows,
        IFormDesignService forms,
        IDataTableService tables,
        IStaticRepositoryProvisioner folders,
        ISystemTemplateStore store,
        IWorkflowJsonStorageService workflowJson,
        IFormJsonStorageService formJson,
        IFormService formService,
        IAgentUseWorkflowStore workflowStore,
        WorkflowDbContext workflowDb)
    {
        _access = access;
        _tenantProvider = tenantProvider;
        _workflows = workflows;
        _forms = forms;
        _tables = tables;
        _folders = folders;
        _store = store;
        _workflowJson = workflowJson;
        _formJson = formJson;
        _formService = formService;
        _workflowStore = workflowStore;
        _workflowDb = workflowDb;
    }

    /// <summary>The module's six templates.</summary>
    [HttpGet("{module}")]
    [ProducesResponseType(typeof(IReadOnlyList<SystemTemplate>), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<IActionResult> List(string module, CancellationToken cancellationToken)
    {
        if (!TemplateModules.IsKnown(module))
            return NotFound(new { error = "Unknown module." });
        if (!await _access.CanCreateAsync(module, User, cancellationToken))
            return Forbidden();
        return Ok(await CardsAsync(module, cancellationToken));
    }

    /// <summary>Makes an editable copy of a template and returns its id.</summary>
    [HttpPost("{module}/{id}/use")]
    [ProducesResponseType(typeof(UseTemplateResult), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<IActionResult> Use(string module, string id, [FromBody] UseTemplateRequest? body, CancellationToken cancellationToken)
    {
        var chosen = body?.Name?.Trim();
        _agentSlugs = body?.Agents;
        _itemNames = body?.Names;
        _chosenName = string.IsNullOrEmpty(chosen) ? null : (chosen.Length > 120 ? chosen[..120] : chosen);
        if (!TemplateModules.IsKnown(module))
            return NotFound(new { error = "Unknown module." });
        if (!await _access.CanCreateAsync(module, User, cancellationToken))
            return Forbidden();
        var row = await FindRowAsync(module, id, cancellationToken);
        var template = row != null ? SystemTemplateStore.ToCard(row) : null;
        if (template == null)
            return NotFound(new { error = "Template not found." });

        try
        {
            var copy = module.ToLowerInvariant() switch
            {
                TemplateModules.Workflows => await CopyWorkflowAsync(template, cancellationToken),
                TemplateModules.Forms => await CopyFormAsync(template, cancellationToken),
                TemplateModules.Tables => await CopyTableAsync(template, row, cancellationToken),
                TemplateModules.Folders => await CopyFolderAsync(template, row, cancellationToken),
                _ => throw new NotSupportedException("Agents are created with the Agent Builder (POST api/agent-builder/agents)."),
            };
            if (row != null)
                copy = await ApplyDefinitionAsync(module, row, copy, cancellationToken);
            if (_connectionsCleared > 0)
            {
                var connect = $"{_connectionsCleared} field(s) loaded options from the template author's connection. Open the form and choose your own connection for them.";
                copy = copy with { Note = string.IsNullOrEmpty(copy.Note) ? connect : $"{copy.Note} {connect}" };
            }
            return StatusCode(StatusCodes.Status201Created, copy);
        }
        catch (TemplateCopyException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (NotSupportedException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    private async Task<UseTemplateResult> CopyWorkflowAsync(SystemTemplate t, CancellationToken ct)
    {
        var userId = UserId() ?? throw new TemplateCopyException("User id is required.");
        var description = string.IsNullOrWhiteSpace(t.Strip) ? t.Description : $"{t.Description}\n\nSuggested flow: {t.Strip}";
        for (var n = 1; n <= CopyAttempts; n++)
        {
            var result = await _workflows.NewAsync(new DesignNewWorkflowRequest(CopyName(t.Title, n), description, new DesignStart("manual")), userId, ct);
            if (result.Ok)
                return new UseTemplateResult(result.Body["workflow_id"]?.ToString() ?? throw new TemplateCopyException("The workflow was not created."));
            if (result.Status != StatusCodes.Status409Conflict)
                throw new TemplateCopyException(result.Body["error"]?.ToString() ?? "The workflow was not created.");
        }
        throw new TemplateCopyException("Too many copies of this template already exist. Rename one and try again.");
    }

    private async Task<UseTemplateResult> CopyFormAsync(SystemTemplate t, CancellationToken ct)
    {
        for (var n = 1; n <= CopyAttempts; n++)
        {
            try
            {
                var copyName = CopyName(t.Title, n);
                var created = await _forms.CreateAsync(new FormDesignCreateRequest(copyName, t.Description), ct);
                _copyName = copyName;
                return new UseTemplateResult(created["form_id"]?.ToString() ?? throw new TemplateCopyException("The form was not created."));
            }
            catch (FormDesignException ex) when (ex.Status == StatusCodes.Status409Conflict)
            {
            }
            catch (FormDesignException ex)
            {
                throw new TemplateCopyException(ex.Message);
            }
        }
        throw new TemplateCopyException("Too many copies of this template already exist. Rename one and try again.");
    }

    private async Task<UseTemplateResult> CopyTableAsync(SystemTemplate t, SystemTemplateRow? row, CancellationToken ct)
    {
        var tenantId = _tenantProvider.GetTenantId() ?? throw new TemplateCopyException("X-Tenant-Id header is required.");
        var caller = new DataTableCaller(UserId() ?? throw new TemplateCopyException("User id is required."), false);
        var labels = (t.Strip ?? "").Split('·', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        var columns = SavedColumns(row) ?? labels
            .Select(l => new DataTableColumnDto(Regex.Replace(l.ToLowerInvariant(), @"[^a-z0-9]+", "_").Trim('_'), l, "TEXT", false))
            .ToList();
        var source = new DataTableSourceDto(DataTableSourceTypes.Manual, null, null, null, null, 0);
        for (var n = 1; n <= CopyAttempts; n++)
        {
            try
            {
                var created = await _tables.CreateAsync(
                    tenantId, caller, new DataTableUpsertDto(CopyName(t.Title, n), t.Description, columns, source, []), ct);
                return new UseTemplateResult(created.Id.ToString("D"));
            }
            catch (ArgumentException ex) when (ex.Message.Contains("exist", StringComparison.OrdinalIgnoreCase))
            {
            }
            catch (ArgumentException ex)
            {
                throw new TemplateCopyException(ex.Message);
            }
        }
        throw new TemplateCopyException("Too many copies of this template already exist. Rename one and try again.");
    }

    private async Task<UseTemplateResult> CopyFolderAsync(SystemTemplate t, SystemTemplateRow? row, CancellationToken ct)
    {
        var tenantId = _tenantProvider.GetTenantId() ?? throw new TemplateCopyException("X-Tenant-Id header is required.");
        var description = string.IsNullOrWhiteSpace(t.Strip) ? t.Description : $"{t.Description}\n\nStructure: {t.Strip}";
        for (var n = 1; n <= CopyAttempts; n++)
        {
            try
            {
                var created = await _folders.CreateRepositoryAsync(new CreateRepositoryRequest(CopyName(t.Title, n), description, StorageProviderCode: "EZOFIS", Fields: SavedFields(row)), tenantId, UserId(), ct);
                return new UseTemplateResult(created.RepositoryId.ToString("D"));
            }
            catch (Npgsql.PostgresException ex) when (ex is { SqlState: Npgsql.PostgresErrorCodes.UniqueViolation, ConstraintName: "UX_Repositories_TenantId_Name" })
            {
            }
            catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
            {
                throw new TemplateCopyException(ex.Message);
            }
        }
        throw new TemplateCopyException("Too many copies of this template already exist. Rename one and try again.");
    }

    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    /// <summary>The columns of the table the template was made from, or null when the template has no saved design.</summary>
    private static List<DataTableColumnDto>? SavedColumns(SystemTemplateRow? row)
    {
        if (row == null || SystemTemplateStore.Definition(row)?["json"]?["columns"] is not JsonArray list || list.Count == 0)
            return null;
        try { return list.Deserialize<List<DataTableColumnDto>>(Web); }
        catch (JsonException) { return null; }
    }

    /// <summary>The fields of the folder the template was made from (new ids are made for the copy), or null.</summary>
    private static List<RepositoryFieldDefinitionDto>? SavedFields(SystemTemplateRow? row)
    {
        if (row == null || SystemTemplateStore.Definition(row)?["json"]?["fields"] is not JsonArray list || list.Count == 0)
            return null;
        try
        {
            return list.Deserialize<List<RepositoryFieldDefinitionDto>>(Web)?.Select(f => f with { Id = null }).ToList();
        }
        catch (JsonException) { return null; }
    }

    /// <summary>What "Use template" will create, read from the saved design: the item itself, then the agents, start form and start folder it brings.</summary>
    [HttpGet("{module}/{id}/plan")]
    public async Task<IActionResult> Plan(string module, string id, CancellationToken cancellationToken)
    {
        if (!TemplateModules.IsKnown(module))
            return NotFound(new { error = "Unknown module." });
        if (!await _access.CanCreateAsync(module, User, cancellationToken))
            return Forbidden();
        var row = await FindRowAsync(module, id, cancellationToken);
        var template = row != null ? SystemTemplateStore.ToCard(row) : null;
        if (template == null)
            return NotFound(new { error = "Template not found." });

        var items = new List<PlanItem> { new("main", module.ToLowerInvariant().TrimEnd('s'), template.Title) };
        if (string.Equals(module, TemplateModules.Workflows, StringComparison.OrdinalIgnoreCase)
            && row != null && SystemTemplateStore.Definition(row)?["linked"] is JsonObject linked)
        {
            if (linked["form"] is not null)
                items.Add(new("form", "form", template.Title));
            if (linked["folder"] is not null)
                items.Add(new("folder", "folder", template.Title));
            foreach (var (slug, node) in linked["agents"] as JsonObject ?? [])
            {
                var def = node is JsonValue v && v.TryGetValue<string>(out var raw) ? JsonNode.Parse(raw) : node;
                items.Add(new($"agent:{slug}", "agent", def?["name"]?.GetValue<string>() ?? slug));
            }
        }
        // Without a saved design the copy is an empty item; the web app says so before it is made.
        var hasDesign = row != null && SystemTemplateStore.Definition(row)?["json"] is not null;
        return Ok(new { items, hasDesign });
    }

    /// <summary>The agents a workflow template's steps run, as saved with the template, so the web app can import a copy of each before the workflow is made.</summary>
    [HttpGet("workflows/{id}/agents")]
    public async Task<IActionResult> WorkflowAgents(string id, CancellationToken cancellationToken)
    {
        if (!await _access.CanCreateAsync(TemplateModules.Workflows, User, cancellationToken))
            return Forbidden();
        var row = await FindRowAsync(TemplateModules.Workflows, id, cancellationToken);
        var agents = row is null ? null : SystemTemplateStore.Definition(row)?["linked"]?["agents"] as JsonObject;
        return Ok(new { agents = (agents ?? []).Select(a => new { slug = a.Key, definition = a.Value }).ToList() });
    }

    /// <summary>The agent definition the template was made from (the Agent Builder's own export), so the web app can import it as the customer's copy.</summary>
    [HttpGet("agents/{id}/definition")]
    public async Task<IActionResult> AgentDefinition(string id, CancellationToken cancellationToken)
    {
        if (!await _access.CanCreateAsync(TemplateModules.Agents, User, cancellationToken))
            return Forbidden();
        var row = await FindRowAsync(TemplateModules.Agents, id, cancellationToken);
        if (row == null || SystemTemplateStore.Definition(row)?["json"] is not { } json)
            return NotFound(new { error = "This template has no saved design." });
        return Ok(new { definition = json });
    }

    // The templates come from catalog.system_templates; the built-in list answers when the catalog cannot be read.
    private async Task<IReadOnlyList<SystemTemplate>> CardsAsync(string module, CancellationToken ct)
    {
        try
        {
            // The catalog table is the only source; the store fills a new, empty one with the built-in cards.
            var rows = await _store.ListAsync(module, false, ct);
            return rows.Select(SystemTemplateStore.ToCard).ToList();
        }
        catch (Exception) when (!ct.IsCancellationRequested)
        {
        }
        return SystemTemplateCatalog.ForModule(module);
    }

    private async Task<SystemTemplateRow?> FindRowAsync(string module, string id, CancellationToken ct)
    {
        try
        {
            var row = await _store.GetAsync(module, id, ct);
            return row is { IsActive: true } ? row : null;
        }
        catch (Exception) when (!ct.IsCancellationRequested)
        {
            return null;
        }
    }

    /// <summary>
    /// Puts the template's saved design into the new copy. A definition is <c>{ sourceId, name, json }</c>: the builder's JSON as saved when
    /// the template was made. The new copy's id and name replace the source's, so the copy is its own item. No definition: the copy stays the empty shell.
    /// </summary>
    /// <summary>Puts the saved design into the copy. Workflows and forms go live when the design allows it; otherwise they stay drafts and the answer says why.</summary>
    private async Task<UseTemplateResult> ApplyDefinitionAsync(string module, SystemTemplateRow row, UseTemplateResult copy, CancellationToken ct)
    {
        if (SystemTemplateStore.Definition(row) is not JsonObject def || def["json"] is not { } body)
            return copy;
        var newId = copy.Id;
        var text = body is JsonValue v && v.TryGetValue<string>(out var raw) ? raw : body.ToJsonString();
        var source = def["sourceId"]?.GetValue<string>();
        if (!string.IsNullOrEmpty(source))
            text = text.Replace(source, newId, StringComparison.OrdinalIgnoreCase);
        switch (module.ToLowerInvariant())
        {
            case TemplateModules.Workflows when Guid.TryParse(newId, out var workflowId):
                foreach (var (oldSlug, newSlug) in _agentSlugs ?? [])
                    text = text.Replace($"\"{oldSlug}\"", $"\"{newSlug}\"", StringComparison.Ordinal);
                text = await LinkStartAsync(def, text, workflowId, ct);
                text = ClearForeignConnectors(text);
                await _workflowJson.SaveWorkflowJsonAsync(workflowId, text, ct);
                return await PublishWorkflowAsync(workflowId, copy, ct);
            case TemplateModules.Forms:
                return await PublishFormAsync(newId, text, copy, ct);
            default:
                return copy;
        }
    }

    /// <summary>
    /// Mailbox and master-data connectors belong to the tenant that built the template, so a copy must not name them
    /// (saving it would fail with "connector not found"). They are cleared; the user connects their own.
    /// </summary>
    private static string ClearForeignConnectors(string text)
    {
        if (JsonNode.Parse(text) is not JsonObject root)
            return text;
        static JsonObject? Child(JsonNode? node, string name) =>
            (node as JsonObject)?.FirstOrDefault(p => string.Equals(p.Key, name, StringComparison.OrdinalIgnoreCase)).Value as JsonObject;
        static void Clear(JsonObject? obj, params string[] names)
        {
            if (obj is null)
                return;
            foreach (var key in obj.Select(p => p.Key).Where(k => names.Contains(k, StringComparer.OrdinalIgnoreCase)).ToList())
                obj[key] = null;
        }
        foreach (var block in (root["blocks"] as JsonArray)?.OfType<JsonObject>() ?? [])
        {
            var settings = Child(block, "settings");
            Clear(Child(settings, "mailInitiate"), "connectorId");
            Clear(Child(settings, "poMaster"), "masterConnectorId");
        }
        Clear(Child(root, "settings") is { } rs ? Child(rs, "poMaster") : null, "masterConnectorId");
        Clear(root, "emailConnectorId");
        return root.ToJsonString();
    }

    /// <summary>
    /// A workflow that starts from a form or a folder gets its own form and folder, named like the workflow, built from the designs saved
    /// with the template. Without a saved design the link is cleared, so the copy never points at the template author's items.
    /// </summary>
    private async Task<string> LinkStartAsync(JsonObject def, string text, Guid workflowId, CancellationToken ct)
    {
        if (JsonNode.Parse(text) is not JsonObject root || root["settings"]?["general"]?["initiateUsing"] is not JsonObject start)
            return text;
        var name = (await _workflowStore.GetWorkflowAsync(workflowId, ct))?.Name;
        if (string.IsNullOrWhiteSpace(name))
            return text;
        var linked = def["linked"] as JsonObject;
        var hasForm = !string.IsNullOrWhiteSpace(start["formId"]?.ToString());
        var hasFolder = !string.IsNullOrWhiteSpace(start["repositoryId"]?.ToString());

        if (hasForm)
        {
            start["formId"] = null;
            if (linked?["form"] is { } formDesign)
            {
                for (var n = 1; n <= CopyAttempts && start["formId"] is null; n++)
                {
                    var formBase = ItemName("form", name);
                    var formName = n == 1 ? formBase : $"{formBase} ({n})";
                    try
                    {
                        var madeForm = await _forms.CreateAsync(new FormDesignCreateRequest(formName, (string?)null), ct);
                        _copyName = formName;
                        var id = madeForm["form_id"]?.ToString() ?? throw new TemplateCopyException("The form was not created.");
                        var raw = formDesign is JsonValue fv && fv.TryGetValue<string>(out var fs) ? fs : formDesign.ToJsonString();
                        await PublishFormAsync(id, raw, new UseTemplateResult(id), ct);
                        start["formId"] = id;
                    }
                    catch (ArgumentException ex) when (ex.Message.Contains("exist", StringComparison.OrdinalIgnoreCase))
                    {
                    }
                }
            }
        }

        if (hasFolder)
        {
            start["repositoryId"] = null;
            var tenantId = _tenantProvider.GetTenantId();
            if (linked?["folder"] is { } folderDesign && tenantId is not null)
            {
                var fields = folderDesign["fields"] is JsonArray list && list.Count > 0
                    ? list.Deserialize<List<RepositoryFieldDefinitionDto>>(Web)?.Select(f => f with { Id = null }).ToList()
                    : null;
                for (var n = 1; n <= CopyAttempts && start["repositoryId"] is null; n++)
                {
                    try
                    {
                        var created = await _folders.CreateRepositoryAsync(
                            new CreateRepositoryRequest(n == 1 ? ItemName("folder", name) : $"{ItemName("folder", name)} ({n})", null, StorageProviderCode: "EZOFIS", Fields: fields), tenantId.Value, UserId(), ct);
                        start["repositoryId"] = created.RepositoryId.ToString("D");
                    }
                    catch (Npgsql.PostgresException ex) when (ex is { SqlState: Npgsql.PostgresErrorCodes.UniqueViolation, ConstraintName: "UX_Repositories_TenantId_Name" })
                    {
                    }
                }
            }
        }
        return root.ToJsonString();
    }

    /// <summary>Gives every step nobody is assigned to the person using the template, checks the design and publishes.</summary>
    private async Task<UseTemplateResult> PublishWorkflowAsync(Guid workflowId, UseTemplateResult copy, CancellationToken ct)
    {
        var userId = UserId();
        for (var pass = 0; pass < 2; pass++)
        {
            var read = await _workflows.GetAsync(workflowId, ct);
            if (!read.Ok)
                return copy with { Published = false, Note = "The workflow was created as a draft." };
            var open = (read.Body["issues"] as JsonArray ?? [])
                .OfType<JsonObject>()
                .Where(i => i["code"]?.GetValue<string>() == "no_assignees" && i["step_id"]?.GetValue<string>() is { Length: > 0 })
                .Select(i => i["step_id"]!.GetValue<string>())
                .Distinct()
                .ToList();
            if (open.Count == 0)
                break;
            if (userId is null)
                return copy with { Published = false, Note = "Nobody is assigned to some steps, so the workflow was created as a draft." };
            foreach (var step in open)
                await _workflows.SetAssigneesAsync(workflowId, null, step, new DesignAssigneesRequest([new DesignAssignee("user", userId.Value.ToString("D"))]), ct);
        }
        var refused = await _workflows.CheckPublishAsync(workflowId, null, ct);
        if (refused is not null)
            return copy with { Published = false, Note = refused.Body["message"]?.GetValue<string>() ?? "The workflow has problems to fix before it is published." };
        // Saved as published through the editor's own update, which also makes the workflow's tables.
        var record = await _workflowStore.GetWorkflowAsync(workflowId, ct);
        if (record?.Json is null || JsonNode.Parse(record.Json) is not JsonObject root)
            return copy with { Published = false, Note = "The workflow was created as a draft." };
        if (root["settings"] is not JsonObject settings)
            root["settings"] = settings = new JsonObject();
        if (settings["publish"] is not JsonObject publish)
            settings["publish"] = publish = new JsonObject();
        publish["publishOption"] = "PUBLISHED";
        // The design's own name must be the copy's, or the editor's update reports a name clash and publishes nothing.
        if (settings["general"] is not JsonObject general)
            settings["general"] = general = new JsonObject();
        general["name"] = record.Name;
        // The steps above left the workflow tracked; the editor's update loads it afresh.
        _workflowDb.ChangeTracker.Clear();
        return await _workflowStore.UpdateWorkflowAsync(workflowId, root, ct)
            ? copy with { Published = true }
            : copy with { Published = false, Note = "The workflow was created as a draft." };
    }

    /// <summary>Saves the design as a published form, which also builds its entry table; a draft when that is not possible.</summary>
    private async Task<UseTemplateResult> PublishFormAsync(string formId, string json, UseTemplateResult copy, CancellationToken ct)
    {
        json = ClearLookupConnections(json);
        try
        {
            if (JsonNode.Parse(NameTheForm(json)) is JsonObject root)
            {
                if (root["settings"] is not JsonObject settings)
                    root["settings"] = settings = new JsonObject();
                if (settings["publish"] is not JsonObject publish)
                    settings["publish"] = publish = new JsonObject();
                publish["publishOption"] = "PUBLISHED";
                var live = root.ToJsonString();
                using var document = JsonDocument.Parse(live);
                var dto = FormJsonBodyHelper.NormalizeForCreate(document.RootElement);
                var saved = await _formService.UpdateFormAsync(formId, dto, live, ct);
                if (saved.Status == FormUpdateStatus.Updated)
                    return copy with { Published = true };
            }
        }
        catch (Exception ex) when (ex is InvalidOperationException or JsonException)
        {
        }
        await _formJson.SaveFormJsonAsync(formId, NameTheForm(json), ct);
        return copy with { Published = false, Note = "The form was created as a draft." };
    }

    // Fields in the copy whose outside-data connection was cleared; the user must pick their own.
    private int _connectionsCleared;

    /// <summary>
    /// A field's outside data lookup names a connection that belongs to the tenant that built the template, so the copy must not keep it.
    /// The connection id is reset to 0 (none); the service, column and sync settings stay so the user only has to choose a connection.
    /// </summary>
    private string ClearLookupConnections(string json)
    {
        JsonNode? root;
        try { root = JsonNode.Parse(json); }
        catch (JsonException) { return json; }
        var before = _connectionsCleared;
        void Walk(JsonNode? node)
        {
            switch (node)
            {
                case JsonObject obj:
                    foreach (var (key, child) in obj.ToList())
                    {
                        if (string.Equals(key, "lookupSettings", StringComparison.OrdinalIgnoreCase) && child is JsonObject ls)
                        {
                            var idKey = ls.Select(p => p.Key).FirstOrDefault(k => string.Equals(k, "connectionId", StringComparison.OrdinalIgnoreCase));
                            var id = idKey is null ? null : ls[idKey]?.ToString();
                            if (idKey is not null && !string.IsNullOrWhiteSpace(id) && id != "0")
                            {
                                ls[idKey] = 0;
                                _connectionsCleared++;
                            }
                        }
                        else
                            Walk(child);
                    }
                    break;
                case JsonArray arr:
                    foreach (var item in arr)
                        Walk(item);
                    break;
            }
        }
        Walk(root);
        return _connectionsCleared == before || root is null ? json : root.ToJsonString();
    }

    // The saved design carries the name it was built under; the copy shows the name it was given.
    private string? _copyName;

    private string NameTheForm(string json)
    {
        if (_copyName is null || JsonNode.Parse(json) is not JsonObject root)
            return json;
        if (root["settings"] is JsonObject settings && settings["general"] is JsonObject general)
            general["name"] = _copyName;
        return root.ToJsonString();
    }

    // The name the person typed in the "Use template" step; null keeps the default "<title> (My Copy)".
    private string? _chosenName;
    private Dictionary<string, string>? _agentSlugs;
    // Names typed for the start form and folder a workflow brings ("form", "folder"); missing ones are named like the workflow.
    private Dictionary<string, string>? _itemNames;

    private string ItemName(string key, string fallback) =>
        _itemNames is not null && _itemNames.TryGetValue(key, out var n) && !string.IsNullOrWhiteSpace(n)
            ? (n.Trim().Length > 120 ? n.Trim()[..120] : n.Trim())
            : fallback;

    private string CopyName(string title, int attempt) =>
        _chosenName is { } name
            ? (attempt == 1 ? name : $"{name} ({attempt})")
            : (attempt == 1 ? $"{title} (My Copy)" : $"{title} (My Copy {attempt})");

    private IActionResult Forbidden() =>
        StatusCode(StatusCodes.Status403Forbidden, new { error = "You do not have permission to create this kind of item." });

    private Guid? UserId()
    {
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub") ?? User.FindFirstValue("userId");
        return Guid.TryParse(raw, out var id) ? id : null;
    }

    public sealed record UseTemplateResult(string Id, bool? Published = null, string? Note = null);

    /// <summary>Optional body of the use call: the name for the new copy.</summary>
    public sealed record UseTemplateRequest(string? Name, Dictionary<string, string>? Agents = null, Dictionary<string, string>? Names = null);

    public sealed record PlanItem(string Key, string Kind, string Name);

    private sealed class TemplateCopyException(string message) : Exception(message);
}
