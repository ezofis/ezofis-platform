using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Application.Forms.Design;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Loads the stored designer JSON, applies one operation, validates and saves through the same path as <c>PUT /api/form/{id}</c>
/// (<see cref="IFormService.UpdateFormAsync"/>), so rows, columns and security stay as the form builder leaves them.
/// </summary>
public sealed class FormDesignService : IFormDesignService
{
    private readonly IFormService _forms;
    private readonly IFormJsonStorageService _storage;
    private readonly IFormDesignStore _store;

    public FormDesignService(IFormService forms, IFormJsonStorageService storage, IFormDesignStore store)
    {
        _forms = forms;
        _storage = storage;
        _store = store;
    }

    private sealed record Loaded(string FormId, string Json, string Etag, FormDesignDocument Document);

    private async Task<Loaded> LoadAsync(string formId, CancellationToken cancellationToken)
    {
        // GetByIdAsync checks the organization and that the form is not deleted.
        var form = await _forms.GetByIdAsync(formId, cancellationToken) ?? throw FormDesignException.NotFound("Form");
        var json = await _storage.GetFormJsonAsync(form.Id, cancellationToken)
            ?? throw new FormDesignException(422, "invalid", "This form has no stored definition. Save it in the form builder first.");
        return new Loaded(form.Id, json, FormDesignDocument.Etag(json), FormDesignDocument.Parse(json));
    }

    private static string EditorUrl(string formId) => $"/form-builder/{formId}";

    public async Task<JsonObject> CreateAsync(FormDesignCreateRequest request, CancellationToken cancellationToken = default)
    {
        var name = request.Name?.Trim();
        if (string.IsNullOrEmpty(name) || name.Length > 500)
            throw FormDesignException.Invalid("name is required (at most 500 characters).");
        var type = (request.Kind?.Trim().ToLowerInvariant() ?? "form") switch
        {
            "form" => "WORKFLOW",
            "master" => "MASTER",
            _ => throw FormDesignException.Invalid("kind is form or master."),
        };

        var document = FormDesignDocument.New(name, request.Description?.Trim() ?? "", type);
        var json = document.ToJson();
        var created = await _forms.CreateFormAsync(Dto(json), json, cancellationToken);
        if (created.Status == FormCreateStatus.NameConflict)
            throw new FormDesignException(409, "name_conflict", $"A form called \"{name}\" already exists.");
        if (created.Status != FormCreateStatus.Created || string.IsNullOrWhiteSpace(created.FormId))
            throw FormDesignException.Invalid(created.Message ?? "The form was not created.");

        return new JsonObject
        {
            ["form_id"] = created.FormId,
            ["etag"] = FormDesignDocument.Etag(json),
            ["panels"] = document.DescribePanels(),
            ["editor_url"] = EditorUrl(created.FormId),
            ["headline"] = $"Created the draft form \"{name}\".",
        };
    }

    public async Task<JsonObject> GetAsync(string formId, CancellationToken cancellationToken = default)
    {
        var loaded = await LoadAsync(formId, cancellationToken);
        var workflows = await _store.WorkflowsUsingAsync(loaded.FormId, cancellationToken);
        var published = workflows.Where(w => w.Published).Select(w => w.Name).ToList();
        var document = loaded.Document;
        return new JsonObject
        {
            ["form_id"] = loaded.FormId,
            ["name"] = document.Name,
            ["kind"] = string.Equals(document.FormType, "MASTER", StringComparison.OrdinalIgnoreCase) ? "master" : "form",
            ["published"] = document.IsPublished,
            ["etag"] = loaded.Etag,
            ["used_by"] = new JsonArray(workflows.Select(w => (JsonNode)new JsonObject
            {
                ["workflow_id"] = w.WorkflowId.ToString("D"),
                ["name"] = w.Name,
                ["published"] = w.Published,
            }).ToArray()),
            ["live"] = published.Count > 0,
            ["published_workflows"] = published.Count > 0 ? string.Join(", ", published) : "none",
            ["panels"] = document.DescribePanels(),
            ["issues"] = Json(await IssuesAsync(document, cancellationToken)),
            ["editor_url"] = EditorUrl(loaded.FormId),
        };
    }

