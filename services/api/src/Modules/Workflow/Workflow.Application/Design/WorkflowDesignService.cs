using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Workflows.AgentUse;
using static SaaSApp.Workflow.Application.Workflows.AgentUse.AgentUseJson;

namespace SaaSApp.Workflow.Application.Design;

/// <summary>An answer of the design service: HTTP status, body (snake_case) and the definition's entity tag.</summary>
public sealed record DesignResult(int Status, JsonObject Body, string? ETag = null)
{
    public bool Ok => Status is >= 200 and < 300;
}

public interface IWorkflowDesignService
{
    Task<DesignResult> NewAsync(DesignNewWorkflowRequest request, Guid userId, CancellationToken cancellationToken = default);
    Task<DesignResult> GetAsync(Guid workflowId, CancellationToken cancellationToken = default);
    Task<DesignResult> AddStepAsync(Guid workflowId, string? ifMatch, DesignStepAddRequest request, CancellationToken cancellationToken = default);
    Task<DesignResult> UpdateStepAsync(Guid workflowId, string? ifMatch, string stepId, DesignStepUpdateRequest request, CancellationToken cancellationToken = default);
    Task<DesignResult> RemoveStepAsync(Guid workflowId, string? ifMatch, string stepId, bool reconnect, CancellationToken cancellationToken = default);
    Task<DesignResult> MoveStepAsync(Guid workflowId, string? ifMatch, string stepId, DesignStepMoveRequest request, CancellationToken cancellationToken = default);
    Task<DesignResult> ConnectAsync(Guid workflowId, string? ifMatch, DesignConnectRequest request, CancellationToken cancellationToken = default);
    Task<DesignResult> DisconnectAsync(Guid workflowId, string? ifMatch, string connectionId, CancellationToken cancellationToken = default);
    Task<DesignResult> SetAssigneesAsync(Guid workflowId, string? ifMatch, string stepId, DesignAssigneesRequest request, CancellationToken cancellationToken = default);
    Task<DesignResult> ValidateAsync(Guid workflowId, DesignValidateRequest? request, CancellationToken cancellationToken = default);
    Task<DesignResult> PreviewAsync(Guid workflowId, DesignPreviewRequest? request, CancellationToken cancellationToken = default);

    /// <summary>Null when publish may go ahead; else 409 <c>stale_etag</c> or 422 <c>has_issues</c>.</summary>
    Task<DesignResult?> CheckPublishAsync(Guid workflowId, string? ifMatch, CancellationToken cancellationToken = default);

    /// <summary>Null when <paramref name="ifMatch"/> is absent or current; else 409 <c>stale_etag</c>.</summary>
    Task<DesignResult?> CheckETagAsync(Guid workflowId, string? ifMatch, CancellationToken cancellationToken = default);
}

/// <summary>
/// Step-level workflow design (contracts/workflows/design-api.md): loads the stored designer JSON, applies one operation, lays the canvas out,
/// checks it and saves through the editor's own create and update commands (<see cref="IAgentUseWorkflowStore"/>), so every side effect of a
/// save in the editor happens here too.
/// </summary>
public sealed class WorkflowDesignService : IWorkflowDesignService
{
    // One design write per workflow at a time in this process; the entity tag catches changes made elsewhere.
    private static readonly ConcurrentDictionary<Guid, SemaphoreSlim> Locks = new();

    private readonly IAgentUseWorkflowStore _store;
    private readonly IWorkflowDesignDirectory _directory;

    public WorkflowDesignService(IAgentUseWorkflowStore store, IWorkflowDesignDirectory directory)
    {
        _store = store;
        _directory = directory;
    }

    private sealed record Loaded(AgentUseWorkflowRecord Record, JsonObject Root, IReadOnlyList<AgentUseFormControl>? Controls);

    private static DesignResult Error(int status, string error, string message, JsonArray? issues = null, string? currentETag = null)
    {
        var body = new JsonObject { ["error"] = error, ["message"] = message };
        if (issues != null)
            body["issues"] = issues;
        if (currentETag != null)
            body["current_etag"] = currentETag;
        return new DesignResult(status, body);
    }

    private static DesignResult Refused(DesignRefusedException ex) =>
        Error(ex.Status, ex.Error, ex.Message, new JsonArray(new JsonObject { ["path"] = ex.Path, ["message"] = ex.Message }));

