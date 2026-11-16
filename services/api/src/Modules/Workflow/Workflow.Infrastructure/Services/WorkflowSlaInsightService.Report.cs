using System.Text.Json;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.Commands.CreateWorkflow;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// The workflow list's SLA view: which workflows have a response / resolution SLA, and what each
/// request's SLA timers did and sent (from <c>workflow.sla_timers</c> and <c>workflow.sla_notification_outbox</c>).
/// </summary>
public sealed partial class WorkflowSlaInsightService
{
    /// <summary>Newest timers shown per workflow.</summary>
    private const int ReportTimerLimit = 500;

    /// <summary>Requests whose title is read from their form (one form read each).</summary>
    private const int ReportTitleLimit = 200;

    /// <summary>Name shown for a timer whose rule was later deleted from the workflow.</summary>
    private const string RemovedRuleName = "SLA (rule removed)";

    public async Task<IReadOnlyList<WorkflowSlaOverviewRow>> GetOverviewAsync(CancellationToken cancellationToken = default)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            return [];

        var workflows = new List<(Guid Id, DateTime? Modified)>();
        await using (var connection = new NpgsqlConnection(connectionString))
        {
            await connection.OpenAsync(cancellationToken);
            await using var cmd = new NpgsqlCommand(
                """SELECT "Id", "ModifiedAtUtc" FROM workflow."Workflows" WHERE "IsDeleted" = false;""",
                connection);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                workflows.Add((reader.GetGuid(0), reader.IsDBNull(1) ? null : reader.GetDateTime(1)));
        }

        var rows = new List<WorkflowSlaOverviewRow>();
        foreach (var (id, modified) in workflows)
        {
            // Through the timers' cache: only changed workflows are read from storage again.
            var json = await _timers.LoadDefinitionAsync(id, modified, cancellationToken);
            if (json == null)
                continue;
            var (response, resolution) = Configured(json);
            if (response || resolution)
                rows.Add(new WorkflowSlaOverviewRow(id, response, resolution));
        }

