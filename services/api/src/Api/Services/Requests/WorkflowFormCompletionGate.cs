using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Api.Services.Requests;

/// <summary>
/// <see cref="IWorkflowFormCompletionGate"/>. Which forms count follows the request view: a "Must complete" form the stage
/// can edit, when it was filled or the stage shows it unfilled (otherwise the person has no way to fill it).
/// </summary>
public sealed class WorkflowFormCompletionGate(
    IWorkflowJsonStorageService workflowJson,
    IWorkflowInstanceFormStore instanceForms,
    IFormJsonStorageService formJson,
    IWorkflowEzfbFormDataLoader ezfbFormData,
    IWorkflowLegacyMailboxSyncService mailbox) : IWorkflowFormCompletionGate
{
    // SLA timers and other automatic moves run as this user; they are not a person approving.
    private static readonly Guid SystemUserId = Guid.Parse("00000000-0000-0000-0000-000000000001");

    public async Task<string?> GetIncompleteFormMessageAsync(
        Guid workflowId,
        Guid instanceId,
        string activityId,
        string? action,
        Guid userId,
        WorkflowSubmittedForm? submitted = null,
        string? stepName = null,
        CancellationToken cancellationToken = default)
    {
        if (userId == SystemUserId || !FormCompletionRules.IsChecked(action))
            return null;

        var design = await workflowJson.GetWorkflowJsonAsync(workflowId, cancellationToken);
        var settings = WorkflowMultiForm.ReadSettings(design);
        if (!settings.Enabled)
            return null;

        var access = WorkflowMultiForm.ReadStageAccess(design, activityId, stepName)
            .Where(a => a.MustComplete && settings.Contains(a.FormId))
            .ToList();
        if (access.Count == 0)
            return null;

        var root = RequestDesignRules.Root(design);
        var stage = RequestDesignRules.Settings(
            RequestDesignRules.Block(root, activityId) ?? RequestDesignRules.Block(root, stepName));
        var rows = await instanceForms.ListAsync(instanceId, cancellationToken);

        var problems = new List<string>();
        foreach (var form in settings.Forms)
        {
            var rule = access.FirstOrDefault(a => WorkflowMultiForm.SameId(a.FormId, form.FormId));
            if (rule is null)
                continue;
            var row = rows.FirstOrDefault(r => WorkflowMultiForm.SameId(r.FormId, form.FormId));
            if (row?.Filled != true && !rule.ShowWhenNotFilled)
                continue;

            var isFirst = WorkflowMultiForm.SameId(settings.Forms[0].FormId, form.FormId);
            var stored = FormCompletionRules.Parse(row?.ValuesJson) as JsonObject;
            JsonObject? sent = null;
            JsonObject? entry = null;
            if (isFirst)
            {
                sent = FormCompletionRules.Parse(submitted?.FormDataJson) as JsonObject;
                entry = await LoadEntryAsync(workflowId, instanceId, form.FormId, submitted, cancellationToken);
            }

            var definition = await formJson.GetFormJsonAsync(form.FormId, cancellationToken);
            var missing = FormCompletionRules.Missing(
                definition,
                FormCompletionRules.StageSettingsFor(stage, form.FormId, isFirst),
                userId,
                names => ValueOf(names, sent, entry, stored),
                isFirst);
            if (missing.Count > 0)
            {
                var fields = string.Join(", ", missing.Select(label => $"\"{label}\""));
                problems.Add($"{fields} in {FormCompletionRules.FormName(definition) ?? $"form {form.FormId}"}");
            }
        }

        return problems.Count == 0 ? null : $"Please complete {string.Join("; ", problems)} before continuing.";
    }

    /// <summary>
    /// The value that will be on the request: what is sent now (also when it empties the field), else the request's form
    /// entry, else the saved connected form.
    /// </summary>
    internal static JsonNode? ValueOf(IReadOnlyList<string> names, JsonObject? sent, JsonObject? entry, JsonObject? stored)
    {
        foreach (var name in names)
        {
            if (TryGet(sent, name, out var value))
                return value;
        }
        foreach (var source in new[] { entry, stored })
        {
            foreach (var name in names)
            {
                if (TryGet(source, name, out var value) && value is not null && value.ToString().Length > 0)
                    return value;
            }
        }
        return null;
    }

    private static bool TryGet(JsonObject? source, string name, out JsonNode? value)
    {
        value = null;
        if (source is null)
            return false;
        foreach (var (key, node) in source)
        {
            if (!string.Equals(key, name, StringComparison.OrdinalIgnoreCase))
                continue;
            value = node;
            return true;
        }
        return false;
    }

    private async Task<JsonObject?> LoadEntryAsync(
        Guid workflowId,
        Guid instanceId,
        string firstFormId,
        WorkflowSubmittedForm? submitted,
        CancellationToken cancellationToken)
    {
        // The request's own entry first, so the check does not follow an entry the caller names.
        var identity = await mailbox.TryGetProcessFormIdentityAsync(workflowId, instanceId, cancellationToken);
        var entryId = identity?.FormEntryId is { } own && own != Guid.Empty ? own : submitted?.FormEntryId;
        if (entryId is not { } id || id == Guid.Empty)
            return null;
        return FormCompletionRules.Parse(await ezfbFormData.LoadFormDataJsonAsync(firstFormId, id, cancellationToken)) as JsonObject;
    }
}
