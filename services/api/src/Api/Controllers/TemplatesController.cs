using System.Security.Claims;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.Templates;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Design;
using SaaSApp.Workflow.Application.Forms.Design;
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

    public TemplatesController(
        ITemplateCreateAccess access,
        ITenantProvider tenantProvider,
        IWorkflowDesignService workflows,
        IFormDesignService forms,
        IDataTableService tables,
        IStaticRepositoryProvisioner folders)
    {
        _access = access;
        _tenantProvider = tenantProvider;
        _workflows = workflows;
        _forms = forms;
        _tables = tables;
        _folders = folders;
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
        return Ok(SystemTemplateCatalog.ForModule(module));
    }

    /// <summary>Makes an editable copy of a template and returns its id.</summary>
    [HttpPost("{module}/{id}/use")]
    [ProducesResponseType(typeof(UseTemplateResult), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<IActionResult> Use(string module, string id, [FromBody] UseTemplateRequest? body, CancellationToken cancellationToken)
    {
        var chosen = body?.Name?.Trim();
        _chosenName = string.IsNullOrEmpty(chosen) ? null : (chosen.Length > 120 ? chosen[..120] : chosen);
        if (!TemplateModules.IsKnown(module))
            return NotFound(new { error = "Unknown module." });
        if (!await _access.CanCreateAsync(module, User, cancellationToken))
            return Forbidden();
        var template = SystemTemplateCatalog.Find(module, id);
        if (template == null)
            return NotFound(new { error = "Template not found." });

        try
        {
            var copy = module.ToLowerInvariant() switch
            {
                TemplateModules.Workflows => await CopyWorkflowAsync(template, cancellationToken),
                TemplateModules.Forms => await CopyFormAsync(template, cancellationToken),
                TemplateModules.Tables => await CopyTableAsync(template, cancellationToken),
                TemplateModules.Folders => await CopyFolderAsync(template, cancellationToken),
                _ => throw new NotSupportedException("Agents are created with the Agent Builder (POST api/agent-builder/agents)."),
            };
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
            var result = await _workflows.NewAsync(new DesignNewWorkflowRequest(CopyName(t.Title, n), description), userId, ct);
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
                var created = await _forms.CreateAsync(new FormDesignCreateRequest(CopyName(t.Title, n), t.Description), ct);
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

    private async Task<UseTemplateResult> CopyTableAsync(SystemTemplate t, CancellationToken ct)
    {
        var tenantId = _tenantProvider.GetTenantId() ?? throw new TemplateCopyException("X-Tenant-Id header is required.");
        var caller = new DataTableCaller(UserId() ?? throw new TemplateCopyException("User id is required."), false);
        var labels = (t.Strip ?? "").Split('·', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        var columns = labels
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

    private async Task<UseTemplateResult> CopyFolderAsync(SystemTemplate t, CancellationToken ct)
    {
        var tenantId = _tenantProvider.GetTenantId() ?? throw new TemplateCopyException("X-Tenant-Id header is required.");
        var description = string.IsNullOrWhiteSpace(t.Strip) ? t.Description : $"{t.Description}\n\nStructure: {t.Strip}";
        for (var n = 1; n <= CopyAttempts; n++)
        {
            try
            {
                var created = await _folders.CreateRepositoryAsync(new CreateRepositoryRequest(CopyName(t.Title, n), description), tenantId, UserId(), ct);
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

    // The name the person typed in the "Use template" step; null keeps the default "<title> (My Copy)".
    private string? _chosenName;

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

    public sealed record UseTemplateResult(string Id);

    /// <summary>Optional body of the use call: the name for the new copy.</summary>
    public sealed record UseTemplateRequest(string? Name);

    private sealed class TemplateCopyException(string message) : Exception(message);
}