    private static DesignResult Stale(string? json) => Error(
        409, "stale_etag", "The workflow changed since you read it. Read the design again and repeat your change.", currentETag: WorkflowDesignETag.Of(json));

    private async Task<(Loaded? Value, DesignResult? Error)> LoadAsync(Guid workflowId, CancellationToken ct)
    {
        var record = await _store.GetWorkflowAsync(workflowId, ct);
        if (record == null)
            return (null, Error(404, "workflow_not_found", "That workflow does not exist or was deleted."));
        JsonObject? root = null;
        try
        {
            root = string.IsNullOrWhiteSpace(record.Json) ? null : JsonNode.Parse(record.Json) as JsonObject;
        }
        catch (JsonException)
        {
        }

        if (root == null)
            return (null, Error(422, "no_design", $"\"{record.Name}\" has no saved steps that could be read. Open it in the editor and save it once."));
        var formId = AgentUseBuilder.InitiateUsing(root).FormId;
        var controls = formId == null ? null : await _store.FormControlsAsync(formId, ct);
        return (new Loaded(record, root, controls), null);
    }

    private static string EditorUrl(Guid workflowId) => $"/workflow-builder/{workflowId:D}";

    // ------------------------------------------------------------------------------------------------ read

    public async Task<DesignResult> GetAsync(Guid workflowId, CancellationToken cancellationToken = default)
    {
        var (loaded, error) = await LoadAsync(workflowId, cancellationToken);
        if (error != null)
            return error;
        var etag = WorkflowDesignETag.Of(loaded!.Record.Json);
        var document = new WorkflowDesignDocument(loaded.Root, loaded.Controls);
        var (type, formId) = AgentUseBuilder.InitiateUsing(loaded.Root);
        var body = new JsonObject
        {
            ["workflow_id"] = workflowId.ToString("D"),
            ["name"] = loaded.Record.Name,
            ["state"] = loaded.Record.Live ? "published" : "draft",
            ["live"] = loaded.Record.Live,
            ["etag"] = etag,
            ["start"] = new JsonObject { ["initiate_using"] = type, ["form_id"] = formId },
            ["form_fields"] = loaded.Controls == null
                ? null
                : new JsonArray(loaded.Controls.Select(c => (JsonNode)new JsonObject { ["id"] = c.Id, ["label"] = c.Label, ["type"] = c.Type }).ToArray()),
            ["steps"] = await StepsAsync(document, cancellationToken),
            ["issues"] = DesignIssue.ToJson(WorkflowDesignChecks.Run(loaded.Root, loaded.Controls)),
            ["open_requests"] = await _directory.CountOpenRequestsAsync(workflowId, cancellationToken),
            ["editor_url"] = EditorUrl(workflowId),
        };
        return new DesignResult(200, body, etag);
    }

