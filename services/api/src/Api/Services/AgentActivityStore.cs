using Npgsql;
using SaaSApp.MultiTenancy;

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
    private readonly ILogger<AgentActivityStore> _logger;

    public AgentActivityStore(ITenantConnectionProvider tenantConnection, ILogger<AgentActivityStore> logger)
    {
        _tenantConnection = tenantConnection;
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

        return rows
            .GroupBy(r => r.WorkflowId)
            .Select(g => new AgentWorkflowSummary(
                g.Key,
                g.Select(r => new AgentRunCount(r.Agent, r.Runs)).ToList()))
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
        return items;
    }

    /// <summary>
    /// Each step the agent ran, in order, with its status: AI steps carry their own status and time (from
    /// <c>llm_call_details</c>); other steps are "Done", except the last one of a run that did not succeed, which
    /// shows the run's status (where it stopped).
    /// </summary>
    private static IReadOnlyList<AgentRunStep> StepsOf(string runStatus, string? subAgents, string callsJson)
    {
        var calls = new Dictionary<string, (string Status, int Ms)>(StringComparer.OrdinalIgnoreCase);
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
                    var ms = call.TryGetProperty("duration_ms", out var d) && d.TryGetInt32(out var v) ? v : 0;
                    // Several AI calls in one step: add up the time; any non-success wins.
                    calls[step] = calls.TryGetValue(step, out var prev)
                        ? (IsSuccess(prev.Status) ? callStatus : prev.Status, prev.Ms + ms)
                        : (callStatus, ms);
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
                steps.Add(new AgentRunStep(names[i], last && !IsSuccess(runStatus) ? runStatus : call.Status, call.Ms));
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
            _logger.LogDebug("Agent activity: ai.agent_request_logs not found for this tenant.");
        }
    }
}

public sealed record AgentRunCount(string AgentName, int Runs);

public sealed record AgentWorkflowSummary(Guid WorkflowId, IReadOnlyList<AgentRunCount> Agents);

/// <summary>One step of an agent run: its name, status and, for AI steps, the time it took.</summary>
public sealed record AgentRunStep(string Name, string Status, int? DurationMs);

public sealed record AgentRunItem(
    Guid Id,
    string AgentName,
    string Status,
    string? ErrorType,
    DateTime StartedAtUtc,
    DateTime? FinishedAtUtc,
    int? DurationMs,
    Guid? InstanceId,
    IReadOnlyList<AgentRunStep> Steps);
