using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Api.Services.Requests;

/// <summary>A refusal with an MCP-style code: <c>{ error, message, issues? }</c> and an HTTP status.</summary>
public sealed class RequestRuleException(int status, string error, string message, IReadOnlyList<RequestIssue>? issues = null)
    : Exception(message)
{
    public int Status { get; } = status;
    public string Error { get; } = error;
    public IReadOnlyList<RequestIssue>? Issues { get; } = issues;

    public object Body() => Issues is { Count: > 0 }
        ? new { error = Error, message = Message, issues = Issues }
        : new { error = Error, message = Message };
}

public sealed record RequestIssue([property: JsonPropertyName("path")] string Path, [property: JsonPropertyName("message")] string Message);

/// <summary>One way out of the step: the action, where it goes and who gets it.</summary>
public sealed record RequestNextWay(
    [property: JsonPropertyName("action")] string Action,
    [property: JsonPropertyName("to_step")] string? ToStep,
    [property: JsonPropertyName("ends")] bool Ends,
    [property: JsonPropertyName("people")] IReadOnlyList<string> People,
    [property: JsonPropertyName("groups")] int Groups,
    [property: JsonPropertyName("needs_person")] bool NeedsPerson,
    [property: JsonPropertyName("asks")] IReadOnlyList<string> Asks);

public sealed record RequestNextStep(
    [property: JsonPropertyName("activity_id")] string ActivityId,
    [property: JsonPropertyName("step")] string? Step,
    [property: JsonPropertyName("yours")] bool Yours,
    [property: JsonPropertyName("assigned_to")] string? AssignedTo,
    [property: JsonPropertyName("ways_out")] IReadOnlyList<RequestNextWay> WaysOut);

public sealed record RequestNextRequest(
    [property: JsonPropertyName("id")] Guid Id,
    [property: JsonPropertyName("workflow_id")] Guid WorkflowId,
    [property: JsonPropertyName("workflow")] string Workflow,
    [property: JsonPropertyName("number")] string? Number,
    [property: JsonPropertyName("status")] string Status);