    public async Task<JsonObject> ChangeAsync(string formId, string? ifMatch, FormDesignChange change, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(ifMatch))
            throw new FormDesignException(422, "etag_required", "Send the etag you read in the If-Match header.");

        await using var gate = await _store.LockAsync(formId, cancellationToken);
        var loaded = await LoadAsync(formId, cancellationToken);
        if (!FormDesignDocument.Matches(ifMatch, loaded.Etag))
            throw Stale(loaded.Etag);

        var document = loaded.Document;
        var workflows = await _store.WorkflowsUsingAsync(loaded.FormId, cancellationToken);
        var warnings = new List<FormDesignIssue>();
        var before = (await IssuesAsync(document, cancellationToken)).Where(i => i.Severity == FormDesignIssue.Error).ToList();
        var op = change.Op ?? "";
        string? removedLabel = null;

        if (op is "field_remove" or "field_update")
        {
            var field = document.Field(change.FieldId);
            var label = FormDesignDocument.LabelOf(field);
            var renaming = op == "field_update" && change.Label != null && change.Label.Trim() != label;
            if (op == "field_remove" || renaming)
            {
                var uses = await ExternalUsesAsync(loaded.FormId, FormDesignDocument.Id(field), label, workflows, cancellationToken);
                if (op == "field_remove")
                {
                    removedLabel = label;
                    var all = document.InternalUses(field).Concat(uses).ToList();
                    if (all.Count > 0)
                        throw FormDesignDocument.InUse(label, all);
                }
                else
                {
                    var risks = uses.Select(u => new FormDesignIssue("renamed_field_in_use", $"{u.Name} uses \"{label}\" and may stop finding it.", FormDesignDocument.Id(field), FormDesignIssue.Warning)).ToList();
                    if (document.IsPublished && !FormFieldType.IsStatic(FormDesignDocument.TypeOf(field)))
                        risks.Add(new FormDesignIssue("renamed_field_has_entries", $"The form is published: values already saved under \"{label}\" will show as empty under the new name.", FormDesignDocument.Id(field), FormDesignIssue.Warning));
                    if (risks.Count > 0 && change.ForceRename != true)
                        throw new FormDesignException(422, "rename_needs_force",
                            $"Renaming \"{label}\" breaks things (see issues). Tell the person; if they still want it, send force_rename: true.",
                            new JsonObject { ["issues"] = Json(risks) });
                    warnings.AddRange(risks);
                }
            }
        }

        var made = document.Apply(change);
        var issues = await IssuesAsync(document, cancellationToken);
        // Only what this change broke blocks it; older problems are reported, not held against it.
        var broken = issues.Where(i => i.Severity == FormDesignIssue.Error && !before.Contains(i)).ToList();
        if (broken.Count > 0)
            throw new FormDesignException(422, "invalid", broken[0].Text, new JsonObject { ["issues"] = Json(broken) });
        if (document.IsPublished && !document.Fields.Any(f => !FormFieldType.IsStatic(FormDesignDocument.TypeOf(f))))
            throw FormDesignException.Invalid("A published form needs at least one field.");

        var json = document.ToJson();
        var saved = await _forms.UpdateFormAsync(loaded.FormId, Dto(json), json, cancellationToken);
        if (saved.Status == FormUpdateStatus.NameConflict)
            throw new FormDesignException(409, "name_conflict", "Another form has the same name.");
        if (saved.Status != FormUpdateStatus.Updated)
            throw FormDesignException.Invalid(saved.Message ?? "The form was not saved.");

        var live = workflows.Where(w => w.Published).Select(w => w.Name).ToList();
        var answer = new JsonObject();
        switch (op)
        {
            case "panel_add":
                answer["panel"] = document.DescribePanel(made!);
                break;
            case "field_add" or "field_update":
                answer["field"] = document.Describe(made!);
                break;
            case "field_move":
                answer["panels"] = document.DescribePanels();
                break;
            case "rules_set":
                answer["rules"] = JsonSerializer.SerializeToNode(document.Rules());
                break;
        }

