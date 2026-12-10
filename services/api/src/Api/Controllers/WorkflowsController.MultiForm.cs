using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Forms of multi-form requests (workflow setting "More than one form"): read the forms the current stage may see,
/// and save the forms it may edit. One-form workflows answer <c>enabled: false</c> and keep using the request's form.
/// </summary>
public sealed partial class WorkflowsController
{
    /// <summary>
    /// The connected forms of a request that its current stage may see, in tab order, with the stage's access to each.
    /// Forms the stage hides, and forms nobody filled that the stage doesn't show, are left out.
    /// </summary>
    [HttpGet("{workflowId:guid}/instances/{instanceId:guid}/forms")]
    [ProducesResponseType(typeof(RequestFormsResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetRequestForms(
        Guid workflowId,
        Guid instanceId,
        [FromServices] IWorkflowRepository repository,
        [FromServices] IWorkflowJsonStorageService workflowJsonStorage,
        [FromServices] IWorkflowInstanceFormStore formStore,
        CancellationToken cancellationToken)
    {
        if (GetWorkflowUserId() is not { } userId)
            return Unauthorized();
        if (!await _workflowSecurity.CanAccessWorkflowAsync(workflowId, userId, cancellationToken))
            return StatusCode(StatusCodes.Status403Forbidden, new { error = "You do not have access to this workflow." });

        var context = await LoadRequestFormContextAsync(workflowId, instanceId, repository, workflowJsonStorage, cancellationToken);
        if (context is null)
            return NotFound(new { error = "Request not found." });
        if (!context.Settings.Enabled)
            return Ok(new RequestFormsResult(false, context.ActivityId, []));

        var rows = await formStore.ListAsync(instanceId, cancellationToken);
        var items = new List<RequestFormItem>();
        foreach (var form in context.Settings.Forms)
        {
            var row = rows.FirstOrDefault(r => WorkflowMultiForm.SameId(r.FormId, form.FormId));
            var filled = row?.Filled == true;
            var access = context.ActivityId is null
                ? new WorkflowStageFormAccess(form.FormId, WorkflowFormAccessLevel.View, false, false)
                : WorkflowMultiForm.AccessFor(context.StageAccess, form.FormId);

            if (access.Access == WorkflowFormAccessLevel.Hidden || (!filled && !access.ShowWhenNotFilled))
                continue;

            items.Add(new RequestFormItem(
                form.FormId,
                form.Required,
                filled,
                ParseValues(row?.ValuesJson),
                AccessText(access.Access),
                access.MustComplete,
                row?.UpdatedAt));
        }

        return Ok(new RequestFormsResult(true, context.ActivityId, items));
    }

    /// <summary>
    /// Saves connected forms of a request at its current stage. Every form in the body must be one the stage can edit;
    /// otherwise nothing is saved. A form sent with <c>filled: false</c> is stored empty.
    /// </summary>
    [HttpPut("{workflowId:guid}/instances/{instanceId:guid}/forms")]
    [Consumes("application/json")]
    [ProducesResponseType(typeof(RequestFormsResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> SaveRequestForms(
        Guid workflowId,
        Guid instanceId,
        [FromBody] SaveRequestFormsRequest? request,
        [FromServices] IWorkflowRepository repository,
        [FromServices] IWorkflowJsonStorageService workflowJsonStorage,
        [FromServices] IWorkflowInstanceFormStore formStore,
        CancellationToken cancellationToken)
    {
        if (GetWorkflowUserId() is not { } userId)
            return Unauthorized();
        if (request?.Forms is not { Count: > 0 } forms)
            return BadRequest(new { error = "Send at least one form." });
        if (!await _workflowSecurity.CanAccessWorkflowAsync(workflowId, userId, cancellationToken))
            return StatusCode(StatusCodes.Status403Forbidden, new { error = "You do not have access to this workflow." });

        var context = await LoadRequestFormContextAsync(workflowId, instanceId, repository, workflowJsonStorage, cancellationToken);
        if (context is null)
            return NotFound(new { error = "Request not found." });
        if (!context.Settings.Enabled)
            return BadRequest(new { error = "This workflow uses one form." });
        if (context.ActivityId is null)
            return BadRequest(new { error = "This request is closed, so its forms can't be changed." });

        var writes = new List<WorkflowInstanceFormWrite>();
        foreach (var form in forms)
        {
            if (string.IsNullOrWhiteSpace(form.FormId) || !context.Settings.Contains(form.FormId))
                return BadRequest(new { error = $"Form {form.FormId} is not connected to this workflow." });
            if (WorkflowMultiForm.AccessFor(context.StageAccess, form.FormId).Access != WorkflowFormAccessLevel.Edit)
                return StatusCode(StatusCodes.Status403Forbidden, new { error = "This stage can't change one of these forms." });

            var connected = context.Settings.Forms.First(f => WorkflowMultiForm.SameId(f.FormId, form.FormId));
            var values = form.Filled && form.FormData is { ValueKind: JsonValueKind.Object } data ? data.GetRawText() : "{}";
            writes.Add(new WorkflowInstanceFormWrite(connected.FormId, form.Filled, values));
        }

        await formStore.SaveAsync(workflowId, instanceId, writes, userId, cancellationToken);
        return await GetRequestForms(workflowId, instanceId, repository, workflowJsonStorage, formStore, cancellationToken);
    }

    private sealed record RequestFormContext(
        WorkflowMultiFormSettings Settings,
        string? ActivityId,
        IReadOnlyList<WorkflowStageFormAccess> StageAccess);

    /// <summary>The workflow's multi-form settings and the access of the request's open stage (null when closed).</summary>
    private static async Task<RequestFormContext?> LoadRequestFormContextAsync(
        Guid workflowId,
        Guid instanceId,
        IWorkflowRepository repository,
        IWorkflowJsonStorageService workflowJsonStorage,
        CancellationToken cancellationToken)
    {
        var instance = await repository.GetInstanceByIdAsync(instanceId, cancellationToken);
        if (instance is null || instance.WorkflowId != workflowId)
            return null;

        var json = await workflowJsonStorage.GetWorkflowJsonAsync(workflowId, cancellationToken);
        var settings = WorkflowMultiForm.ReadSettings(json);
        if (!settings.Enabled)
            return new RequestFormContext(settings, null, []);

        var open = instance.Status is not (WorkflowInstanceStatus.Completed or WorkflowInstanceStatus.Cancelled)
            && instance.CurrentStepInstanceId is { } currentId
                ? instance.StepInstances.FirstOrDefault(s => s.Id == currentId)
                : null;
        if (open is null)
            return new RequestFormContext(settings, null, []);

        var workflow = await repository.GetByIdWithStepsAsync(workflowId, cancellationToken);
        var step = workflow?.Steps.FirstOrDefault(s => s.Id == open.WorkflowStepId);
        if (step is null)
            return new RequestFormContext(settings, null, []);

        var activityId = !string.IsNullOrWhiteSpace(step.ActivityId) ? step.ActivityId!.Trim() : step.Id.ToString("D");
        return new RequestFormContext(settings, activityId, WorkflowMultiForm.ReadStageAccess(json, activityId, step.Name));
    }

    private static JsonElement ParseValues(string? valuesJson)
    {
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(valuesJson) ? "{}" : valuesJson);
            return doc.RootElement.Clone();
        }
        catch (JsonException)
        {
            using var empty = JsonDocument.Parse("{}");
            return empty.RootElement.Clone();
        }
    }

    private static string AccessText(WorkflowFormAccessLevel access) => access switch
    {
        WorkflowFormAccessLevel.Edit => "EDIT",
        WorkflowFormAccessLevel.Hidden => "HIDDEN",
        _ => "VIEW",
    };
}

/// <summary>Forms of a request the current stage may see.</summary>
/// <param name="Enabled">False for one-form workflows: use the request's form as before.</param>
/// <param name="ActivityId">Designer block id of the open stage; null when the request is closed.</param>
public sealed record RequestFormsResult(bool Enabled, string? ActivityId, IReadOnlyList<RequestFormItem> Forms);

/// <summary>One connected form of a request.</summary>
/// <param name="Required">Every requester must fill it (Must fill).</param>
/// <param name="Filled">The form has been filled.</param>
/// <param name="Values">Field values keyed by field jsonId; empty when not filled.</param>
/// <param name="Access">EDIT or VIEW at the open stage.</param>
/// <param name="MustComplete">The open stage must fill the form's required fields before it acts.</param>
public sealed record RequestFormItem(
    string FormId,
    bool Required,
    bool Filled,
    JsonElement Values,
    string Access,
    bool MustComplete,
    DateTimeOffset? UpdatedAt);

/// <summary>Forms to save on a request at its current stage.</summary>
public sealed record SaveRequestFormsRequest(IReadOnlyList<RequestFormInput>? Forms);

/// <summary>One form sent with a new request or saved at a stage.</summary>
/// <param name="FormId">A form connected to the workflow.</param>
/// <param name="Filled">True when the user filled this form; false stores it empty.</param>
/// <param name="FormData">Field values keyed by field jsonId (a JSON object).</param>
public sealed record RequestFormInput(string FormId, bool Filled, JsonElement? FormData = null);