/// <summary>N-10: the request, the step(s) it waits at, and who gets it for each way out. <c>text</c> is one plain line.</summary>
public sealed record RequestNext(
    [property: JsonPropertyName("request")] RequestNextRequest Request,
    [property: JsonPropertyName("steps")] IReadOnlyList<RequestNextStep> Steps,
    [property: JsonPropertyName("needs_person")] bool NeedsPerson,
    [property: JsonPropertyName("text")] string Text)
{
    /// <summary>Set when an action was asked about and it would be refused: a confirmation must not be offered.</summary>
    [JsonPropertyName("refusal")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public RequestRefusal? Refusal { get; init; }
}

public sealed record RequestRefusal(
    [property: JsonPropertyName("status")] int Status,
    [property: JsonPropertyName("error")] string Error,
    [property: JsonPropertyName("message")] string Message);

public sealed record RequestNextMany(
    [property: JsonPropertyName("requests")] IReadOnlyList<RequestNext> Requests,
    [property: JsonPropertyName("not_found")] IReadOnlyList<Guid> NotFound,
    [property: JsonPropertyName("count")] int Count,
    [property: JsonPropertyName("needs_person")] bool NeedsPerson,
    [property: JsonPropertyName("text")] string Text);

public sealed record RequestFieldsResult(
    [property: JsonPropertyName("instance_id")] Guid InstanceId,
    [property: JsonPropertyName("updated")] IReadOnlyList<string> Updated,
    [property: JsonPropertyName("message")] string Message);

/// <summary>Whether a person may act, given the request's open steps and whether each waits for them.</summary>
public static class RequestStepRule
{
    public static bool MayAct(IEnumerable<(string ActivityId, bool Yours)> openSteps, string? activityId)
    {
        var open = openSteps.ToList();
        if (open.Count == 0)
            return true;
        var wanted = activityId?.Trim();
        return open.Any(s => s.Yours
            && (string.IsNullOrEmpty(wanted) || string.Equals(s.ActivityId, wanted, StringComparison.OrdinalIgnoreCase)));
    }

    /// <summary>
    /// Why <paramref name="action"/> must not be offered for confirmation: no open step waits for the person, or none of
    /// theirs has a way out for it. Null to go ahead (also when the request waits nowhere, or the step has no ways out to
    /// compare with). "Forward" needs no connection.
    /// </summary>
    public static RequestRefusal? Refusal(
        IReadOnlyList<(bool Yours, int Matching, IReadOnlyList<string> Actions)> openSteps, string? action, string name)
    {
        var wanted = action?.Trim();
        if (string.IsNullOrEmpty(wanted) || openSteps.Count == 0)
            return null;
        var mine = openSteps.Where(s => s.Yours).ToList();
        if (mine.Count == 0)
            return new RequestRefusal(403, "not_your_step",
                $"{name} is not waiting for you at this step, so nothing was changed. Check request_next to see who has it.");
        if (string.Equals(wanted, "Forward", StringComparison.OrdinalIgnoreCase)
            || mine.Any(s => s.Matching > 0 || s.Actions.Count == 0))
            return null;
        var offered = string.Join(", ", mine.SelectMany(s => s.Actions).Distinct(StringComparer.OrdinalIgnoreCase));
        return new RequestRefusal(422, "invalid",
            $"{name} has no way out called \"{wanted}\" at your step, so nothing was changed. Use one of: {offered}.");
    }

    /// <summary>The steps that wait for the person: what a call that names no step may mean.</summary>
    public static IReadOnlyList<string> Yours(IEnumerable<(string ActivityId, bool Yours)> openSteps) =>
        openSteps.Where(s => s.Yours).Select(s => s.ActivityId).ToList();
}

/// <summary>
/// Request rules for calls made with a key and for the MCP confirmations: what happens next (N-10), the password rule (N-07)
/// and the person's field corrections with the step's edit rules (N-09). Reads the request's open steps from
/// <c>workflow.transaction_{suffix}</c> (as <c>WorkflowAttachmentEditService</c> does) and the rules from the stored designs.
/// </summary>
public sealed class RequestActService
{
    /// <summary>Most requests a bulk call or bulk read may name (design open question 3).</summary>
    public const int MaxBulk = 50;

    private const int ActionStatusOpen = 0;

    private readonly IWorkflowRepository _workflows;
    private readonly IWorkflowJsonStorageService _workflowJson;
    private readonly IFormJsonStorageService _formJson;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IUserEmailLookup _users;
    private readonly IAgentFormStore _forms;

    public RequestActService(
        IWorkflowRepository workflows,
        IWorkflowJsonStorageService workflowJson,
        IFormJsonStorageService formJson,
        ITenantConnectionProvider connectionProvider,
        IUserEmailLookup users,
        IAgentFormStore forms)
    {
        _workflows = workflows;
        _workflowJson = workflowJson;
        _formJson = formJson;
        _connectionProvider = connectionProvider;
        _users = users;
        _forms = forms;
    }

    // ------------------------------------------------------------------------------------------------ N-10

    public async Task<RequestNext?> GetNextAsync(Guid instanceId, Guid userId, string? action, CancellationToken ct)
    {
        var instance = await _workflows.GetInstanceByIdAsync(instanceId, ct);
        if (instance is null)
            return null;

        var root = RequestDesignRules.Root(await _workflowJson.GetWorkflowJsonAsync(instance.WorkflowId, ct));
        var open = await OpenStepsAsync(instance.WorkflowId, instanceId, userId, ct);

        var ways = open.ToDictionary(
            s => s.ActivityId,
            s => RequestDesignRules.WaysFor(RequestDesignRules.WaysOut(root, s.ActivityId), action),
            StringComparer.OrdinalIgnoreCase);

        var ids = ways.Values.SelectMany(w => w).SelectMany(w => w.UserIds)
            .Select(id => Guid.TryParse(id, out var g) ? g : Guid.Empty)
            .Concat(open.Select(s => s.ActivityUserId ?? Guid.Empty))
            .Where(g => g != Guid.Empty)
            .Distinct()
            .ToList();
        var profiles = ids.Count == 0
            ? new Dictionary<Guid, UserProfileLookupDto>()
            : await _users.GetProfilesAsync(ids, ct);

        string Person(string id) =>
            Guid.TryParse(id, out var g) && profiles.TryGetValue(g, out var p) ? p.Email : id;

        var steps = open.Select(s => new RequestNextStep(
            s.ActivityId,
            RequestDesignRules.StepName(RequestDesignRules.Block(root, s.ActivityId)) ?? s.StageName,
            s.Yours,
            s.ActivityUserId is { } u && profiles.TryGetValue(u, out var assigned) ? assigned.Email : null,
            ways[s.ActivityId].Select(w => new RequestNextWay(
                w.Action,
                w.Ends ? null : w.ToStep,
                w.Ends,
                w.UserIds.Select(Person).ToList(),
                w.GroupIds.Count,
                w.AsksPassword,
                Asks(w))).ToList())).ToList();

        var request = new RequestNextRequest(
            instance.Id,
            instance.WorkflowId,
            instance.WorkflowName,
            instance.ReferenceNumber,
            instance.Status.ToString());
        var needsPerson = steps.Any(s => s.Yours && s.WaysOut.Any(w => w.NeedsPerson));
        var name = string.IsNullOrWhiteSpace(request.Number) ? "This request" : request.Number;
        var refusal = RequestStepRule.Refusal(
            open.Select(s => (
                s.Yours,
                ways[s.ActivityId].Count,
                (IReadOnlyList<string>)RequestDesignRules.WaysOut(root, s.ActivityId).Select(w => w.Action).ToList())).ToList(),
            action,
            name);
        return new RequestNext(request, steps, needsPerson, Text(request, steps)) { Refusal = refusal };
    }

    public async Task<RequestNextMany> GetNextManyAsync(IReadOnlyList<Guid> instanceIds, Guid userId, string? action, CancellationToken ct)
    {
        var found = new List<RequestNext>();
        var missing = new List<Guid>();
        foreach (var id in instanceIds.Distinct())
        {
            var next = await GetNextAsync(id, userId, action, ct);
            if (next is null)
                missing.Add(id);
            else
                found.Add(next);
        }

        var text = new StringBuilder();
        for (var i = 0; i < found.Count; i++)
            text.Append(i + 1).Append(". ").Append(found[i].Text).Append('\n');
        if (missing.Count > 0)
            text.Append("Not found: ").Append(string.Join(", ", missing)).Append('.');
        return new RequestNextMany(found, missing, found.Count, found.Any(f => f.NeedsPerson), text.ToString().TrimEnd());
    }

    private static IReadOnlyList<string> Asks(RequestWayOut w)
    {
        var asks = new List<string>();
        if (w.AsksPassword) asks.Add("password");
        if (w.AsksRemarks) asks.Add("remarks");
        if (w.AsksConfirm) asks.Add("confirm");
        if (w.AsksSignature) asks.Add("signature");
        return asks;
    }

    /// <summary>"PR-12 (Purchase), at Manager approval: Approve → Finance (a@example.com); Reject → ends the request."</summary>
    private static string Text(RequestNextRequest request, IReadOnlyList<RequestNextStep> steps)
    {
        var name = string.IsNullOrWhiteSpace(request.Number) ? $"Request {request.Id}" : request.Number;
        var sb = new StringBuilder($"{name} ({request.Workflow})");
        if (steps.Count == 0)
            return sb.Append(request.Status == "Completed" ? ": finished." : ": not waiting at any step.").ToString();

        foreach (var step in steps)
        {
            sb.Append(", at ").Append(step.Step ?? "a step");
            if (step.AssignedTo is not null)
                sb.Append(" (").Append(step.AssignedTo).Append(')');
            if (step.WaysOut.Count == 0)
            {
                sb.Append(": no way out matches.");
                continue;
            }
            sb.Append(": ");
            sb.Append(string.Join("; ", step.WaysOut.Select(w =>
            {
                var who = w.Ends
                    ? "ends the request"
                    : $"{w.ToStep ?? "next step"} ({People(w)})";
                return $"{w.Action} → {who}{(w.NeedsPerson ? " [asks for the password: act in EZOFIS]" : "")}";
            })));
            sb.Append('.');
        }
        return sb.ToString();
    }

    private static string People(RequestNextWay w)
    {
        var parts = new List<string>(w.People);
        if (w.Groups > 0)
            parts.Add(w.Groups == 1 ? "a group" : $"{w.Groups} groups");
        return parts.Count == 0 ? "people chosen when it moves" : string.Join(", ", parts);
    }

    // ------------------------------------------------------------------------------------------------ N-07

    /// <summary>
    /// N-07: refuses (409 <c>action_needs_person</c>) when the web app would ask this person's password before the action:
    /// the connection for <paramref name="action"/> from the step (<paramref name="activityId"/>, else the person's open steps)
    /// has Password on. Called only for key calls; the browser keeps asking for the password itself.
    /// </summary>
    public async Task EnsureNoPasswordAsync(Guid instanceId, string? activityId, string? action, Guid userId, CancellationToken ct)
    {
        var instance = await _workflows.GetInstanceByIdAsync(instanceId, ct);
        if (instance is null)
            return; // The action itself answers "not found".

        var root = RequestDesignRules.Root(await _workflowJson.GetWorkflowJsonAsync(instance.WorkflowId, ct));
        if (root is null)
            return;

        IEnumerable<string> blocks;
        if (!string.IsNullOrWhiteSpace(activityId))
        {
            blocks = [activityId.Trim()];
        }
        else
        {
            var open = await OpenStepsAsync(instance.WorkflowId, instanceId, userId, ct);
            var mine = open.Where(s => s.Yours).ToList();
            blocks = (mine.Count > 0 ? mine : open).Select(s => s.ActivityId);
        }

        if (blocks.Any(b => RequestDesignRules.AsksPassword(root, b, action)))
        {
            var what = string.IsNullOrWhiteSpace(action) ? "acting on" : $"\"{action.Trim()}\" on";
            var name = string.IsNullOrWhiteSpace(instance.ReferenceNumber) ? "this request" : instance.ReferenceNumber;
            throw new RequestRuleException(
                StatusCodes.Status409Conflict,
                "action_needs_person",
                $"This step asks for your password in EZOFIS before {what} {name}. Open the request in EZOFIS and act there.");
        }
    }

    // ------------------------------------------------------------------------------------------------ your step

    /// <summary>
    /// A key call may act only where the request waits for this person (themselves or a group of theirs): 403
    /// <c>not_your_step</c> otherwise, also for admins. A request with no open step is left to the action to answer.
    /// </summary>
    public async Task EnsureYourStepAsync(Guid instanceId, string? activityId, Guid userId, CancellationToken ct)
    {
        var instance = await _workflows.GetInstanceByIdAsync(instanceId, ct);
        if (instance is null)
            return; // The action itself answers "not found".

        var open = await OpenStepsAsync(instance.WorkflowId, instanceId, userId, ct);
        if (RequestStepRule.MayAct(open.Select(s => (s.ActivityId, s.Yours)), activityId))
            return;

        var name = string.IsNullOrWhiteSpace(instance.ReferenceNumber) ? "This request" : instance.ReferenceNumber;
        throw new RequestRuleException(
            StatusCodes.Status403Forbidden,
            "not_your_step",
            $"{name} is not waiting for you at this step, so nothing was changed. Check request_next to see who has it.");
    }

    /// <summary>
    /// The step a key call means when it names none: the one open step that waits for this person. 403
    /// <c>not_your_step</c> when none does, 422 when several do or the request waits nowhere. Null when the request does
    /// not exist (the action itself answers "not found").
    /// </summary>
    public async Task<string?> ResolveYourStepAsync(Guid instanceId, Guid userId, CancellationToken ct)
    {
        var instance = await _workflows.GetInstanceByIdAsync(instanceId, ct);
        if (instance is null)
            return null;

        var open = await OpenStepsAsync(instance.WorkflowId, instanceId, userId, ct);
        var mine = RequestStepRule.Yours(open.Select(s => (s.ActivityId, s.Yours)));
        if (mine.Count == 1)
            return mine[0];

        var name = string.IsNullOrWhiteSpace(instance.ReferenceNumber) ? "This request" : instance.ReferenceNumber;
        if (mine.Count == 0 && open.Count > 0)
            throw new RequestRuleException(
                StatusCodes.Status403Forbidden,
                "not_your_step",
                $"{name} is not waiting for you at this step, so nothing was changed. Check request_next to see who has it.");

        var why = mine.Count == 0
            ? $"{name} is not waiting at any step, so nothing was changed."
            : $"{name} waits for you at more than one step, so nothing was changed. Send activityid with one of: {string.Join(", ", mine)}.";
        throw new RequestRuleException(
            StatusCodes.Status422UnprocessableEntity, "invalid", why, [new RequestIssue("body.activityid", why)]);
    }

    /// <summary>
    /// The older act routes (approve, reject, actions) for a signed-in person: only someone the request waits for, or an
    /// admin. 403 <c>not_your_step</c> otherwise.
    /// </summary>
    public async Task EnsureMayUseOlderActAsync(Guid instanceId, Guid userId, bool isAdmin, CancellationToken ct)
    {
        if (!isAdmin)
            await EnsureYourStepAsync(instanceId, null, userId, ct);
    }

    // ------------------------------------------------------------------------------------------------ N-09

    /// <summary>
    /// N-09: a person corrects form values on a request in their inbox, under the step's edit rules (form settings first,
    /// then the step's Security &amp; Form Access, as the web app). Keys are field ids or labels. Nothing moves the request.
    /// </summary>
    public async Task<RequestFieldsResult> UpdateFieldsAsync(
        Guid workflowId,
        Guid instanceId,
        Guid userId,
        IReadOnlyDictionary<string, JsonElement> fields,
        CancellationToken ct)
    {
        if (fields.Count == 0)
            throw new RequestRuleException(StatusCodes.Status422UnprocessableEntity, "invalid", "Send at least one field in \"fields\".");
        if (fields.Count > 200)
            throw new RequestRuleException(StatusCodes.Status422UnprocessableEntity, "invalid", "Send at most 200 fields at a time.");

        var instance = await _workflows.GetInstanceByIdAsync(instanceId, ct);
        if (instance is null || instance.WorkflowId != workflowId)
            throw new RequestRuleException(StatusCodes.Status404NotFound, "not_found", "Request not found.");

        var mine = (await OpenStepsAsync(workflowId, instanceId, userId, ct)).Where(s => s.Yours).ToList();
        if (mine.Count == 0)
            throw new RequestRuleException(StatusCodes.Status403Forbidden, "forbidden",
                "You can change a request's fields only while it waits for you in your inbox.");

        var target = await _forms.ResolveTargetAsync(workflowId, instanceId, string.Empty, ct);
        if (target is null || string.IsNullOrWhiteSpace(target.FormId))
            throw new RequestRuleException(StatusCodes.Status409Conflict, "no_form", "This request has no form to change.");

        var controls = await _forms.LoadControlsAsync(target.FormId, ct);
        var formFields = RequestDesignRules.FormFields(await _formJson.GetFormJsonAsync(target.FormId, ct));
        var root = RequestDesignRules.Root(await _workflowJson.GetWorkflowJsonAsync(workflowId, ct));
        var stages = mine.Select(s => RequestDesignRules.Settings(RequestDesignRules.Block(root, s.ActivityId))).ToList();

        var issues = new List<RequestIssue>();
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (key, value) in fields)
        {
            var path = $"fields.{key}";
            var control = FindControl(controls, key);
            if (control is null)
            {
                issues.Add(new RequestIssue(path, "No field with this id or label on the request's form."));
                continue;
            }
            if (control.Type.Contains("TABLE", StringComparison.OrdinalIgnoreCase))
            {
                issues.Add(new RequestIssue(path, "Table fields can't be changed here; change them in EZOFIS."));
                continue;
            }

            formFields.TryGetValue(control.JsonId, out var formField);
            var reasons = stages
                .Select(stage => RequestDesignRules.FieldLockReason(stage, formField, control.JsonId, userId))
                .ToList();
            var calculated = string.Equals(control.Type, "CALCULATED", StringComparison.OrdinalIgnoreCase);
            if (calculated || reasons.All(r => r is not null))
            {
                issues.Add(new RequestIssue(path, $"\"{control.Label}\" {(calculated ? "is calculated" : reasons.First())}, so you can't change it."));
                continue;
            }

            var text = Text(value);
            if (control.Options is { Count: > 0 } options && !control.OptionsExternal && !string.IsNullOrEmpty(text)
                && !options.Contains(text, StringComparer.OrdinalIgnoreCase))
            {
                issues.Add(new RequestIssue(path, $"\"{control.Label}\" must be one of: {string.Join(", ", options)}."));
                continue;
            }
            values[control.JsonId] = text;
        }

        if (issues.Count > 0)
            throw new RequestRuleException(StatusCodes.Status422UnprocessableEntity, "invalid", "Nothing was changed.", issues);

        await _forms.WriteAsync(
            new AgentFormWriteRequest(workflowId, instanceId, target.FormId, target.FormEntryId, values, [], null), ct);
        return new RequestFieldsResult(instanceId, values.Keys.ToList(),
            $"{values.Count} field(s) changed. The request stays at its step.");
    }

    private static AgentFormControl? FindControl(IReadOnlyList<AgentFormControl> controls, string key)
    {
        var k = key.Trim();
        return controls.FirstOrDefault(c => string.Equals(c.JsonId, k, StringComparison.OrdinalIgnoreCase))
            ?? controls.FirstOrDefault(c => string.Equals(c.Label, k, StringComparison.OrdinalIgnoreCase))
            ?? controls.FirstOrDefault(c => string.Equals(c.Name, k, StringComparison.OrdinalIgnoreCase)
                || string.Equals(c.ColumnName, k, StringComparison.OrdinalIgnoreCase));
    }

    private static string Text(JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.String => value.GetString() ?? string.Empty,
        JsonValueKind.Null or JsonValueKind.Undefined => string.Empty,
        _ => value.GetRawText()
    };

    // ------------------------------------------------------------------------------------------------ open steps

    private sealed record OpenStep(string ActivityId, string? StageName, Guid? ActivityUserId, bool Yours);

    /// <summary>The request's open (not END) steps, and whether each waits for this person (themselves or a group of theirs).</summary>
    private async Task<IReadOnlyList<OpenStep>> OpenStepsAsync(Guid workflowId, Guid instanceId, Guid userId, CancellationToken ct)
    {
        var connection = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(connection))
            throw new InvalidOperationException("Organization database could not be resolved.");

        var suffix = workflowId.ToString("N")[..8];
        var sql = $"""
            SELECT t.activity_id, t.stage_name, t.activity_user_id,
                   (t.activity_user_id = @UserId
                    OR (t.activity_group_id IS NOT NULL AND EXISTS (
                          SELECT 1 FROM workflow."groupUser" gu
                           WHERE gu."GroupId" = t.activity_group_id AND gu."UserId" = @UserId AND gu."IsDeleted" = false))) AS yours
              FROM workflow.transaction_{suffix} t
             WHERE t.workflow_instance_id = @InstanceId
               AND t.is_deleted = false
               AND t.action_status = @Open
               AND UPPER(TRIM(COALESCE(t.stage_type, ''))) <> 'END'
               AND t.activity_id IS NOT NULL
             ORDER BY t.id;
            """;
        var list = new List<OpenStep>();
        await using var conn = new NpgsqlConnection(connection);
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(sql, conn);
        cmd.Parameters.AddWithValue("@InstanceId", instanceId);
        cmd.Parameters.AddWithValue("@UserId", userId);
        cmd.Parameters.AddWithValue("@Open", ActionStatusOpen);
        try
        {
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                var activity = r.GetString(0).Trim();
                if (activity.Length == 0)
                    continue;
                list.Add(new OpenStep(
                    activity,
                    r.IsDBNull(1) ? null : r.GetString(1),
                    r.IsDBNull(2) ? null : r.GetGuid(2),
                    !r.IsDBNull(3) && r.GetBoolean(3)));
            }
        }
        catch (PostgresException ex) when (ex.SqlState is PostgresErrorCodes.UndefinedTable)
        {
            // No transaction table yet: no open steps.
        }

        // One entry per step: a step shared by several people (or groups) is "yours" when any of its rows is.
        return list
            .GroupBy(s => s.ActivityId, StringComparer.OrdinalIgnoreCase)
            .Select(g => g.FirstOrDefault(s => s.Yours) ?? g.First())
            .ToList();
    }
}
