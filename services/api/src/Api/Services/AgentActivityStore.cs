using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Api.Services;

/// <summary>
/// Reads the AI agent runs that the orchestrator records in the tenant table <c>ai.agent_request_logs</c>, for the
/// admin Agent Activity report (Settings › Workflows › agent icon). Read only. Chat-only agents (Ask AI, dashboards,
/// search, reports) are left out: only agents that run as a workflow step are listed.
/// </summary>
public sealed class AgentActivityStore
{
    /// <summary>Agents that answer chat questions, not workflow steps.</summary>
    private static readonly string[] ChatOnlyAgents = ["chatbot", "dashboard", "global_search", "report_agent"];

    /// <summary>At most this many runs per report, newest first.</summary>
    private const int MaxRows = 2000;

    private readonly ITenantConnectionProvider _tenantConnection;
    private readonly ITenantContext _tenantContext;
    private readonly ILogger<AgentActivityStore> _logger;

    public AgentActivityStore(
        ITenantConnectionProvider tenantConnection,
        ITenantContext tenantContext,
        ILogger<AgentActivityStore> logger)
    {
        _tenantConnection = tenantConnection;
        _tenantContext = tenantContext;
        _logger = logger;
    }

    /// <summary>Each workflow that has agent runs, with the agents that ran in it.</summary>
    public async Task<IReadOnlyList<AgentWorkflowSummary>> ListWorkflowsAsync(CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT workflow_id, agent_name, count(*)::int AS runs
            FROM ai.agent_request_logs
            WHERE workflow_id IS NOT NULL AND NOT (agent_name = ANY(@chatOnly))
            GROUP BY workflow_id, agent_name
            ORDER BY workflow_id, agent_name
            """;
        var rows = new List<(Guid WorkflowId, string Agent, int Runs)>();
        await QueryAsync(sql, cmd => cmd.Parameters.AddWithValue("chatOnly", ChatOnlyAgents), reader =>
            rows.Add((reader.GetGuid(0), reader.GetString(1), reader.GetInt32(2))), cancellationToken);

        // Agents made in Agent Builder record their runs in agents.run (workflow_id is text there). They are listed
        // apart, so the Agent Activity popup (which reads ai.agent_request_logs) gets no tab without runs, while the
        // Report Builder still offers the Agent Activity report for the workflow.
        const string builderSql = """
            SELECT r.workflow_id, a.name, count(*)::int AS runs
            FROM agents.run r
            JOIN agents.agent_version v ON v.id = r.agent_version_id
            JOIN agents.agent a ON a.id = v.agent_id
            WHERE r.workflow_id IS NOT NULL
            GROUP BY r.workflow_id, a.name
            """;
        var builderRows = new List<(Guid WorkflowId, string Agent, int Runs)>();
        await QueryAsync(builderSql, _ => { }, reader =>
        {
            if (Guid.TryParse(reader.GetString(0), out var workflowId))
                builderRows.Add((workflowId, reader.GetString(1), reader.GetInt32(2)));
        }, cancellationToken);

        return rows.Select(r => r.WorkflowId)
            .Concat(builderRows.Select(r => r.WorkflowId))
            .Distinct()
            .OrderBy(id => id)
            .Select(id => new AgentWorkflowSummary(
                id,
                rows.Where(r => r.WorkflowId == id).Select(r => new AgentRunCount(r.Agent, r.Runs)).ToList(),
                builderRows.Where(r => r.WorkflowId == id)
                    .GroupBy(r => r.Agent)
                    .OrderBy(g => g.Key)
                    .Select(g => new AgentRunCount(g.Key, g.Sum(r => r.Runs)))
                    .ToList()))
            .ToList();
    }

    /// <summary>Runs of one agent in one workflow between two moments (at most 31 days), newest first.</summary>
    public async Task<IReadOnlyList<AgentRunItem>> ListRunsAsync(
        Guid workflowId,
        string agentName,
        DateTime fromUtc,
        DateTime toUtc,
        CancellationToken cancellationToken)
    {
        if (toUtc < fromUtc)
            throw new InvalidOperationException("The end of the range is before its start.");
        if ((toUtc.Date - fromUtc.Date).TotalDays >= 31)
            throw new InvalidOperationException("Choose a range of at most 31 days.");

        const string sql = """
            SELECT id, agent_name, status, error_type, started_at_utc, finished_at_utc, duration_ms,
                   instance_id, sub_agents, llm_call_details::text
            FROM ai.agent_request_logs
            WHERE workflow_id = @workflowId AND agent_name = @agent
              AND started_at_utc >= @from AND started_at_utc <= @to
            ORDER BY started_at_utc DESC
            LIMIT @limit
            """;
        var items = new List<AgentRunItem>();
        await QueryAsync(sql, cmd =>
        {
            cmd.Parameters.AddWithValue("workflowId", workflowId);
            cmd.Parameters.AddWithValue("agent", agentName);
            cmd.Parameters.AddWithValue("from", fromUtc);
            cmd.Parameters.AddWithValue("to", toUtc);
            cmd.Parameters.AddWithValue("limit", MaxRows);
        }, reader =>
        {
            var status = reader.GetString(2);
            var subAgents = reader.IsDBNull(8) ? null : reader.GetString(8);
            var calls = reader.IsDBNull(9) ? "[]" : reader.GetString(9);
            items.Add(new AgentRunItem(
                reader.GetGuid(0),
                reader.GetString(1),
                status,
                reader.IsDBNull(3) ? null : reader.GetString(3),
                reader.GetFieldValue<DateTime>(4),
                reader.IsDBNull(5) ? null : reader.GetFieldValue<DateTime>(5),
                reader.IsDBNull(6) ? null : reader.GetInt32(6),
                reader.IsDBNull(7) ? null : reader.GetGuid(7),
                StepsOf(status, subAgents, calls)));
        }, cancellationToken);
        await AddStoppedRequestsAsync(workflowId, agentName, fromUtc, toUtc, items, cancellationToken);
        return await AddTicketDetailsAsync(workflowId, agentName, items, cancellationToken);
    }

    /// <summary>Words in a step's type or name that mark each agent's step (MJB_US).</summary>
    private static readonly Dictionary<string, string> StepWordOfAgent = new(StringComparer.OrdinalIgnoreCase)
    {
        ["classification"] = "CLASSIF",
        ["ocr"] = "OCR",
        ["ramco_ocr"] = "OCR",
        ["ftp"] = "FTP",
    };

    /// <summary>
    /// MJB_US: requests that stopped at this agent's step without a run in the log (the agents service could not be
    /// reached at all), so they still show up with a Retry button. Only steps started at least two minutes ago.
    /// </summary>
    private async Task AddStoppedRequestsAsync(
        Guid workflowId,
        string agentName,
        DateTime fromUtc,
        DateTime toUtc,
        List<AgentRunItem> items,
        CancellationToken cancellationToken)
    {
        if (!MjbUsAgent.IsThisWorkflow(workflowId, _tenantContext.TenantId)
            || !StepWordOfAgent.TryGetValue(agentName, out var word))
            return;

        var logged = items.Where(i => i.InstanceId != null).Select(i => i.InstanceId!.Value).ToHashSet();
        var suffix = workflowId.ToString("N")[..8];
        var latest = DateTime.UtcNow.AddMinutes(-2) < toUtc ? DateTime.UtcNow.AddMinutes(-2) : toUtc;
        try
        {
            await QueryAsync(
                $"""
                SELECT id, workflow_instance_id, coalesce(started_at_utc, created_at_utc)
                FROM workflow.workflow_step_instances_{suffix}
                WHERE status IN (1, 5)
                  AND upper(coalesce(stage_type, '') || ' ' || step_name) LIKE @word
                  AND coalesce(started_at_utc, created_at_utc) BETWEEN @from AND @to
                """,
                cmd =>
                {
                    cmd.Parameters.AddWithValue("word", $"%{word}%");
                    cmd.Parameters.AddWithValue("from", fromUtc);
                    cmd.Parameters.AddWithValue("to", latest);
                },
                reader =>
                {
                    var instanceId = reader.GetGuid(1);
                    if (!logged.Add(instanceId))
                        return;
                    items.Add(new AgentRunItem(
                        reader.GetGuid(0),
                        agentName,
                        "Stopped",
                        null,
                        reader.GetFieldValue<DateTime>(2),
                        null,
                        null,
                        instanceId,
                        []));
                },
                cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState is PostgresErrorCodes.UndefinedColumn or PostgresErrorCodes.UndefinedTable)
        {
            _logger.LogDebug(ex, "Agent activity: stopped requests could not be read.");
        }

        items.Sort((a, b) => b.StartedAtUtc.CompareTo(a.StartedAtUtc));
    }

    /// <summary>Workflow step types each agent runs as (the <c>stage_type</c> of its step in the request history).</summary>
    private static readonly Dictionary<string, string[]> StageTypesOfAgent = new(StringComparer.OrdinalIgnoreCase)
    {
        ["classification"] = ["CLASSIFICATION_AGENT"],
        ["ocr"] = ["OCR", "OCR_AGENT"],
        ["ramco_ocr"] = ["OCR", "OCR_AGENT"],
        ["ftp"] = ["FTP_AGENT", "FTP"],
    };

    /// <summary>
    /// Adds what the request's own history says about each run: its request number, the workflow step it ran as
    /// (for example "FTP Processed"), that step's outcome, where the request went next, and the document type the
    /// agent saved. Read from the workflow's tables; a table that cannot be read leaves these empty.
    /// </summary>
    private async Task<IReadOnlyList<AgentRunItem>> AddTicketDetailsAsync(
        Guid workflowId,
        string agentName,
        List<AgentRunItem> items,
        CancellationToken cancellationToken)
    {
        var ids = items
            .Where(i => i.InstanceId is { } id && id != Guid.Empty)
            .Select(i => i.InstanceId!.Value)
            .Distinct()
            .ToArray();
        if (ids.Length == 0)
            return items;

        // The suffix comes from a Guid, so it is only hex characters.
        var suffix = workflowId.ToString("N")[..8];
        var requestNos = new Dictionary<Guid, string?>();
        var history = new Dictionary<Guid, List<HistoryStep>>();
        var responses = new Dictionary<(Guid, string), string>();
        var waiting = new Dictionary<Guid, List<(string? Type, string? Name)>>();

        await TryQueryAsync(
            $"SELECT id, reference_number FROM workflow.workflow_instances_{suffix} WHERE id = ANY(@ids)",
            ids,
            reader => requestNos[reader.GetGuid(0)] = reader.IsDBNull(1) ? null : reader.GetString(1),
            cancellationToken);
        await TryQueryAsync(
            $"""
            SELECT workflow_instance_id, created_at, stage_name, stage_type, review
            FROM workflow.transaction_{suffix}
            WHERE workflow_instance_id = ANY(@ids)
            ORDER BY workflow_instance_id, id
            """,
            ids,
            reader =>
            {
                var id = reader.GetGuid(0);
                if (!history.TryGetValue(id, out var steps))
                    history[id] = steps = [];
                steps.Add(new HistoryStep(
                    reader.GetFieldValue<DateTime>(1),
                    reader.IsDBNull(2) ? null : reader.GetString(2),
                    reader.IsDBNull(3) ? null : reader.GetString(3),
                    reader.IsDBNull(4) ? null : reader.GetString(4)));
            },
            cancellationToken);
        await TryQueryAsync(
            $"""
            SELECT DISTINCT ON (process_id, type) process_id, type, agent_response
            FROM workflow.agent_data_validation_{suffix}
            WHERE process_id = ANY(@ids) AND NOT coalesce(is_deleted, false) AND agent_response IS NOT NULL
            ORDER BY process_id, type, id DESC
            """,
            ids,
            reader =>
            {
                if (!reader.IsDBNull(1))
                    responses[(reader.GetGuid(0), reader.GetString(1).ToUpperInvariant())] = reader.GetString(2);
            },
            cancellationToken);

        // The steps each request is waiting at now (in progress or waiting for approval).
        await TryQueryAsync(
            $"""
            SELECT workflow_instance_id, stage_type, step_name
            FROM workflow.workflow_step_instances_{suffix}
            WHERE workflow_instance_id = ANY(@ids) AND status IN (1, 5)
            """,
            ids,
            reader =>
            {
                var id = reader.GetGuid(0);
                if (!waiting.TryGetValue(id, out var open))
                    waiting[id] = open = [];
                open.Add((reader.IsDBNull(1) ? null : reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2)));
            },
            cancellationToken);

        var stageTypes = StageTypesOfAgent.GetValueOrDefault(agentName) ?? [];
        // Retry runs a stopped request again; only the MJB_US pipeline supports it.
        var retryable = stageTypes.Length > 0 && MjbUsAgent.IsThisWorkflow(workflowId, _tenantContext.TenantId);
        return items.Select(item =>
        {
            if (item.InstanceId is not { } id)
                return item;

            string? step = null, outcome = null, next = null, documentType = null, error = null, folder = null;
            foreach (var type in stageTypes)
            {
                if (responses.TryGetValue((id, type), out var json))
                {
                    (error, folder) = ErrorAndFolderOf(json);
                    break;
                }
            }
            if (stageTypes.Length > 0 && history.TryGetValue(id, out var steps))
            {
                // This agent's step that is closest in time to the run (a request can pass one twice).
                var index = -1;
                for (var i = 0; i < steps.Count; i++)
                {
                    if (!stageTypes.Contains(steps[i].Type ?? string.Empty, StringComparer.OrdinalIgnoreCase))
                        continue;
                    if (index < 0 || Math.Abs((steps[i].At - item.StartedAtUtc).TotalSeconds)
                        < Math.Abs((steps[index].At - item.StartedAtUtc).TotalSeconds))
                        index = i;
                }

                if (index >= 0)
                {
                    step = steps[index].Name;
                    outcome = string.IsNullOrWhiteSpace(steps[index].Review) ? null : steps[index].Review;
                    next = index + 1 < steps.Count ? steps[index + 1].Name : null;
                    foreach (var type in stageTypes)
                    {
                        if (responses.TryGetValue((id, type), out var json) && DocumentTypeOf(json) is { } found)
                        {
                            documentType = found;
                            break;
                        }
                    }
                }
            }

            var failed = error != null || !IsSuccess(item.Status);
            // Still waiting at this agent's step: it stopped there (or is being retried by itself).
            var stuck = waiting.TryGetValue(id, out var openSteps) && openSteps.Any(open =>
                stageTypes.Contains(open.Type ?? string.Empty, StringComparer.OrdinalIgnoreCase)
                || (step != null && string.Equals(open.Name, step, StringComparison.OrdinalIgnoreCase)));
            return item with
            {
                RequestNo = requestNos.GetValueOrDefault(id),
                WorkflowStep = step,
                Outcome = outcome,
                NextStep = next,
                DocumentType = documentType,
                Error = error,
                Folder = folder,
                Failed = failed,
                CanRetry = retryable && stuck && (failed || item.StartedAtUtc < DateTime.UtcNow.AddMinutes(-10)),
            };
        }).ToList();
    }

    private sealed record HistoryStep(DateTime At, string? Name, string? Type, string? Review);

    /// <summary>
    /// The error an agent saved (<c>ERROR</c> / <c>ERROR CODE</c>) and, for FTP, the folder it used
    /// (<c>remoteDir</c>).
    /// </summary>
    private static (string? Error, string? Folder) ErrorAndFolderOf(string json)
    {
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind != System.Text.Json.JsonValueKind.Object)
                return (null, null);
            string? Text(string name) =>
                root.TryGetProperty(name, out var value) && value.ValueKind == System.Text.Json.JsonValueKind.String
                && !string.IsNullOrWhiteSpace(value.GetString())
                    ? value.GetString()!.Trim()
                    : null;
            return (Text("ERROR") ?? Text("ERROR CODE"), Text("remoteDir"));
        }
        catch (System.Text.Json.JsonException)
        {
            return (null, null);
        }
    }

    /// <summary>The document type an agent saved (<c>classification.documentType</c> or <c>documentType</c>).</summary>
    private static string? DocumentTypeOf(string json)
    {
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind != System.Text.Json.JsonValueKind.Object)
                return null;
            if (root.TryGetProperty("classification", out var c)
                && c.ValueKind == System.Text.Json.JsonValueKind.Object
                && c.TryGetProperty("documentType", out var nested)
                && nested.ValueKind == System.Text.Json.JsonValueKind.String)
                return nested.GetString();
            return root.TryGetProperty("documentType", out var top) && top.ValueKind == System.Text.Json.JsonValueKind.String
                ? top.GetString()
                : null;
        }
        catch (System.Text.Json.JsonException)
        {
            return null;
        }
    }

    /// <summary>One read for the ticket details; a missing table or column just leaves them empty.</summary>
    private async Task TryQueryAsync(
        string sql,
        Guid[] ids,
        Action<NpgsqlDataReader> read,
        CancellationToken cancellationToken)
    {
        try
        {
            await QueryAsync(sql, cmd => cmd.Parameters.AddWithValue("ids", ids), read, cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState is PostgresErrorCodes.UndefinedColumn or PostgresErrorCodes.UndefinedTable)
        {
            _logger.LogDebug(ex, "Agent activity: ticket details could not be read.");
        }
    }

    /// <summary>
    /// Each step the agent ran, in order, with its status: AI steps carry their own status and time (from
    /// <c>llm_call_details</c>); other steps are "Done", except the last one of a run that did not succeed, which
    /// shows the run's status (where it stopped).
    /// </summary>
    private static IReadOnlyList<AgentRunStep> StepsOf(string runStatus, string? subAgents, string callsJson)
    {
        var calls = new Dictionary<string, (string Status, int Ms, string? Error)>(StringComparer.OrdinalIgnoreCase);
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(callsJson);
            if (doc.RootElement.ValueKind == System.Text.Json.JsonValueKind.Array)
            {
                foreach (var call in doc.RootElement.EnumerateArray())
                {
                    var step = call.TryGetProperty("sub_agent", out var s) ? s.GetString() : null;
                    if (string.IsNullOrWhiteSpace(step))
                        continue;
                    var callStatus = call.TryGetProperty("status", out var st) ? st.GetString() ?? "Done" : "Done";
                    // A step without a time (null or missing) counts as 0 ms; TryGetInt32 throws on a null.
                    var ms = call.TryGetProperty("duration_ms", out var d)
                        && d.ValueKind == System.Text.Json.JsonValueKind.Number
                        && d.TryGetInt32(out var v)
                        ? v
                        : 0;
                    var model = call.TryGetProperty("model", out var m) && m.ValueKind == System.Text.Json.JsonValueKind.String
                        ? m.GetString()
                        : null;
                    var error = call.TryGetProperty("error_type", out var e) && e.ValueKind == System.Text.Json.JsonValueKind.String
                        ? e.GetString()
                        : null;
                    var note = IsSuccess(callStatus) || string.IsNullOrWhiteSpace(error)
                        ? null
                        : string.IsNullOrWhiteSpace(model) ? error : $"{error} ({model})";
                    // Several AI calls in one step: add up the time; any non-success wins.
                    calls[step] = calls.TryGetValue(step, out var prev)
                        ? (IsSuccess(prev.Status) ? callStatus : prev.Status, prev.Ms + ms, prev.Error ?? note)
                        : (callStatus, ms, note);
                }
            }
        }
        catch (System.Text.Json.JsonException)
        {
            // Keep the step names without statuses.
        }

        var names = (subAgents ?? string.Empty)
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .ToList();
        var steps = new List<AgentRunStep>();
        for (var i = 0; i < names.Count; i++)
        {
            var last = i == names.Count - 1;
            if (calls.TryGetValue(names[i], out var call))
                steps.Add(new AgentRunStep(names[i], last && !IsSuccess(runStatus) ? runStatus : call.Status, call.Ms, call.Error));
            else
                steps.Add(new AgentRunStep(names[i], last && !IsSuccess(runStatus) ? runStatus : "Done", null));
        }

        return steps;
    }

    private static bool IsSuccess(string status) =>
        status.Equals("Success", StringComparison.OrdinalIgnoreCase)
        || status.Equals("Succeeded", StringComparison.OrdinalIgnoreCase)
        || status.Equals("Done", StringComparison.OrdinalIgnoreCase);

    private async Task QueryAsync(
        string sql,
        Action<NpgsqlCommand> bind,
        Action<NpgsqlDataReader> read,
        CancellationToken cancellationToken)
    {
        var connectionString = _tenantConnection.ConnectionString
            ?? throw new InvalidOperationException("Tenant database is not available.");
        try
        {
            await using var connection = new NpgsqlConnection(connectionString);
            await connection.OpenAsync(cancellationToken);
            await using var cmd = new NpgsqlCommand(sql, connection);
            bind(cmd);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                read(reader);
        }
        catch (PostgresException ex) when (ex.SqlState is PostgresErrorCodes.UndefinedTable or PostgresErrorCodes.InvalidSchemaName)
        {
            // No agent has run for this tenant yet, so the table does not exist: nothing to show.
            _logger.LogDebug("Agent activity: an agent run table was not found for this tenant.");
        }
    }
}

public sealed record AgentRunCount(string AgentName, int Runs);

/// <param name="Agents">Built-in agents with runs (ai.agent_request_logs), each with its own Agent Activity tab.</param>
/// <param name="BuilderAgents">Agents made in Agent Builder with runs in this workflow (agents.run).</param>
public sealed record AgentWorkflowSummary(
    Guid WorkflowId,
    IReadOnlyList<AgentRunCount> Agents,
    IReadOnlyList<AgentRunCount> BuilderAgents);

/// <summary>One step of an agent run: its name, status and, for AI steps, the time it took.</summary>
public sealed record AgentRunStep(string Name, string Status, int? DurationMs, string? Error = null);

public sealed record AgentRunItem(
    Guid Id,
    string AgentName,
    string Status,
    string? ErrorType,
    DateTime StartedAtUtc,
    DateTime? FinishedAtUtc,
    int? DurationMs,
    Guid? InstanceId,
    IReadOnlyList<AgentRunStep> Steps)
{
    /// <summary>The request number of the ticket.</summary>
    public string? RequestNo { get; init; }

    /// <summary>The workflow step this run was, for example "FTP Processed".</summary>
    public string? WorkflowStep { get; init; }

    /// <summary>How that step ended in the request (for example SUCCEEDED or Failed).</summary>
    public string? Outcome { get; init; }

    /// <summary>The step the request went to next, for example "OCR Agent" or "FTP Unprocessed".</summary>
    public string? NextStep { get; init; }

    /// <summary>The document type the agent saved, for example INVOICE.</summary>
    public string? DocumentType { get; init; }

    /// <summary>Why the step failed, as the agent saved it (for example the SFTP error).</summary>
    public string? Error { get; init; }

    /// <summary>FTP: the folder the file was (or was to be) uploaded to.</summary>
    public string? Folder { get; init; }

    /// <summary>The run failed, or the agent saved an error.</summary>
    public bool Failed { get; init; }

    /// <summary>The request stopped at this agent's step and can be run again from it (MJB_US).</summary>
    public bool CanRetry { get; init; }
}