        return rows;
    }

    public Task<WorkflowSlaReportResult> GetReportAsync(Guid workflowId, CancellationToken cancellationToken = default) =>
        BuildReportAsync(workflowId, null, cancellationToken);

    public Task<WorkflowSlaReportResult> GetInstanceReportAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken = default) =>
        BuildReportAsync(workflowId, instanceId, cancellationToken);

    public async Task<IReadOnlyList<WorkflowSlaLiveTimer>> GetLiveAsync(
        IReadOnlyList<WorkflowSlaLiveRequest> requests,
        CancellationToken cancellationToken = default)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString) || requests.Count == 0)
            return [];

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        if (!await WorkflowSlaStore.TablesExistAsync(connection, cancellationToken))
            return [];

        var result = new List<WorkflowSlaLiveTimer>();
        foreach (var group in requests.Take(200).GroupBy(r => r.WorkflowId))
        {
            // Pending: 0 (Standard), 4 (Advanced), 5 (Custom Setup). Fired: 1. Cancelled (met) and failed are left out.
            await using var cmd = new NpgsqlCommand(
                """
                SELECT workflow_instance_id, scope, activity_id, rule_id, due_at_utc, status, snapshot_json
                FROM workflow.sla_timers
                WHERE workflow_id = @WorkflowId AND workflow_instance_id = ANY(@Ids) AND status IN (0, 1, 4, 5)
                ORDER BY due_at_utc;
                """,
                connection);
            cmd.Parameters.AddWithValue("@WorkflowId", group.Key);
            cmd.Parameters.AddWithValue("@Ids", group.Select(r => r.InstanceId).Distinct().ToArray());
            var rows = new List<(Guid Instance, string Scope, string? Activity, string RuleId, DateTime Due, short Status, string? Snapshot)>();
            await using (var reader = await cmd.ExecuteReaderAsync(cancellationToken))
            {
                while (await reader.ReadAsync(cancellationToken))
                {
                    rows.Add((reader.GetGuid(0), reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2),
                        reader.GetString(3), reader.GetDateTime(4).ToUniversalTime(), reader.GetInt16(5),
                        reader.IsDBNull(6) ? null : reader.GetString(6)));
                }
            }

            if (rows.Count == 0)
                continue;

            WorkflowJsonDto? json = null;
            try
            {
                // The modified time lets the timers' cache answer without reading storage again.
                await using var modifiedCmd = new NpgsqlCommand(
                    """SELECT "ModifiedAtUtc" FROM workflow."Workflows" WHERE "Id" = @Id;""", connection);
                modifiedCmd.Parameters.AddWithValue("@Id", group.Key);
                var modified = await modifiedCmd.ExecuteScalarAsync(cancellationToken) as DateTime?;
                json = await _timers.LoadDefinitionAsync(group.Key, modified, cancellationToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // Names fall back to the rule id.
            }

            var workflowRules = RuleNames(json?.Settings?.SlaSettings);
            var blockRules = (json?.Blocks ?? []).Where(b => !string.IsNullOrWhiteSpace(b.Id))
                .GroupBy(b => b.Id, StringComparer.Ordinal)
                .ToDictionary(g => g.Key, g => RuleNames(g.First().Settings?.SlaSettings), StringComparer.Ordinal);

            foreach (var row in rows)
            {
                var (kind, ruleName, entryName, stageId) = ReadSnapshot(row.Snapshot);
                var response = row.Scope is WorkflowSlaTimerService.ScopeResponse or WorkflowSlaTimerService.ScopeAdvancedResponse;
                var activity = response ? row.Activity ?? stageId : null;
                var rules = response
                    ? (activity != null && blockRules.TryGetValue(activity, out var r) ? r : workflowRules)
                    : workflowRules;
                var name = entryName ?? ruleName ?? (rules.TryGetValue(row.RuleId, out var n) ? n : RemovedRuleName);
                result.Add(new WorkflowSlaLiveTimer(
                    group.Key, row.Instance, response ? "response" : "resolution", activity, name, kind, row.Due,
                    row.Status == WorkflowSlaStore.TimerFired ? "fired" : "pending"));
            }
        }

        return result;
    }

    private async Task<WorkflowSlaReportResult> BuildReportAsync(Guid workflowId, Guid? instanceId, CancellationToken cancellationToken)
    {
        var connectionString = _tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        var raw = await _jsonStorage.GetWorkflowJsonAsync(workflowId, cancellationToken);
        var json = string.IsNullOrWhiteSpace(raw)
            ? null
            : JsonSerializer.Deserialize<WorkflowJsonDto>(raw, WorkflowJsonSerializerOptions.Deserialize);
        var (responseConfigured, resolutionConfigured) = json == null ? (false, false) : Configured(json);
        var titleField = RequestTitleField(raw);
        var empty = new WorkflowSlaReportResult(responseConfigured, resolutionConfigured, titleField != null, [], []);

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        if (!await WorkflowSlaStore.TablesExistAsync(connection, cancellationToken))
            return empty;
        await WorkflowSlaStore.EnsureTablesAsync(connection, cancellationToken);

        var timers = await LoadTimersAsync(connection, workflowId, instanceId, cancellationToken);
        if (timers.Count == 0)
            return empty;

        var messages = await LoadMessagesAsync(connection, workflowId, timers.Select(t => t.Id).ToArray(), cancellationToken);
        var requests = await LoadRequestsAsync(connection, workflowId, timers.Select(t => t.InstanceId).Distinct().ToArray(), cancellationToken);
        var titles = titleField == null
            ? new Dictionary<Guid, string>()
            : await LoadTitlesAsync(workflowId, titleField, timers.Select(t => t.InstanceId).Distinct().Take(ReportTitleLimit), cancellationToken);

        var blocks = (json?.Blocks ?? []).Where(b => !string.IsNullOrWhiteSpace(b.Id))
            .GroupBy(b => b.Id, StringComparer.Ordinal).ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);
        var workflowRules = RuleNames(json?.Settings?.SlaSettings);

        WorkflowSlaReportRow ToRow(TimerRecord t, IReadOnlyDictionary<string, string> rules)
        {
            requests.TryGetValue(t.InstanceId, out var request);
            titles.TryGetValue(t.InstanceId, out var title);
            var name = t.SnapshotEntryName ?? t.SnapshotRuleName
                ?? (rules.TryGetValue(t.RuleId, out var ruleName) ? ruleName : RemovedRuleName);
            return new WorkflowSlaReportRow(
                t.Id, t.InstanceId, request.RequestNo, title, request.CreatedAtUtc, name, t.Kind, t.DueAtUtc,
                t.Status, t.ProcessedAtUtc, t.Outcome,
                messages.TryGetValue(t.Id, out var sent) ? sent : []);
        }

        var responseStages = timers
            .Where(t => t.Scope is WorkflowSlaTimerService.ScopeResponse or WorkflowSlaTimerService.ScopeAdvancedResponse)
            .GroupBy(t => t.ActivityId ?? t.SnapshotStageId ?? string.Empty, StringComparer.Ordinal)
            .Select(g =>
            {
                blocks.TryGetValue(g.Key, out var block);
                var rules = RuleNames(block?.Settings?.SlaSettings);
                var stageName = string.IsNullOrWhiteSpace(block?.Settings?.Label) ? "Stage" : block!.Settings.Label!.Trim();
                return new WorkflowSlaReportStage(g.Key, stageName, g.Select(t => ToRow(t, rules)).ToList());
            })
            .ToList();

        // Stages in the workflow's own order; ones no longer in the workflow last.
        var order = (json?.Blocks ?? []).Select((b, i) => (b.Id, i)).GroupBy(x => x.Id).ToDictionary(g => g.Key, g => g.First().i);
        responseStages = responseStages.OrderBy(s => order.TryGetValue(s.StageId, out var i) ? i : int.MaxValue).ToList();

        var resolution = timers
            .Where(t => t.Scope is WorkflowSlaTimerService.ScopeResolution or WorkflowSlaTimerService.ScopeAdvancedResolution)
            .Select(t => ToRow(t, workflowRules))
            .ToList();

        return new WorkflowSlaReportResult(responseConfigured, resolutionConfigured, titleField != null, responseStages, resolution);
    }

    /// <summary>Response = an SLA on a stage (or an Advanced SLA with a response stage); resolution = on the workflow.</summary>
    private static (bool Response, bool Resolution) Configured(WorkflowJsonDto json)
    {
        static bool Active(WorkflowSlaConfigurationDto? sla) =>
            WorkflowSlaSchedule.IsActiveStandard(sla) || WorkflowSlaSchedule.IsMasterEntry(sla) || WorkflowSlaSchedule.IsDynamic(sla);

        var workflowSla = json.Settings?.SlaSettings;
        var advanced = WorkflowSlaSchedule.IsActiveAdvanced(workflowSla);
        var response = (json.Blocks ?? []).Any(b => Active(b.Settings?.SlaSettings))
            || (advanced && !string.IsNullOrWhiteSpace(workflowSla!.ResponseStageId));
        return (response, advanced || Active(workflowSla));
    }

    private static Dictionary<string, string> RuleNames(WorkflowSlaConfigurationDto? sla) =>
        (sla?.Rules ?? [])
            .Where(r => !string.IsNullOrWhiteSpace(r.Id) && !string.IsNullOrWhiteSpace(r.Name))
            .GroupBy(r => r.Id!, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.First().Name!.Trim(), StringComparer.Ordinal);

    /// <summary>settings.general.requestTitleField (the form field naming each request), or null.</summary>
    private static string? RequestTitleField(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            return null;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            var value = Property(Property(Property(doc.RootElement, "settings"), "general"), "requestTitleField");
            return value is { ValueKind: JsonValueKind.String } v && !string.IsNullOrWhiteSpace(v.GetString())
                ? v.GetString()!.Trim()
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static JsonElement? Property(JsonElement? element, string name)
    {
        if (element is not { ValueKind: JsonValueKind.Object } obj)
            return null;
        foreach (var property in obj.EnumerateObject())
        {
            if (string.Equals(property.Name, name, StringComparison.OrdinalIgnoreCase))
                return property.Value;
        }

        return null;
    }

    private sealed record TimerRecord(
        long Id,
        Guid InstanceId,
        string Scope,
        string? ActivityId,
        string RuleId,
        DateTime DueAtUtc,
        string Status,
        DateTime? ProcessedAtUtc,
        string? Outcome,
        string? Kind,
        string? SnapshotRuleName,
        string? SnapshotEntryName,
        string? SnapshotStageId);

    private static async Task<List<TimerRecord>> LoadTimersAsync(
        NpgsqlConnection connection,
        Guid workflowId,
        Guid? instanceId,
        CancellationToken cancellationToken)
    {
        var timers = new List<TimerRecord>();
        await using var cmd = new NpgsqlCommand(
            """
            SELECT id, workflow_instance_id, scope, activity_id, rule_id, due_at_utc, status, processed_at_utc, outcome, snapshot_json
            FROM workflow.sla_timers
            WHERE workflow_id = @WorkflowId AND (@InstanceId IS NULL OR workflow_instance_id = @InstanceId)
            ORDER BY due_at_utc DESC, id DESC
            LIMIT @Limit;
            """,
            connection);
        cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
        cmd.Parameters.Add(new NpgsqlParameter("@InstanceId", NpgsqlTypes.NpgsqlDbType.Uuid) { Value = (object?)instanceId ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@Limit", ReportTimerLimit);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var (kind, ruleName, entryName, stageId) = ReadSnapshot(reader.IsDBNull(9) ? null : reader.GetString(9));
            timers.Add(new TimerRecord(
                reader.GetInt64(0),
                reader.GetGuid(1),
                reader.GetString(2),
                reader.IsDBNull(3) ? null : reader.GetString(3),
                reader.GetString(4),
                reader.GetDateTime(5).ToUniversalTime(),
                reader.GetInt16(6) switch
                {
                    WorkflowSlaStore.TimerFired => "fired",
                    WorkflowSlaStore.TimerCancelled => "cancelled",
                    WorkflowSlaStore.TimerFailed => "failed",
                    _ => "pending"
                },
                reader.IsDBNull(7) ? null : reader.GetDateTime(7).ToUniversalTime(),
                reader.IsDBNull(8) ? null : reader.GetString(8),
                kind, ruleName, entryName, stageId));
        }

        return timers;
    }

    /// <summary>The SLA a timer was created with (Advanced / SLA form timers keep a copy).</summary>
    private static (string? Kind, string? RuleName, string? EntryName, string? StageId) ReadSnapshot(string? snapshot)
    {
        if (string.IsNullOrWhiteSpace(snapshot))
            return (null, null, null, null);
        try
        {
            using var doc = JsonDocument.Parse(snapshot);
            string? Text(string name) =>
                Property(doc.RootElement, name) is { ValueKind: JsonValueKind.String } v && !string.IsNullOrWhiteSpace(v.GetString())
                    ? v.GetString()!.Trim()
                    : null;
            return (Text("kind"), Text("ruleName"), Text("entryName"), Text("responseStageId"));
        }
        catch (JsonException)
        {
            return (null, null, null, null);
        }
    }

    private static async Task<Dictionary<long, List<WorkflowSlaReportMessage>>> LoadMessagesAsync(
        NpgsqlConnection connection,
        Guid workflowId,
        long[] timerIds,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<long, List<WorkflowSlaReportMessage>>();
        await using var cmd = new NpgsqlCommand(
            """
            SELECT timer_id, channel, display_name, address, status, created_at_utc, sent_at_utc, last_error
            FROM workflow.sla_notification_outbox
            WHERE workflow_id = @WorkflowId AND timer_id = ANY(@TimerIds)
            ORDER BY created_at_utc, id;
            """,
            connection);
        cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
        cmd.Parameters.AddWithValue("@TimerIds", timerIds);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var timerId = reader.GetInt64(0);
            if (!result.TryGetValue(timerId, out var list))
                result[timerId] = list = [];
            list.Add(new WorkflowSlaReportMessage(
                reader.GetString(1),
                reader.IsDBNull(2) ? null : reader.GetString(2),
                reader.GetString(3),
                reader.GetInt16(4) switch
                {
                    WorkflowSlaStore.OutboxSent => "sent",
                    WorkflowSlaStore.OutboxFailed => "failed",
                    _ => "pending"
                },
                reader.GetDateTime(5).ToUniversalTime(),
                reader.IsDBNull(6) ? null : reader.GetDateTime(6).ToUniversalTime(),
                reader.IsDBNull(7) ? null : reader.GetString(7)));
        }

        return result;
    }

    private static async Task<Dictionary<Guid, (string? RequestNo, DateTime? CreatedAtUtc)>> LoadRequestsAsync(
        NpgsqlConnection connection,
        Guid workflowId,
        Guid[] instanceIds,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<Guid, (string?, DateTime?)>();
        var suffix = workflowId.ToString("N")[..8];
        await using (var exists = new NpgsqlCommand($"SELECT to_regclass('workflow.workflow_instances_{suffix}') IS NOT NULL;", connection))
        {
            if (await exists.ExecuteScalarAsync(cancellationToken) is not true)
                return result;
        }

        await using var cmd = new NpgsqlCommand(
            $"SELECT id, reference_number, created_at_utc FROM workflow.workflow_instances_{suffix} WHERE id = ANY(@Ids);",
            connection);
        cmd.Parameters.AddWithValue("@Ids", instanceIds);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            result[reader.GetGuid(0)] = (
                reader.IsDBNull(1) ? null : reader.GetString(1),
                reader.GetDateTime(2).ToUniversalTime());
        }

        return result;
    }

    /// <summary>Each request's title: the value of the workflow's Request Title field in its form.</summary>
    private async Task<Dictionary<Guid, string>> LoadTitlesAsync(
        Guid workflowId,
        string titleField,
        IEnumerable<Guid> instanceIds,
        CancellationToken cancellationToken)
    {
        var titles = new Dictionary<Guid, string>();
        foreach (var instanceId in instanceIds)
        {
            try
            {
                var identity = await _mailboxSync.TryGetProcessFormIdentityAsync(workflowId, instanceId, cancellationToken);
                if (string.IsNullOrWhiteSpace(identity?.FormId) || identity?.FormEntryId is not { } entryId || entryId == Guid.Empty)
                    continue;
                var values = await WorkflowFormFieldValues.ResolveAsync(
                    _formDataLoader, identity.Value.FormId!, entryId, null, null, null, cancellationToken);
                if (values.TryGetValue(titleField, out var title) && !string.IsNullOrWhiteSpace(title))
                    titles[instanceId] = title.Trim();
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // No title for this request: the request number is shown instead.
            }
        }

        return titles;
    }
}
