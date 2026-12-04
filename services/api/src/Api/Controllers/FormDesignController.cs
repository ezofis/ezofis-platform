using System.Security.Claims;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms.Design;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Field-level form design (contracts/forms/design-api.md). Same rights as the form builder's save (<c>PUT /api/form/{id}</c>):
/// any member, and for a master form its owner or coordinators. Every change needs the ETag that was read (<c>If-Match</c>).
/// </summary>
[ApiController]
[Route("api/forms")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class FormDesignController : ControllerBase
{
    private readonly IFormDesignService _design;
    private readonly IFormService _forms;

    public FormDesignController(IFormDesignService design, IFormService forms)
    {
        _design = design;
        _forms = forms;
    }

    /// <summary>The field types that can be added, with the settings each accepts.</summary>
    [HttpGet("design/field-types")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public IActionResult FieldTypes() => IsExternalUser()
        ? Forbid()
        : Ok(new
        {
            types = FormFieldType.All.Select(t => new
            {
                type = t.Type,
                title = t.Title,
                settings = t.Settings,
                can_be_lookup = t.CanBeLookup,
                can_have_formula = t.CanHaveFormula,
            }),
            table_column_types = FormFieldType.ColumnTypes,
        });

    /// <summary>Create an empty draft form with one panel.</summary>
    [HttpPost("design")]
    [ProducesResponseType(typeof(JsonObject), StatusCodes.Status201Created)]
    public Task<IActionResult> Create([FromBody] FormDesignCreateRequest request, CancellationToken cancellationToken) =>
        Run(null, () => _design.CreateAsync(request, cancellationToken), cancellationToken, StatusCodes.Status201Created);

    /// <summary>Panels, fields, rules, who uses the form, issues and the ETag.</summary>
    [HttpGet("{id}/design")]
    [ProducesResponseType(typeof(JsonObject), StatusCodes.Status200OK)]
    public Task<IActionResult> Get(string id, CancellationToken cancellationToken) =>
        Run(null, async () =>
        {
            var design = await _design.GetAsync(id, cancellationToken);
            Response.Headers.ETag = $"\"{design["etag"]}\"";
            return design;
        }, cancellationToken);

    [HttpPost("{id}/design/panels")]
    public Task<IActionResult> AddPanel(string id, [FromBody] FormDesignChange body, CancellationToken cancellationToken) =>
        Change(id, "panel_add", body, null, cancellationToken);

    [HttpPost("{id}/design/fields")]
    public Task<IActionResult> AddField(string id, [FromBody] FormDesignChange body, CancellationToken cancellationToken) =>
        Change(id, "field_add", body, null, cancellationToken);

    [HttpPatch("{id}/design/fields/{fieldId}")]
    public Task<IActionResult> UpdateField(string id, string fieldId, [FromBody] FormDesignChange body, CancellationToken cancellationToken) =>
        Change(id, "field_update", body, fieldId, cancellationToken);

    /// <summary>409 <c>field_in_use</c> when a workflow, agent step, report, rule or formula uses it.</summary>
    [HttpDelete("{id}/design/fields/{fieldId}")]
    public Task<IActionResult> RemoveField(string id, string fieldId, CancellationToken cancellationToken) =>
        Change(id, "field_remove", new FormDesignChange(), fieldId, cancellationToken);

    [HttpPost("{id}/design/fields/{fieldId}/move")]
    public Task<IActionResult> MoveField(string id, string fieldId, [FromBody] FormDesignChange body, CancellationToken cancellationToken) =>
        Change(id, "field_move", body, fieldId, cancellationToken);

    /// <summary>Replaces every show, hide, require, enable and disable rule of the form.</summary>
    [HttpPut("{id}/design/rules")]
    public Task<IActionResult> SetRules(string id, [FromBody] FormDesignChange body, CancellationToken cancellationToken) =>
        Change(id, "rules_set", body, null, cancellationToken);

    /// <summary>Checks the form, optionally with changes applied in memory only. Stores nothing.</summary>
    [HttpPost("{id}/design/validate")]
    public Task<IActionResult> Validate(string id, [FromBody] FormDesignValidateRequest request, CancellationToken cancellationToken) =>
        Run(null, () => _design.ValidateAsync(id, request, cancellationToken), cancellationToken);

    /// <summary>What these values would give: errors, computed fields, visible fields. Stores nothing.</summary>
    [HttpPost("{id}/design/preview")]
    public Task<IActionResult> Preview(string id, [FromBody] FormDesignPreviewRequest request, CancellationToken cancellationToken) =>
        Run(null, () => _design.PreviewAsync(id, request, cancellationToken), cancellationToken);

    private Task<IActionResult> Change(string id, string op, FormDesignChange body, string? fieldId, CancellationToken cancellationToken)
    {
        // The route decides the operation and the field, never the body.
        body.Op = op;
        if (fieldId != null)
            body.FieldId = fieldId;
        return Run(id, async () =>
        {
            var answer = await _design.ChangeAsync(id, Request.Headers.IfMatch.FirstOrDefault(), body, cancellationToken);
            Response.Headers.ETag = $"\"{answer["etag"]}\"";
            return answer;
        }, cancellationToken);
    }

    private async Task<IActionResult> Run(string? editFormId, Func<Task<JsonObject>> action, CancellationToken cancellationToken, int status = StatusCodes.Status200OK)
    {
        if (IsExternalUser())
            return Forbid();
        try
        {
            if (editFormId != null)
            {
                var userId = Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub") ?? User.FindFirstValue("userId"), out var parsed) ? parsed : (Guid?)null;
                if (await _forms.GetAccessAsync(editFormId, userId, cancellationToken) is { CanEditForm: false })
                    return StatusCode(StatusCodes.Status403Forbidden, new { error = "forbidden", message = "You don't have permission to edit this form." });
            }

            return StatusCode(status, await action());
        }
        catch (FormDesignException ex)
        {
            return StatusCode(ex.Status, Error(ex));
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = "invalid", message = ex.Message });
        }
    }

    internal static JsonObject Error(FormDesignException ex)
    {
        var body = new JsonObject { ["error"] = ex.Code, ["message"] = ex.Message };
        foreach (var (key, value) in ex.Extra ?? [])
            body[key] = value?.DeepClone();
        return body;
    }

    private bool IsExternalUser() =>
        User.Claims.Any(c => (c.Type == ClaimTypes.Role || c.Type == "role") && string.Equals(c.Value, "ExternalUser", StringComparison.OrdinalIgnoreCase));
}
