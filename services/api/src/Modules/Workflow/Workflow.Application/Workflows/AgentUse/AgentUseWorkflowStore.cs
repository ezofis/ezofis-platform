using System.Text.Json;
using System.Text.Json.Nodes;
using MediatR;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Application.Workflows.Commands.CreateWorkflow;
using SaaSApp.Workflow.Application.Workflows.Commands.UpdateWorkflow;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Application.Workflows.AgentUse;

/// <summary>Result of creating the start form: its id, or <see cref="NameTaken"/> when a form of that name exists.</summary>
public sealed record AgentUseFormCreated(string? FormId, bool NameTaken);

/// <summary>A workflow as the Use-it routes see it: id, name, live, the stored designer JSON (null when none is stored).</summary>
public sealed record AgentUseWorkflowRecord(Guid Id, string Name, bool Live, string? Json, string? FormId = null);

/// <summary>
/// Reads and saves workflows and forms for the Use-it routes through the same commands and services the editors use (form designer
/// <c>POST /api/form</c>, workflow editor <c>POST/PUT /api/workflows</c>), so a workflow saved here gets exactly the editor's side effects
/// (stored JSON, steps sync, security, tables).
/// </summary>
public interface IAgentUseWorkflowStore
{
    Task<bool> WorkflowNameTakenAsync(string name, CancellationToken cancellationToken = default);
    Task<AgentUseWorkflowRecord?> GetWorkflowAsync(Guid id, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<AgentUseWorkflowRecord>> ListWorkflowsAsync(int max, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<AgentUseFormControl>?> FormControlsAsync(string formId, CancellationToken cancellationToken = default);

    /// <summary>Creates a form from designer JSON. Throws <see cref="InvalidOperationException"/> with the form service's reason on other failures.</summary>
    Task<AgentUseFormCreated> CreateFormAsync(JsonObject formJson, CancellationToken cancellationToken = default);

    /// <summary>Removes a form this store created when the workflow that needed it could not be saved (best effort).</summary>
    Task DeleteFormAsync(string formId, CancellationToken cancellationToken = default);

    /// <summary>Creates a workflow from designer JSON (draft unless the JSON says published). Throws <see cref="InvalidOperationException"/> when the save refuses it.</summary>
    Task<Guid> CreateWorkflowAsync(string name, JsonObject workflowJson, CancellationToken cancellationToken = default);

    /// <summary>Saves a changed definition. False when the workflow is gone. Throws <see cref="InvalidOperationException"/> when the save refuses it.</summary>
    Task<bool> UpdateWorkflowAsync(Guid id, JsonNode workflowJson, CancellationToken cancellationToken = default);
}

public sealed class AgentUseWorkflowStore : IAgentUseWorkflowStore
{
    private readonly IMediator _mediator;
    private readonly IFormService _forms;
    private readonly IWorkflowRepository _workflows;
    private readonly IWorkflowJsonStorageService _json;
    private readonly ITenantContext _tenant;

    public AgentUseWorkflowStore(IMediator mediator, IFormService forms, IWorkflowRepository workflows, IWorkflowJsonStorageService json, ITenantContext tenant)
    {
        _mediator = mediator;
        _forms = forms;
        _workflows = workflows;
        _json = json;
        _tenant = tenant;
    }

    public async Task<bool> WorkflowNameTakenAsync(string name, CancellationToken cancellationToken = default)
    {
        var tenantId = _tenant.TenantId ?? throw new InvalidOperationException("Tenant context is required.");
        return await _workflows.GetByNameAsync(name, tenantId, cancellationToken) != null;
    }

    public async Task<AgentUseWorkflowRecord?> GetWorkflowAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var workflow = await _workflows.GetByIdAsync(id, cancellationToken);
        if (workflow == null || workflow.IsDeleted)
            return null;
        return new AgentUseWorkflowRecord(workflow.Id, workflow.Name, workflow.Status == WorkflowStatus.Active, await _json.GetWorkflowJsonAsync(id, cancellationToken));
    }

    public async Task<IReadOnlyList<AgentUseWorkflowRecord>> ListWorkflowsAsync(int max, CancellationToken cancellationToken = default)
    {
        var result = new List<AgentUseWorkflowRecord>();
        foreach (var workflow in (await _workflows.ListAsync(cancellationToken)).Where(w => !w.IsDeleted).Take(max))
            result.Add(new AgentUseWorkflowRecord(workflow.Id, workflow.Name, workflow.Status == WorkflowStatus.Active, await _json.GetWorkflowJsonAsync(workflow.Id, cancellationToken), workflow.FormId));
        return result;
    }

    public async Task<IReadOnlyList<AgentUseFormControl>?> FormControlsAsync(string formId, CancellationToken cancellationToken = default)
    {
        var form = await _forms.GetByIdAsync(formId, cancellationToken);
        if (form?.FormJson is not { } json)
            return null;
        return AgentUseFormControls.Extract(JsonNode.Parse(json.GetRawText()));
    }

    public async Task<AgentUseFormCreated> CreateFormAsync(JsonObject formJson, CancellationToken cancellationToken = default)
    {
        var raw = formJson.ToJsonString();
        using var doc = JsonDocument.Parse(raw);
        var dto = FormJsonNormalizer.NormalizeForCreate(doc.RootElement);
        var result = await _forms.CreateFormAsync(dto, raw, cancellationToken);
        return result.Status switch
        {
            FormCreateStatus.Created when !string.IsNullOrWhiteSpace(result.FormId) => new AgentUseFormCreated(result.FormId, false),
            FormCreateStatus.NameConflict => new AgentUseFormCreated(null, true),
            _ => throw new InvalidOperationException(result.Message ?? "The form could not be created."),
        };
    }

    public async Task DeleteFormAsync(string formId, CancellationToken cancellationToken = default) =>
        await _forms.DeleteFormAsync(formId, cancellationToken);

    public async Task<Guid> CreateWorkflowAsync(string name, JsonObject workflowJson, CancellationToken cancellationToken = default)
    {
        var raw = workflowJson.ToJsonString();
        var dto = JsonSerializer.Deserialize<WorkflowJsonDto>(raw, WorkflowJsonSerializerOptions.Deserialize)
                  ?? throw new InvalidOperationException("The workflow definition could not be read.");
        var published = string.Equals(dto.Settings?.Publish?.PublishOption, "PUBLISHED", StringComparison.OrdinalIgnoreCase);
        var result = await _mediator.Send(
            new CreateWorkflowCommand(name, dto.Settings?.General?.Description, TriggerType.Manual, null, dto, published, raw),
            cancellationToken);
        return result.WorkflowId;
    }

    public async Task<bool> UpdateWorkflowAsync(Guid id, JsonNode workflowJson, CancellationToken cancellationToken = default)
    {
        var raw = workflowJson.ToJsonString();
        var dto = JsonSerializer.Deserialize<WorkflowJsonDto>(raw, WorkflowJsonSerializerOptions.Deserialize)
                  ?? throw new InvalidOperationException("The workflow definition could not be read.");
        var published = string.Equals(dto.Settings?.Publish?.PublishOption, "PUBLISHED", StringComparison.OrdinalIgnoreCase);
        var result = await _mediator.Send(new UpdateWorkflowCommand(id, WorkflowJson: dto, PublishImmediately: published, WorkflowJsonRaw: raw), cancellationToken);
        return result.Found;
    }
}