    private async Task<JsonArray> StepsAsync(WorkflowDesignDocument document, CancellationToken ct)
    {
        static IEnumerable<string> Strings(JsonObject? settings, string name) =>
            (Get(settings, name) as JsonArray ?? new JsonArray()).Select(n => n is JsonValue v && v.TryGetValue<string>(out var s) ? s : n?.ToJsonString()).Where(s => s != null)!;

        var users = await _directory.FindUsersAsync(document.Blocks.SelectMany(b => Strings(Settings(b), "users")).Distinct().ToList(), ct);
        var groups = await _directory.FindGroupsAsync(document.Blocks.SelectMany(b => Strings(Settings(b), "groups")).Distinct().ToList(), ct);
        var steps = new JsonArray();
        foreach (var block in document.Blocks)
        {
            var settings = Settings(block);
            var type = WorkflowDesignDocument.PlainType(block);
            var assignees = new JsonArray();
            foreach (var id in Strings(settings, "users"))
                assignees.Add(new JsonObject { ["kind"] = "user", ["id"] = id, ["name"] = users.TryGetValue(id, out var u) ? u.Name : null });
            foreach (var id in Strings(settings, "groups"))
                assignees.Add(new JsonObject { ["kind"] = "group", ["id"] = id, ["name"] = groups.TryGetValue(id, out var g) ? g.Name : null });
            if (Get(settings, "isDynamicUserEnabled") is JsonValue d && d.TryGetValue<bool>(out var on) && on)
                assignees.Add(new JsonObject { ["kind"] = "form_field", ["field"] = Str(settings, "dynamicUserField") });

            var plain = new JsonObject();
            if (type == WorkflowStepTypes.Condition)
            {
                var conditions = Get(settings, "conditions") as JsonObject;
                plain["match"] = (Str(conditions, "groupLogic") ?? "ALL").ToLowerInvariant();
                plain["rules"] = new JsonArray(Objects(Get(conditions, "condition") as JsonArray).Select(r => (JsonNode)new JsonObject
                {
                    ["field"] = Str(r, "name"),
                    ["op"] = Str(r, "logic"),
                    ["value"] = Get(r, "value")?.DeepClone(),
                    ["value_is_field"] = Get(r, "fieldValue")?.DeepClone() ?? false,
                }).ToArray());
            }
            else if (type == WorkflowStepTypes.Approval)
            {
                plain["convert_attachments_to_pdf"] = Get(settings, "convertAttachmentsToPdf")?.DeepClone() ?? false;
                plain["document_sign"] = Get(settings, "documentSign")?.DeepClone() ?? false;
            }
            else if (type == WorkflowStepTypes.Agent && AgentNode(block) is { } node)
            {
                plain["agent_slug"] = Str(node, "agentSlug");
                plain["version_policy"] = Str(node, "versionPolicy");
            }

            steps.Add(new JsonObject
            {
                ["step_id"] = Id(block),
                ["type"] = type,
                ["name"] = StepName(block),
                ["settings"] = plain,
                ["assignees"] = assignees,
                ["ways_out"] = new JsonArray(document.Outgoing(Id(block) ?? string.Empty)
                    .Select(r => (JsonNode)new JsonObject { ["way_out"] = RuleAction(r), ["to_step_id"] = RuleTo(r), ["connection_id"] = Id(r) }).ToArray()),
            });
        }

        return steps;
    }

    // ------------------------------------------------------------------------------------------------ new

    public async Task<DesignResult> NewAsync(DesignNewWorkflowRequest request, Guid userId, CancellationToken cancellationToken = default)
    {
        var name = request.Name?.Trim();
        if (string.IsNullOrEmpty(name) || name.Length > 120)
            return Refused(new DesignRefusedException("Give the workflow a name of 1 to 120 characters.", "name"));
        var kind = request.Start?.Kind?.Trim().ToLowerInvariant();
        var formId = string.IsNullOrWhiteSpace(request.Start?.FormId) ? null : request.Start!.FormId!.Trim();
        var repositoryId = string.IsNullOrWhiteSpace(request.Start?.RepositoryId) ? null : request.Start!.RepositoryId!.Trim();
        var (initiateType, toolType) = kind switch
        {
            "form" => ("FORM", "form_submission"),
            "document" => ("DOCUMENT", "form_submission"),
            "email" => ("EMAIL", "gmail"),
            "manual" => ("DOCUMENT_FORM", "manual_user"),
            _ => (null, null),
        };
        if (initiateType == null)
            return Refused(new DesignRefusedException("start.kind is form, document, email or manual.", "start.kind"));
        if (kind == "form" && formId == null)
            return Refused(new DesignRefusedException("A form workflow needs start.form_id.", "start.form_id"));
        if (kind == "document" && repositoryId == null)
            return Refused(new DesignRefusedException("A document workflow needs start.repository_id.", "start.repository_id"));
        if (formId != null && await _store.FormControlsAsync(formId, cancellationToken) == null)
            return Error(404, "form_not_found", "That form does not exist.");
        if (await _store.WorkflowNameTakenAsync(name, cancellationToken))
            return Error(409, "workflow_name_taken", $"A workflow named \"{name}\" already exists. Choose another name.");

        var user = userId.ToString("D");
        var shortName = new string((name.Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "FLOW").Where(char.IsLetterOrDigit).Take(10).ToArray()).ToUpperInvariant();
        var root = new JsonObject
        {
            ["blocks"] = new JsonArray(),
            ["blockStatus"] = 0,
            ["hasSLASettings"] = 0,
            ["initiateUserDomain"] = new JsonArray(),
            ["layoutVersion"] = 2,
            ["masterFormIds"] = new JsonArray(),
            ["mlPredictions"] = new JsonArray(),
            ["modifiedBlockIds"] = new JsonArray(),
            ["rules"] = new JsonArray(),
            ["settings"] = new JsonObject
            {
                ["general"] = new JsonObject
                {
                    ["name"] = name,
                    ["description"] = request.Description?.Trim() ?? string.Empty,
                    ["coordinator"] = new JsonArray(),
                    ["fileSize"] = 20,
                    ["initiateUsing"] = new JsonObject { ["type"] = initiateType, ["formId"] = formId, ["repositoryId"] = repositoryId },
                    ["isStageBased"] = 0,
                    ["kanbanSettings"] = new JsonArray(),
                    ["linkMasterFormId"] = 0,
                    ["ocr"] = new JsonObject { ["credit"] = 0, ["required"] = false },
                    ["requestTabs"] = new JsonArray(),
                    ["scheduleReport"] = new JsonObject(),
                    ["shortName"] = shortName.Length == 0 ? "FLOW" : shortName,
                    ["slaRules"] = new JsonArray(),
                    ["superuser"] = new JsonArray(user),
                    ["verifiedDocument"] = new JsonArray(),
                },
                ["publish"] = new JsonObject { ["publishOption"] = "DRAFT", ["publishSchedule"] = string.Empty, ["unpublishSchedule"] = string.Empty },
            },
        };
        var document = new WorkflowDesignDocument(root);
        document.CreateStartAndEnd();
        var start = document.Block("start");
        Set(Settings(start)!, "toolType", toolType);
        // The creator may start requests until the start step's people are changed.
        document.SetPeople(start, new DesignStepPeople(new[] { user }, Array.Empty<string>(), null));
        WorkflowDesignLayout.Apply(document);

        Guid workflowId;
        try
        {
            workflowId = await _store.CreateWorkflowAsync(name, root, cancellationToken);
        }
        catch (InvalidOperationException ex)
        {
            return Refused(new DesignRefusedException(ex.Message, "workflow"));
        }

        var read = await GetAsync(workflowId, cancellationToken);
        return read.Ok ? read with { Status = 201 } : read;
    }

