using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.Templates;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers.Admin;

/// <summary>
/// Staff console › Templates: make, edit and remove the system templates in <c>catalog.system_templates</c>. A template's design is
/// taken from an item built in the real builder (<c>capture</c>), so the builders stay as they are. EZOFIS staff only.
/// </summary>
[ApiController]
[Route("api/admin/templates")]
[Authorize(Policy = AuthorizationPolicies.PlatformStaff)]
public sealed class StaffTemplatesController(
    ISystemTemplateStore store,
    IWorkflowJsonStorageService workflowJson,
    IFormJsonStorageService formJson) : ControllerBase
{
    private static readonly System.Text.RegularExpressions.Regex KeyPattern = new("^[a-z0-9][a-z0-9-]{0,62}$");

    /// <summary>Every template (also hidden ones) with whether it has a saved design.</summary>
    [HttpGet]
    public async Task<ActionResult<IReadOnlyList<StaffTemplateView>>> List([FromQuery] string? module, CancellationToken ct)
    {
        if (module != null && !TemplateModules.IsKnown(module))
            return NotFound(new { error = "Unknown module." });
        var rows = await store.ListAsync(module, true, ct);
        return Ok(rows.Select(ToView).ToList());
    }

    /// <summary>Makes or changes a template's card and listing. The saved design is kept.</summary>
    [HttpPut("{module}/{key}")]
    public async Task<ActionResult<StaffTemplateView>> Save(string module, string key, [FromBody] StaffTemplateInput body, CancellationToken ct)
    {
        if (!TemplateModules.IsKnown(module))
            return NotFound(new { error = "Unknown module." });
        key = key.Trim().ToLowerInvariant();
        if (!KeyPattern.IsMatch(key))
            return BadRequest(new { error = "The key is lower-case letters, digits and dashes (for example 'purchase-request')." });
        if (string.IsNullOrWhiteSpace(body.Title) || string.IsNullOrWhiteSpace(body.Description) || string.IsNullOrWhiteSpace(body.Category))
            return BadRequest(new { error = "Title, description and category are required." });

        var existing = await store.GetAsync(module, key, ct);
        var json = existing?.Json ?? new JsonObject();
        json["card"] = new JsonObject
        {
            ["category"] = body.Category.Trim(),
            ["icon"] = string.IsNullOrWhiteSpace(body.Icon) ? "description" : body.Icon.Trim(),
            ["strip"] = string.IsNullOrWhiteSpace(body.Strip) ? null : body.Strip.Trim(),
            ["tags"] = new JsonArray((body.Tags ?? []).Where(x => !string.IsNullOrWhiteSpace(x)).Select(x => (JsonNode?)JsonValue.Create(x.Trim())).ToArray()),
            ["badge"] = string.IsNullOrWhiteSpace(body.Badge) ? null : body.Badge.Trim(),
        };
        var saved = await store.UpsertAsync(
            new SystemTemplateRow(existing?.Id ?? Guid.Empty, module.ToLowerInvariant(), key, body.Title.Trim(), body.Description.Trim(), json, body.SortOrder ?? existing?.SortOrder ?? 0, body.IsActive ?? existing?.IsActive ?? true),
            StaffUserId(), ct);
        return Ok(ToView(saved));
    }

    /// <summary>
    /// Stores the design of an item built in the builder as the template's design. Workflows and forms today. The item is only read:
    /// the web app removes it afterwards.
    /// </summary>
    [HttpPost("{module}/{key}/capture")]
    public async Task<ActionResult<StaffTemplateView>> Capture(string module, string key, [FromBody] CaptureRequest body, CancellationToken ct)
    {
        var row = await store.GetAsync(module, key, ct);
        if (row == null)
            return NotFound(new { error = "Save the template's card first." });
        string? text = module.ToLowerInvariant() switch
        {
            TemplateModules.Workflows when Guid.TryParse(body.ItemId, out var id) => await workflowJson.GetWorkflowJsonAsync(id, ct),
            TemplateModules.Forms => await formJson.GetFormJsonAsync(body.ItemId, ct),
            _ => null,
        };
        if (module.ToLowerInvariant() is not (TemplateModules.Workflows or TemplateModules.Forms))
            return BadRequest(new { error = "Capturing a design is available for workflows and forms so far." });
        if (string.IsNullOrWhiteSpace(text))
            return BadRequest(new { error = "That item has no saved design. Save it in the builder first." });

        JsonNode? parsed;
        try { parsed = JsonNode.Parse(text); }
        catch (System.Text.Json.JsonException) { return BadRequest(new { error = "The saved design is not valid JSON." }); }
        row.Json["definition"] = new JsonObject { ["sourceId"] = body.ItemId, ["json"] = parsed };
        var saved = await store.UpsertAsync(row, StaffUserId(), ct);
        return Ok(ToView(saved));
    }

    /// <summary>
    /// Saves a design the web app read from the module's own API: a table's columns, a folder's fields or an agent's definition. The body is
    /// <c>{ sourceId, json }</c>; "json" is stored as it is and read back when a customer uses the template.
    /// </summary>
    [HttpPut("{module}/{key}/definition")]
    public async Task<ActionResult<StaffTemplateView>> SaveDefinition(string module, string key, [FromBody] DefinitionRequest body, CancellationToken ct)
    {
        if (!TemplateModules.IsKnown(module))
            return NotFound(new { error = "Unknown module." });
        var row = await store.GetAsync(module, key, ct);
        if (row == null)
            return NotFound(new { error = "Save the template's card first." });
        if (body.Json is null)
            return BadRequest(new { error = "The design is empty." });
        var definition = new JsonObject { ["sourceId"] = body.SourceId, ["json"] = body.Json.DeepClone() };
        // The form and folder a workflow starts from, saved so each customer's copy gets its own.
        if (body.Linked is JsonObject linked)
            definition["linked"] = linked.DeepClone();
        row.Json["definition"] = definition;
        var saved = await store.UpsertAsync(row, StaffUserId(), ct);
        return Ok(ToView(saved));
    }

    /// <summary>The saved JSON of a workflow or form built in its builder, so the console can show it before the template is saved. Nothing is stored.</summary>
    [HttpGet("{module}/item-json/{itemId}")]
    public async Task<IActionResult> ItemJson(string module, string itemId, CancellationToken ct)
    {
        string? text = module.ToLowerInvariant() switch
        {
            TemplateModules.Workflows when Guid.TryParse(itemId, out var id) => await workflowJson.GetWorkflowJsonAsync(id, ct),
            TemplateModules.Forms => await formJson.GetFormJsonAsync(itemId, ct),
            _ => null,
        };
        if (string.IsNullOrWhiteSpace(text))
            return NotFound(new { error = "That item has no saved design. Save it in the builder first." });
        try { return Ok(new { json = JsonNode.Parse(text) }); }
        catch (System.Text.Json.JsonException) { return BadRequest(new { error = "The saved design is not valid JSON." }); }
    }

    /// <summary>The design saved with a template, so the console can show it and open the builder with it again.</summary>
    [HttpGet("{module}/{key}/definition")]
    public async Task<IActionResult> GetDefinition(string module, string key, CancellationToken ct)
    {
        var row = await store.GetAsync(module, key, ct);
        if (row == null || SystemTemplateStore.Definition(row) is not { } def)
            return NotFound(new { error = "This template has no saved design." });
        return Ok(new { sourceId = def["sourceId"]?.ToString(), json = def["json"]?.DeepClone() });
    }

    /// <summary>Takes the saved design off a template: customers get an empty copy again.</summary>
    [HttpDelete("{module}/{key}/definition")]
    public async Task<ActionResult<StaffTemplateView>> ClearDefinition(string module, string key, CancellationToken ct)
    {
        var row = await store.GetAsync(module, key, ct);
        if (row == null)
            return NotFound(new { error = "Template not found." });
        row.Json.Remove("definition");
        return Ok(ToView(await store.UpsertAsync(row, StaffUserId(), ct)));
    }

    [HttpDelete("{module}/{key}")]
    public async Task<IActionResult> Delete(string module, string key, CancellationToken ct) =>
        await store.DeleteAsync(module, key, ct) ? NoContent() : NotFound(new { error = "Template not found." });

    private Guid? StaffUserId()
    {
        var raw = User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ?? User.FindFirst("sub")?.Value ?? User.FindFirst("userId")?.Value;
        return Guid.TryParse(raw, out var id) ? id : null;
    }

    private static StaffTemplateView ToView(SystemTemplateRow row)
    {
        var card = SystemTemplateStore.ToCard(row);
        return new StaffTemplateView(row.Module, row.Key, row.Title, row.Description, card.Category, card.Icon, card.Strip, card.Tags, card.Badge,
            row.SortOrder, row.IsActive, SystemTemplateStore.Definition(row) != null);
    }

    public sealed record StaffTemplateView(string Module, string Key, string Title, string Description, string Category, string Icon, string? Strip,
        IReadOnlyList<string> Tags, string? Badge, int SortOrder, bool IsActive, bool HasDesign);

    public sealed record StaffTemplateInput(string Title, string Description, string Category, string? Icon, string? Strip, IReadOnlyList<string>? Tags,
        string? Badge, int? SortOrder, bool? IsActive);

    public sealed record CaptureRequest(string ItemId);

    public sealed record DefinitionRequest(string? SourceId, JsonNode? Json, JsonNode? Linked = null);
}