        answer["etag"] = FormDesignDocument.Etag(json);
        answer["issues"] = Json([.. warnings, .. issues]);
        answer["live"] = live.Count > 0;
        var what = op switch
        {
            "panel_add" => $"Added the panel \"{change.Title?.Trim()}\"",
            "field_add" => $"Added \"{FormDesignDocument.LabelOf(made!)}\"",
            "field_update" => $"Changed \"{FormDesignDocument.LabelOf(made!)}\"",
            "field_remove" => $"Removed \"{removedLabel}\"",
            "field_move" => $"Moved \"{FormDesignDocument.LabelOf(made!)}\"",
            _ => "Set the rules",
        };
        answer["headline"] = $"{what} in \"{document.Name}\"" + (live.Count > 0 ? $"; live in {string.Join(", ", live)}." : ".");
        return answer;
    }

    public async Task<JsonObject> ValidateAsync(string formId, FormDesignValidateRequest request, CancellationToken cancellationToken = default)
    {
        var loaded = await LoadAsync(formId, cancellationToken);
        var document = loaded.Document;
        var issues = new List<FormDesignIssue>();
        var changes = request.Changes ?? [];
        if (changes.Count > 100)
            throw FormDesignException.Invalid("At most 100 changes at a time.");
        IReadOnlyList<FormDesignWorkflow>? workflows = null;
        for (var i = 0; i < changes.Count; i++)
        {
            try
            {
                if (changes[i].Op == "field_remove")
                {
                    var field = document.Field(changes[i].FieldId);
                    workflows ??= await _store.WorkflowsUsingAsync(loaded.FormId, cancellationToken);
                    var uses = await ExternalUsesAsync(loaded.FormId, FormDesignDocument.Id(field), FormDesignDocument.LabelOf(field), workflows, cancellationToken);
                    if (uses.Count > 0)
                        throw FormDesignDocument.InUse(FormDesignDocument.LabelOf(field), uses);
                }

                document.Apply(changes[i]);
            }
            catch (FormDesignException ex)
            {
                issues.Add(new FormDesignIssue(ex.Code, $"Change {i + 1} ({changes[i].Op}): {ex.Message}"));
            }
        }

        issues.AddRange(await IssuesAsync(document, cancellationToken));
        var ok = issues.All(i => i.Severity != FormDesignIssue.Error);
        return new JsonObject
        {
            ["ok"] = ok,
            ["issues"] = Json(issues),
            ["etag"] = loaded.Etag,
            ["headline"] = ok ? "No errors. Nothing was changed." : "There are errors. Nothing was changed.",
        };
    }

    public async Task<JsonObject> PreviewAsync(string formId, FormDesignPreviewRequest request, CancellationToken cancellationToken = default)
    {
        var loaded = await LoadAsync(formId, cancellationToken);
        var answer = loaded.Document.Preview(request.Values ?? []);
        answer["headline"] = $"Preview of \"{loaded.Document.Name}\": {((JsonArray)answer["errors"]!).Count} error(s). Nothing was stored.";
        return answer;
    }

    public static FormDesignException Stale(string currentEtag) => new(
        409, "stale_etag", "The form changed since you read it. Read it again and apply your change to what is there now.",
        new JsonObject { ["current_etag"] = currentEtag });

    private static FormJsonDto Dto(string json)
    {
        using var parsed = JsonDocument.Parse(json);
        return FormJsonNormalizer.NormalizeForCreate(parsed.RootElement);
    }

    private static JsonNode Json(IEnumerable<FormDesignIssue> issues) => JsonSerializer.SerializeToNode(issues.ToList())!;

    private async Task<List<FormDesignIssue>> IssuesAsync(FormDesignDocument document, CancellationToken cancellationToken)
    {
        var issues = document.Validate();
        foreach (var field in document.Fields)
        {
            if (FormDesignDocument.LookupOf(field) is not { FormId.Length: > 0, Column.Length: > 0 } lookup)
                continue;
            var label = FormDesignDocument.LabelOf(field);
            var master = await _forms.GetByIdAsync(lookup.FormId, cancellationToken);
            if (master == null)
            {
                issues.Add(new FormDesignIssue("lookup_form_missing", $"{label}: the lookup form does not exist.", FormDesignDocument.Id(field)));
                continue;
            }

            var controls = await _forms.GetControlsAsync(master.Id, cancellationToken);
            if (controls is { Controls.Count: > 0 } && !controls.Controls.Any(c => c.JsonId == lookup.Column || string.Equals(c.Name, lookup.Column, StringComparison.OrdinalIgnoreCase)))
                issues.Add(new FormDesignIssue("lookup_column_missing", $"{label}: the lookup form has no such column.", FormDesignDocument.Id(field)));
        }

        return issues;
    }

    private async Task<List<FormFieldUse>> ExternalUsesAsync(
        string formId, string fieldId, string label, IReadOnlyList<FormDesignWorkflow> workflows, CancellationToken cancellationToken)
    {
        var uses = new List<FormFieldUse>();
        var names = new List<string> { label };
        var controls = await _forms.GetControlsAsync(formId, cancellationToken);
        if (controls?.Controls.FirstOrDefault(c => c.JsonId == fieldId)?.ColumnName is { Length: > 0 } column)
            names.Add(column);

        foreach (var workflow in workflows)
        {
            if (Mentions(workflow.Json, fieldId, names, out var inAgentStep))
                uses.Add(inAgentStep
                    ? new FormFieldUse("agent_mapping", workflow.WorkflowId.ToString("D"), $"Agent step in workflow {workflow.Name}")
                    : new FormFieldUse("workflow", workflow.WorkflowId.ToString("D"), $"Workflow {workflow.Name}"));
        }

        foreach (var report in await _store.ReportsUsingAsync(formId, cancellationToken))
        {
            if (Mentions(report.Json, fieldId, names, out _))
                uses.Add(new FormFieldUse("report", report.ReportId.ToString("D"), $"Report {report.Name}"));
        }

        return uses;
    }

    /// <summary>
    /// Whether a stored definition names the field: its id anywhere, or its label or column as the value of a key about a
    /// field or column (or as an entry of such a list).
    /// </summary>
    public static bool Mentions(string json, string fieldId, IReadOnlyList<string> names, out bool inAgentStep)
    {
        var found = false;
        var agent = false;
        var id = new Regex($"(?<![A-Za-z0-9_-]){Regex.Escape(fieldId)}(?![A-Za-z0-9_-])", RegexOptions.None, TimeSpan.FromSeconds(1));

        void Walk(JsonNode? node, string key, bool underAgent)
        {
            switch (node)
            {
                case JsonObject o:
                    foreach (var (name, child) in o)
                    {
                        if (id.IsMatch(name))
                            Hit(underAgent);
                        Walk(child, name, underAgent || name.Contains("agent", StringComparison.OrdinalIgnoreCase));
                    }

                    break;
                case JsonArray a:
                    foreach (var child in a)
                        Walk(child, key, underAgent);
                    break;
                case JsonValue v when v.TryGetValue<string>(out var text):
                    var aboutFields = key.Contains("field", StringComparison.OrdinalIgnoreCase) || key.Contains("column", StringComparison.OrdinalIgnoreCase);
                    if (id.IsMatch(text) || (aboutFields && names.Contains(text, StringComparer.OrdinalIgnoreCase)))
                        Hit(underAgent);
                    break;
            }
        }

        void Hit(bool underAgent)
        {
            found = true;
            agent |= underAgent;
        }

        try
        {
            if (fieldId.Length > 0)
                Walk(JsonNode.Parse(json), "", false);
        }
        catch (JsonException)
        {
            found = id.IsMatch(json);
        }

        inAgentStep = agent;
        return found;
    }
}