    // ------------------------------------------------------------------------------------------------ writes

    private async Task<DesignResult> WriteAsync(
        Guid workflowId,
        string? ifMatch,
        Func<WorkflowDesignDocument, Task<Func<JsonArray, JsonObject>>> operation,
        CancellationToken ct)
    {
        var given = WorkflowDesignETag.FromHeader(ifMatch);
        if (given == null)
            return Refused(new DesignRefusedException("Send the etag of the design you read (If-Match).", "etag"));
        var gate = Locks.GetOrAdd(workflowId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(ct);
        try
        {
            var (loaded, error) = await LoadAsync(workflowId, ct);
            if (error != null)
                return error;
            if (!WorkflowDesignETag.Matches(given, loaded!.Record.Json))
                return Stale(loaded.Record.Json);

            var before = (JsonObject)loaded.Root.DeepClone();
            var document = new WorkflowDesignDocument(loaded.Root, loaded.Controls);
            var answer = await operation(document);
            WorkflowDesignLayout.Apply(document);
            var issues = WorkflowDesignChecks.Run(document.Root, loaded.Controls);

            // A published workflow takes new requests at once: a change may not add a problem to it.
            if (loaded.Record.Live)
            {
                var old = WorkflowDesignChecks.Run(before, loaded.Controls).Select(i => (i.StepId, i.Code, i.Text)).ToHashSet();
                var added = issues.Where(i => i.Severity == "error" && !old.Contains((i.StepId, i.Code, i.Text))).ToList();
                if (added.Count > 0)
                    return Error(422, "invalid", "The workflow is published and this change would break it. Nothing was saved.", DesignIssue.ToJson(added));
            }

            // The stored publish option follows the real state, so saving never publishes or unpublishes.
            KeepState(document.Root, loaded.Record.Live);
            try
            {
                if (!await _store.UpdateWorkflowAsync(workflowId, document.Root, ct))
                    return Error(404, "workflow_not_found", "That workflow does not exist or was deleted.");
            }
            catch (InvalidOperationException ex)
            {
                return Refused(new DesignRefusedException(ex.Message, "workflow"));
            }

            var saved = await _store.GetWorkflowAsync(workflowId, ct);
            var etag = WorkflowDesignETag.Of(saved?.Json);
            var body = answer(await StepsAsync(document, ct));
            body["etag"] = etag;
            body["issues"] = DesignIssue.ToJson(issues);
            body["live"] = loaded.Record.Live;
            return new DesignResult(200, body, etag);
        }
        catch (DesignRefusedException ex)
        {
            return Refused(ex);
        }
        finally
        {
            gate.Release();
        }
    }

    public static void KeepState(JsonObject root, bool live)
    {
        if (Get(root, "settings") is not JsonObject settings)
        {
            settings = new JsonObject();
            Set(root, "settings", settings);
        }

        if (Get(settings, "publish") is not JsonObject publish)
        {
            publish = new JsonObject();
            Set(settings, "publish", publish);
        }

        Set(publish, "publishOption", live ? "PUBLISHED" : "DRAFT");
    }

    private static JsonNode? StepOf(JsonArray steps, string? stepId) =>
        steps.FirstOrDefault(s => SameId(s?["step_id"]?.GetValue<string>(), stepId))?.DeepClone();

    public Task<DesignResult> AddStepAsync(Guid workflowId, string? ifMatch, DesignStepAddRequest request, CancellationToken cancellationToken = default) =>
        WriteAsync(workflowId, ifMatch, async document =>
        {
            var block = document.AddStep(request.Type, request.Name, request.AfterStepId, request.WayOut, request.Settings);
            if (request.Assignees is { Count: > 0 })
                document.SetPeople(block, await PeopleAsync(document, request.Assignees, cancellationToken));
            var id = Id(block);
            return steps => new JsonObject { ["step"] = StepOf(steps, id) };
        }, cancellationToken);

    public Task<DesignResult> UpdateStepAsync(Guid workflowId, string? ifMatch, string stepId, DesignStepUpdateRequest request, CancellationToken cancellationToken = default) =>
        WriteAsync(workflowId, ifMatch, document =>
        {
            var id = Id(document.UpdateStep(stepId, request.Name, request.Settings));
            return Task.FromResult<Func<JsonArray, JsonObject>>(steps => new JsonObject { ["step"] = StepOf(steps, id) });
        }, cancellationToken);

    public Task<DesignResult> RemoveStepAsync(Guid workflowId, string? ifMatch, string stepId, bool reconnect, CancellationToken cancellationToken = default) =>
        WriteAsync(workflowId, ifMatch, document =>
        {
            var block = document.Block(stepId);
            var removed = new JsonObject { ["step_id"] = Id(block), ["name"] = StepName(block) };
            document.RemoveStep(stepId, reconnect);
            return Task.FromResult<Func<JsonArray, JsonObject>>(_ => new JsonObject { ["removed"] = removed });
        }, cancellationToken);

    public Task<DesignResult> MoveStepAsync(Guid workflowId, string? ifMatch, string stepId, DesignStepMoveRequest request, CancellationToken cancellationToken = default) =>
        WriteAsync(workflowId, ifMatch, document =>
        {
            document.MoveStep(stepId, request.AfterStepId, request.WayOut);
            return Task.FromResult<Func<JsonArray, JsonObject>>(steps => new JsonObject { ["steps"] = steps.DeepClone() });
        }, cancellationToken);

    public Task<DesignResult> ConnectAsync(Guid workflowId, string? ifMatch, DesignConnectRequest request, CancellationToken cancellationToken = default) =>
        WriteAsync(workflowId, ifMatch, document =>
        {
            var id = Id(document.Connect(request.FromStepId, request.WayOut, request.ToStepId));
            return Task.FromResult<Func<JsonArray, JsonObject>>(_ => new JsonObject { ["connection_id"] = id });
        }, cancellationToken);

    public Task<DesignResult> DisconnectAsync(Guid workflowId, string? ifMatch, string connectionId, CancellationToken cancellationToken = default) =>
        WriteAsync(workflowId, ifMatch, document =>
        {
            document.Disconnect(connectionId);
            return Task.FromResult<Func<JsonArray, JsonObject>>(_ => new JsonObject { ["removed_connection_id"] = connectionId });
        }, cancellationToken);

    public Task<DesignResult> SetAssigneesAsync(Guid workflowId, string? ifMatch, string stepId, DesignAssigneesRequest request, CancellationToken cancellationToken = default) =>
        WriteAsync(workflowId, ifMatch, async document =>
        {
            CheckPolicy(request.Policy, request.EscalateAfterHours != null || request.EscalateTo is { Count: > 0 });
            var block = document.Block(stepId);
            document.SetPeople(block, await PeopleAsync(document, request.Assignees, cancellationToken));
            var id = Id(block);
            return steps => new JsonObject { ["assignees"] = StepOf(steps, id)?["assignees"]?.DeepClone(), ["policy"] = "any_one" };
        }, cancellationToken);

    private static void CheckPolicy(string? policy, bool escalation)
    {
        if (policy != null && !string.Equals(policy, "any_one", StringComparison.OrdinalIgnoreCase))
            throw new DesignRefusedException("Only any_one works today: the first of the step's people who acts moves the request on.", "policy");
        if (escalation)
            throw new DesignRefusedException("Escalation is set as an SLA on the step, in the workflow editor.", "escalate_after_hours");
    }

    private async Task<DesignStepPeople> PeopleAsync(WorkflowDesignDocument document, IReadOnlyList<DesignAssignee>? assignees, CancellationToken ct)
    {
        if (assignees == null)
            throw new DesignRefusedException("Send the list of assignees.", "assignees");
        var users = new List<string>();
        var groups = new List<string>();
        string? field = null;
        foreach (var assignee in assignees)
        {
            switch (assignee.Kind?.Trim().ToLowerInvariant())
            {
                case "user" when !string.IsNullOrWhiteSpace(assignee.Id):
                    users.Add(assignee.Id.Trim());
                    break;
                case "group" when !string.IsNullOrWhiteSpace(assignee.Id):
                    groups.Add(assignee.Id.Trim());
                    break;
                case "form_field" when !string.IsNullOrWhiteSpace(assignee.Field) && field == null:
                    field = document.FormField(assignee.Field.Trim(), "assignees.field");
                    break;
                default:
                    throw new DesignRefusedException(
                        "Each assignee is {kind: user, id}, {kind: group, id} or one {kind: form_field, field}. Roles, the initiator and managers are not supported.",
                        "assignees");
            }
        }

        var foundUsers = await _directory.FindUsersAsync(users, ct);
        var foundGroups = await _directory.FindGroupsAsync(groups, ct);
        var unknown = users.Where(u => !foundUsers.ContainsKey(u)).Concat(groups.Where(g => !foundGroups.ContainsKey(g))).ToList();
        if (unknown.Count > 0)
            throw new DesignRefusedException($"Unknown users or groups: {string.Join(", ", unknown)}.", "assignees");
        return new DesignStepPeople(
            users.Select(u => foundUsers[u].Id.ToString("D")).Distinct().ToList(),
            groups.Select(g => foundGroups[g].Id.ToString("D")).Distinct().ToList(),
            field);
    }

    // ------------------------------------------------------------------------------------------------ validate, preview, publish

    public async Task<DesignResult> ValidateAsync(Guid workflowId, DesignValidateRequest? request, CancellationToken cancellationToken = default)
    {
        var (loaded, error) = await LoadAsync(workflowId, cancellationToken);
        if (error != null)
            return error;
        var document = new WorkflowDesignDocument((JsonObject)loaded!.Root.DeepClone(), loaded.Controls);
        var changes = request?.Changes ?? new List<DesignChange>();
        for (var i = 0; i < changes.Count; i++)
        {
            try
            {
                await ApplyAsync(document, changes[i], cancellationToken);
            }
            catch (DesignRefusedException ex)
            {
                return Refused(new DesignRefusedException($"Change {i + 1} cannot be applied: {ex.Message}", $"changes[{i}].{ex.Path}"));
            }
        }

        var issues = WorkflowDesignChecks.Run(document.Root, loaded.Controls);
        var body = new JsonObject
        {
            ["ok"] = issues.All(i => i.Severity != "error"),
            ["issues"] = DesignIssue.ToJson(issues),
            ["etag"] = WorkflowDesignETag.Of(loaded.Record.Json),
            ["live"] = loaded.Record.Live,
            ["name"] = loaded.Record.Name,
            ["open_requests"] = await _directory.CountOpenRequestsAsync(workflowId, cancellationToken),
        };
        // The MCP server reads this before it asks the person to publish: a refusal means do not ask.
        if (!body["ok"]!.GetValue<bool>() && changes.Count == 0)
            body["refusal"] = new JsonObject
            {
                ["status"] = 422,
                ["error"] = "has_issues",
                ["message"] = "The workflow has problems that must be fixed before it is published: "
                              + string.Join(" ", issues.Where(i => i.Severity == "error").Take(5).Select(i => i.Text)),
            };
        return new DesignResult(200, body);
    }

    private async Task ApplyAsync(WorkflowDesignDocument document, DesignChange change, CancellationToken ct)
    {
        switch (change.Op?.Trim().ToLowerInvariant())
        {
            case "step_add":
                var added = document.AddStep(change.Type, change.Name, change.AfterStepId, change.WayOut, change.Settings);
                if (change.Assignees is { Count: > 0 })
                    document.SetPeople(added, await PeopleAsync(document, change.Assignees, ct));
                break;
            case "step_update":
                document.UpdateStep(change.StepId, change.Name, change.Settings);
                break;
            case "step_remove":
                document.RemoveStep(change.StepId, change.Reconnect ?? true);
                break;
            case "step_move":
                document.MoveStep(change.StepId, change.AfterStepId, change.WayOut);
                break;
            case "connect":
                document.Connect(change.FromStepId, change.WayOut, change.ToStepId);
                break;
            case "disconnect":
                document.Disconnect(change.ConnectionId);
                break;
            case "assignees_set":
                CheckPolicy(change.Policy, false);
                document.SetPeople(document.Block(change.StepId), await PeopleAsync(document, change.Assignees, ct));
                break;
            default:
                throw new DesignRefusedException("op is step_add, step_update, step_remove, step_move, connect, disconnect or assignees_set.", "op");
        }
    }

    public async Task<DesignResult> PreviewAsync(Guid workflowId, DesignPreviewRequest? request, CancellationToken cancellationToken = default)
    {
        var (loaded, error) = await LoadAsync(workflowId, cancellationToken);
        if (error != null)
            return error;
        var preview = WorkflowDesignPreview.Run(loaded!.Root, loaded.Controls, request?.Sample);
        var steps = await StepsAsync(new WorkflowDesignDocument((JsonObject)loaded.Root.DeepClone(), loaded.Controls), cancellationToken);
        var path = new JsonArray();
        foreach (var step in preview.Path)
        {
            var assignees = StepOf(steps, step.StepId)?["assignees"] as JsonArray ?? new JsonArray();
            var names = assignees.Select(a => (JsonNode?)(a?["name"]?.GetValue<string>()
                ?? (a?["kind"]?.GetValue<string>() == "form_field" ? $"the person in field {a?["field"]?.GetValue<string>()}" : a?["id"]?.GetValue<string>()))).ToArray();
            path.Add(new JsonObject
            {
                ["step_id"] = step.StepId,
                ["name"] = step.Name,
                ["type"] = step.Type,
                ["assignees_resolved"] = new JsonArray(step.Type == WorkflowStepTypes.Approval ? names : Array.Empty<JsonNode?>()),
                ["way_out_taken"] = step.WayOut,
                ["why"] = step.Why,
            });
        }

        return new DesignResult(200, new JsonObject
        {
            ["path"] = path,
            ["ends_at"] = preview.EndsAt,
            ["warnings"] = new JsonArray(preview.Warnings.Select(w => (JsonNode?)w).ToArray()),
        });
    }

    public async Task<DesignResult?> CheckETagAsync(Guid workflowId, string? ifMatch, CancellationToken cancellationToken = default)
    {
        var given = WorkflowDesignETag.FromHeader(ifMatch);
        if (given == null)
            return null;
        var record = await _store.GetWorkflowAsync(workflowId, cancellationToken);
        return record == null || WorkflowDesignETag.Matches(given, record.Json) ? null : Stale(record.Json);
    }

    public async Task<DesignResult?> CheckPublishAsync(Guid workflowId, string? ifMatch, CancellationToken cancellationToken = default)
    {
        if (await CheckETagAsync(workflowId, ifMatch, cancellationToken) is { } stale)
            return stale;
        var (loaded, error) = await LoadAsync(workflowId, cancellationToken);
        // A missing workflow or one without designer steps publishes (or 404s) as before.
        if (error != null || !Objects(Blocks(loaded!.Root)).Any())
            return null;
        var errors = WorkflowDesignChecks.Run(loaded.Root, loaded.Controls).Where(i => i.Severity == "error").ToList();
        return errors.Count == 0
            ? null
            : Error(422, "has_issues", "The workflow has problems that must be fixed before it is published.", DesignIssue.ToJson(errors));
    }
}
