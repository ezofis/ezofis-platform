using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Workflow.Infrastructure.Services;

public sealed class WorkflowLegacyMailboxQueryService : IWorkflowLegacyMailboxQueryService
{
    private const int MaxPageSize = 100;

    // m.workflow_instance_id is stored as varchar(255) (see WorkflowTableCreator.
    // GenerateLegacyMailboxTableScript), same as before -- Postgres has no TRY_CONVERT, so a
    // safe cast to uuid is this regex-guarded CASE (same pattern as FormService.Queries.cs).
    private const string InstanceIdGuard = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
    private static string TryCastInstanceId(string column) =>
        $"(CASE WHEN {column} ~ '{InstanceIdGuard}' THEN {column}::uuid ELSE NULL END)";

    private static readonly Regex InstanceIdGuardPattern = new(
        @"([A-Za-z_][A-Za-z0-9_.]*) ~ '" + Regex.Escape(InstanceIdGuard) + "'",
        RegexOptions.Compiled | RegexOptions.CultureInvariant);

    /// <summary>
    /// PostgreSQL 16+ has pg_input_is_valid, about 3x cheaper per row than the regex guard. That
    /// matters when the guard runs on every row of a large mailbox (e.g. 240k Completed tickets).
    /// It only accepts strings that cast to uuid, so the CASE still never fails. Older servers keep the regex.
    /// </summary>
    private static string AdaptUuidGuards(NpgsqlConnection connection, string sql) =>
        connection.PostgreSqlVersion.Major >= 16
            ? InstanceIdGuardPattern.Replace(sql, "pg_input_is_valid($1, 'uuid')")
            : sql;

    private readonly ITenantContext _tenantContext;
    private readonly IWorkflowEzfbFormDataLoader _formDataLoader;
    private readonly IRepositoryItemQueryService _repositoryItems;
    private readonly IWorkflowLegacyMailboxSyncService _mailboxSync;
    private readonly IWorkflowInsightService _insights;

    public WorkflowLegacyMailboxQueryService(
        ITenantContext tenantContext,
        IWorkflowEzfbFormDataLoader formDataLoader,
        IRepositoryItemQueryService repositoryItems,
        IWorkflowLegacyMailboxSyncService mailboxSync,
        IWorkflowInsightService insights)
    {
        _tenantContext = tenantContext;
        _formDataLoader = formDataLoader;
        _repositoryItems = repositoryItems;
        _mailboxSync = mailboxSync;
        _insights = insights;
    }

    /// <summary>
    /// Attaches the current AI insight to inbox rows only (requests waiting for the user's action);
    /// sent and completed rows never carry one. Never fails the list: insights are optional.
    /// </summary>
    private async Task EnrichAiInsightsAsync(
        Guid workflowId,
        Guid currentUserId,
        IList<LegacyMailboxRowDto> items,
        Func<LegacyMailboxRowDto, bool> isInboxRow,
        CancellationToken cancellationToken)
    {
        if (items.Count == 0)
            return;
        try
        {
            var ids = items
                .Where(isInboxRow)
                .Select(i => i.WorkflowInstanceId)
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .Select(id => id!)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToArray();
            if (ids.Length == 0)
                return;

            var found = await _insights.GetCurrentAsync(workflowId, ids, currentUserId, cancellationToken);
            if (found.Count == 0)
                return;

            for (var i = 0; i < items.Count; i++)
            {
                var key = items[i].WorkflowInstanceId;
                if (isInboxRow(items[i]) && !string.IsNullOrWhiteSpace(key) && found.TryGetValue(key.Trim(), out var insight))
                    items[i] = items[i] with { AiInsight = insight };
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Insights are best-effort; the mailbox list must still load.
        }
    }

    public async Task<LegacyMailboxListResult> ListAsync(
        LegacyMailboxListRequest request,
        CancellationToken cancellationToken = default)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException("Tenant connection string not resolved.");

        var suffix = request.WorkflowId.ToString("N")[..8];
        var fullWorkflowKey = request.WorkflowId.ToString("N");
        var tablePrefix = request.Kind switch
        {
            LegacyMailboxTableKind.Inbox => "inbox",
            LegacyMailboxTableKind.Sent => "sent",
            LegacyMailboxTableKind.Completed => "completed",
            _ => throw new ArgumentOutOfRangeException(nameof(request.Kind))
        };
        if (request.Kind == LegacyMailboxTableKind.Inbox)
            await _mailboxSync.EnsureConfiguredAssigneesAsync(request.WorkflowId, cancellationToken);

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var (tableName, tableFull, tableExists) = await ResolveMailboxTableAsync(
            connection, tablePrefix, suffix, fullWorkflowKey, cancellationToken);
        if (!tableExists)
        {
            return new LegacyMailboxListResult(
                Array.Empty<LegacyMailboxRowDto>(),
                0,
                request.PageNumber,
                request.PageSize,
                TableExists: false);
        }

        var page = request.PageNumber <= 0 ? 1 : request.PageNumber;
        var pageSize = request.PageSize <= 0 ? 20 : Math.Min(request.PageSize, MaxPageSize);
        var offset = (page - 1) * pageSize;

        var transactionTableName = $"transaction_{suffix}";
        var transactionTable = $"workflow.{transactionTableName}";
        var transactionTableExists = await TableExistsAsync(connection, transactionTableName, cancellationToken);
        var keepStageRows = KeepMjbStageRows(request.WorkflowId);
        var (whereSql, parameters) = BuildUserFilter(request, transactionTable, transactionTableExists, keepStageRows);
        var latestOnlyPerInstance = !keepStageRows && ShouldReturnLatestOnlyPerInstance(request);

        var agentTable = $"agent_data_validation_{suffix}";
        var agentJoin = await BuildAgentValidationApplyAsync(connection, agentTable, cancellationToken);
        var currentStageJoin = BuildCurrentStageJoin(transactionTable, transactionTableExists);
        var dataSql = BuildListSql(
            tableFull,
            whereSql,
            agentJoin,
            currentStageJoin,
            latestOnlyPerInstance,
            keepStageRows,
            showViewerActions: request.Kind == LegacyMailboxTableKind.Inbox);

        if (request.SkipTotal)
        {
            var items = await ReadListPageAsync(connection, dataSql, parameters, offset, pageSize, cancellationToken);
            await EnrichFormDataAsync(connection, items, cancellationToken);
            await EnrichRepositoryItemAsync(items, cancellationToken);
            await EnrichAiInsightsAsync(
                request.WorkflowId, request.CurrentUserId, items,
                _ => request.Kind == LegacyMailboxTableKind.Inbox, cancellationToken);
            await AgentTicketSummaryStore.AttachAsync(connection, items, cancellationToken);
            return new LegacyMailboxListResult(items, -1, page, pageSize, TableExists: true);
        }

        // The latest-per-instance list SQL returns the total itself (one pass over the filter instead
        // of two). It cannot when the page is empty (offset past the end) or the SQL has no total.
        var (pageItems, listedTotal) = await ReadListPageWithTotalAsync(
            connection, dataSql, parameters, offset, pageSize, cancellationToken);
        var totalCount = listedTotal
            ?? (pageItems.Count == 0 && offset == 0
                ? 0
                : await ExecuteCountAsync(
                    connection, BuildCountSql(tableFull, whereSql, latestOnlyPerInstance), parameters, cancellationToken));
        await EnrichFormDataAsync(connection, pageItems, cancellationToken);
        await EnrichRepositoryItemAsync(pageItems, cancellationToken);
        await EnrichAiInsightsAsync(
            request.WorkflowId, request.CurrentUserId, pageItems,
            _ => request.Kind == LegacyMailboxTableKind.Inbox, cancellationToken);
        await AgentTicketSummaryStore.AttachAsync(connection, pageItems, cancellationToken);

        return new LegacyMailboxListResult(pageItems, totalCount, page, pageSize, TableExists: true);
    }

    /// <summary>Tickets returned by by-activity when the caller sends no page size (the pre-paging behaviour).</summary>
    private const int ByActivityUnpagedLimit = 5000;

    public async Task<LegacyMailboxListResult> ListByActivityIdsAsync(
        LegacyMailboxByActivityRequest request,
        CancellationToken cancellationToken = default)
    {
        var activityIds = NormalizeActivityIds(request.ActivityIds);
        if (activityIds.Length == 0)
        {
            return new LegacyMailboxListResult(Array.Empty<LegacyMailboxRowDto>(), 0, 1, 0, TableExists: false);
        }

        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException("Tenant connection string not resolved.");

        var suffix = request.WorkflowId.ToString("N")[..8];
        var fullWorkflowKey = request.WorkflowId.ToString("N");
        await _mailboxSync.EnsureConfiguredAssigneesAsync(request.WorkflowId, cancellationToken);

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        // Pass 1: every matching ticket, keys only. Pass 2: full rows + enrichment for the requested page only.
        var tickets = await ReadCurrentStageTicketsAsync(connection, suffix, fullWorkflowKey, request, activityIds, cancellationToken);

        var paged = request.PageSize > 0;
        var pageSize = paged ? Math.Min(request.PageSize, MaxPageSize) : ByActivityUnpagedLimit;
        var pageNumber = paged ? Math.Max(request.PageNumber, 1) : 1;
        var pageKeys = tickets.Skip((pageNumber - 1) * pageSize).Take(pageSize).ToList();

        var items = new List<LegacyMailboxRowDto>(pageKeys.Count);
        foreach (var group in pageKeys.GroupBy(k => k.Kind))
        {
            items.AddRange(await ReadMailboxRowsByIdAsync(
                connection, group.Key, suffix, fullWorkflowKey, request, activityIds, group.Select(k => k.Id).ToArray(), cancellationToken));
        }

        var position = new Dictionary<(string?, int), int>();
        for (var i = 0; i < pageKeys.Count; i++)
            position[(pageKeys[i].Mailbox, pageKeys[i].Id)] = i;
        items.Sort((a, b) => position.GetValueOrDefault((a.Mailbox, a.Id), int.MaxValue)
            .CompareTo(position.GetValueOrDefault((b.Mailbox, b.Id), int.MaxValue)));

        await EnrichFormDataAsync(connection, items, cancellationToken);
        await EnrichRepositoryItemAsync(items, cancellationToken);
        await EnrichAiInsightsAsync(
            request.WorkflowId, request.CurrentUserId, items,
            row => string.Equals(row.Mailbox, "inbox", StringComparison.OrdinalIgnoreCase), cancellationToken);
        await AgentTicketSummaryStore.AttachAsync(connection, items, cancellationToken);

        var tableExists = tickets.Count > 0
            || await MailboxTableExistsAsync(connection, suffix, fullWorkflowKey, cancellationToken);
        return new LegacyMailboxListResult(items, tickets.Count, pageNumber, paged ? pageSize : activityIds.Length, tableExists);
    }

    public async Task<LegacyMailboxActivityCountResult> CountByActivityIdsAsync(
        LegacyMailboxByActivityRequest request,
        CancellationToken cancellationToken = default)
    {
        var activityIds = NormalizeActivityIds(request.ActivityIds);
        var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var id in activityIds)
            counts[id] = 0;

        if (activityIds.Length > 0)
        {
            var connectionString = _tenantContext.ConnectionString;
            if (string.IsNullOrWhiteSpace(connectionString))
                throw new InvalidOperationException("Tenant connection string not resolved.");

            var suffix = request.WorkflowId.ToString("N")[..8];
            var fullWorkflowKey = request.WorkflowId.ToString("N");
            await _mailboxSync.EnsureConfiguredAssigneesAsync(request.WorkflowId, cancellationToken);

            await using var connection = new NpgsqlConnection(connectionString);
            await connection.OpenAsync(cancellationToken);

            // Same tickets as ListByActivityIdsAsync, without loading rows or form data.
            var tickets = await ReadCurrentStageTicketsAsync(connection, suffix, fullWorkflowKey, request, activityIds, cancellationToken);
            foreach (var ticket in tickets)
            {
                var activityId = ticket.ActivityId?.Trim();
                if (string.IsNullOrWhiteSpace(activityId))
                    continue;

                var key = counts.Keys.FirstOrDefault(id => ActivityKeysMatch(id, activityId)) ?? activityId;
                counts[key] = counts.GetValueOrDefault(key) + 1;
            }
        }

        var items = counts.Select(pair => new LegacyMailboxActivityCountItem(pair.Key, pair.Value)).ToList();
        return new LegacyMailboxActivityCountResult(
            request.WorkflowId,
            items.Sum(item => item.Count),
            items);
    }

    private static string[] NormalizeActivityIds(IReadOnlyList<string> activityIds) =>
        activityIds
            .Where(x => !string.IsNullOrWhiteSpace(x))
            .Select(x => x.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();

    private async Task<bool> MailboxTableExistsAsync(
        NpgsqlConnection connection,
        string suffix,
        string fullWorkflowKey,
        CancellationToken cancellationToken)
    {
        var inbox = await ResolveMailboxTableAsync(connection, "inbox", suffix, fullWorkflowKey, cancellationToken);
        if (inbox.Exists)
            return true;
        var sent = await ResolveMailboxTableAsync(connection, "sent", suffix, fullWorkflowKey, cancellationToken);
        if (sent.Exists)
            return true;
        var completed = await ResolveMailboxTableAsync(connection, "completed", suffix, fullWorkflowKey, cancellationToken);
        return completed.Exists;
    }

    private static bool ActivityKeysMatch(string left, string right)
    {
        var a = left.Trim();
        var b = right.Trim();
        if (string.Equals(a, b, StringComparison.OrdinalIgnoreCase))
            return true;
        return Guid.TryParse(a, out var aId)
            && Guid.TryParse(b, out var bId)
            && aId == bId;
    }

    /// <summary>A by-activity ticket: which mailbox row represents it, plus the keys needed to sort and count.</summary>
    private sealed record ActivityTicketKey(
        LegacyMailboxTableKind Kind,
        string Mailbox,
        int Id,
        string? WorkflowInstanceId,
        string? ActivityId,
        DateTime? TransactionCreatedAt,
        DateTime? CreatedAtUtc);

    private sealed record ByActivityFilter(string TableFull, string WhereSql, List<NpgsqlParameter> Parameters, string TransactionTable, bool TransactionTableExists);

    private static readonly (LegacyMailboxTableKind Kind, string Mailbox)[] ByActivityMailboxes =
    [
        // Order matters: a ticket in inbox wins over sent, sent over completed (one row per ticket).
        (LegacyMailboxTableKind.Inbox, "inbox"),
        (LegacyMailboxTableKind.Sent, "sent"),
        (LegacyMailboxTableKind.Completed, "completed"),
    ];

    /// <summary>
    /// Every current-stage ticket for the activity ids, one per instance, newest first. Reads only key columns
    /// (no stage/agent joins, no form data), so it stays cheap for workflows with tens of thousands of tickets.
    /// </summary>
    private async Task<List<ActivityTicketKey>> ReadCurrentStageTicketsAsync(
        NpgsqlConnection connection,
        string suffix,
        string fullWorkflowKey,
        LegacyMailboxByActivityRequest request,
        string[] activityIds,
        CancellationToken cancellationToken)
    {
        var byInstance = new Dictionary<string, ActivityTicketKey>(StringComparer.OrdinalIgnoreCase);
        foreach (var (kind, mailbox) in ByActivityMailboxes)
        {
            var filter = await BuildByActivityFilterAsync(connection, kind, suffix, fullWorkflowKey, request, activityIds, cancellationToken);
            if (filter is null)
                continue;

            var sql = $@"
WITH mailbox_ranked AS (
    SELECT
        m.id, m.workflow_instance_id, m.activity_id, m.transaction_created_at, m.created_at_utc,
        ROW_NUMBER() OVER (
            PARTITION BY m.workflow_instance_id
            ORDER BY m.transaction_created_at DESC, m.id DESC) AS mailbox_rn
    FROM {filter.TableFull} m
    WHERE {filter.WhereSql}
)
SELECT id, workflow_instance_id, activity_id, transaction_created_at, created_at_utc
FROM mailbox_ranked
WHERE mailbox_rn = 1;";
            await using var cmd = new NpgsqlCommand(AdaptUuidGuards(connection, sql), connection) { CommandTimeout = 120 };
            foreach (var p in filter.Parameters)
                cmd.Parameters.Add(CloneParameter(p));
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var ticket = new ActivityTicketKey(
                    kind,
                    mailbox,
                    reader.GetInt32(0),
                    reader.IsDBNull(1) ? null : reader.GetString(1),
                    reader.IsDBNull(2) ? null : reader.GetString(2),
                    reader.IsDBNull(3) ? null : reader.GetFieldValue<DateTime>(3),
                    reader.IsDBNull(4) ? null : reader.GetFieldValue<DateTime>(4));
                var key = string.IsNullOrWhiteSpace(ticket.WorkflowInstanceId)
                    ? $"row:{ticket.Id}"
                    : ticket.WorkflowInstanceId.Trim();
                byInstance.TryAdd(key, ticket);
            }
        }

        var tickets = byInstance.Values.ToList();
        // Newest tickets first (same rule as inbox/sent list SQL).
        tickets.Sort((a, b) =>
        {
            var byCreated = Nullable.Compare(b.TransactionCreatedAt, a.TransactionCreatedAt);
            if (byCreated != 0)
                return byCreated;
            var byInstanceCreated = Nullable.Compare(b.CreatedAtUtc, a.CreatedAtUtc);
            if (byInstanceCreated != 0)
                return byInstanceCreated;
            return b.Id.CompareTo(a.Id);
        });
        return tickets;
    }

    /// <summary>Full mailbox rows (stage, agent data, ...) for the given row ids of one mailbox.</summary>
    private async Task<List<LegacyMailboxRowDto>> ReadMailboxRowsByIdAsync(
        NpgsqlConnection connection,
        LegacyMailboxTableKind kind,
        string suffix,
        string fullWorkflowKey,
        LegacyMailboxByActivityRequest request,
        string[] activityIds,
        int[] rowIds,
        CancellationToken cancellationToken)
    {
        var filter = await BuildByActivityFilterAsync(connection, kind, suffix, fullWorkflowKey, request, activityIds, cancellationToken);
        if (filter is null || rowIds.Length == 0)
            return [];

        var parameters = filter.Parameters.ToList();
        parameters.Add(new NpgsqlParameter("@MailboxRowIds", NpgsqlDbType.Array | NpgsqlDbType.Integer) { Value = rowIds });
        var agentJoin = await BuildAgentValidationApplyAsync(connection, $"agent_data_validation_{suffix}", cancellationToken);
        var currentStageJoin = BuildCurrentStageJoin(filter.TransactionTable, filter.TransactionTableExists);
        var dataSql = BuildListSql(
            filter.TableFull,
            "m.id = ANY(@MailboxRowIds) AND " + filter.WhereSql,
            agentJoin,
            currentStageJoin,
            latestOnlyPerInstance: false,
            showViewerActions: kind == LegacyMailboxTableKind.Inbox);
        var mailbox = ByActivityMailboxes.First(x => x.Kind == kind).Mailbox;
        var rows = await ReadListPageAsync(connection, dataSql, parameters, 0, rowIds.Length, cancellationToken);
        return rows.Select(row => row with { Mailbox = mailbox }).ToList();
    }

    /// <summary>User + activity + current-stage filter shared by both by-activity passes. Null when the mailbox table is missing.</summary>
    private async Task<ByActivityFilter?> BuildByActivityFilterAsync(
        NpgsqlConnection connection,
        LegacyMailboxTableKind kind,
        string suffix,
        string fullWorkflowKey,
        LegacyMailboxByActivityRequest request,
        string[] activityIds,
        CancellationToken cancellationToken)
    {
        var tablePrefix = ByActivityMailboxes.First(x => x.Kind == kind).Mailbox;
        var (_, tableFull, tableExists) = await ResolveMailboxTableAsync(
            connection, tablePrefix, suffix, fullWorkflowKey, cancellationToken);
        if (!tableExists)
            return null;

        var transactionTableName = $"transaction_{suffix}";
        var transactionTable = $"workflow.{transactionTableName}";
        var transactionTableExists = await TableExistsAsync(connection, transactionTableName, cancellationToken);
        var listRequest = new LegacyMailboxListRequest(
            kind,
            request.WorkflowId,
            InstanceId: null,
            TransactionId: null,
            request.CurrentUserId,
            PageNumber: 1,
            PageSize: ByActivityUnpagedLimit);
        var (whereSql, parameters) = BuildUserFilter(listRequest, transactionTable, transactionTableExists);
        whereSql += " AND LOWER(BTRIM(m.activity_id)) = ANY(@ActivityIds)";
        parameters.Add(new NpgsqlParameter("@ActivityIds", NpgsqlDbType.Array | NpgsqlDbType.Text)
        {
            Value = activityIds.Select(x => x.ToLowerInvariant()).ToArray()
        });
        if (transactionTableExists)
            whereSql += " AND " + BuildCurrentActivityMatchSql(transactionTable);

        return new ByActivityFilter(tableFull, whereSql, parameters, transactionTable, transactionTableExists);
    }

    /// <summary>
    /// Keeps a mailbox row only when its activity is the ticket's current stage.
    /// Open step wins. After workflow success, the END stage (Workflow Success) wins,
    /// so an older sent row is not returned on a previous stage.
    /// </summary>
    private static string BuildCurrentActivityMatchSql(string transactionTable)
    {
        var instanceJoin = $"{TryCastInstanceId("m.workflow_instance_id")} = cur.workflow_instance_id";
        return $"""
EXISTS (
    SELECT 1
    FROM (
        SELECT DISTINCT ON (tx.workflow_instance_id)
            tx.workflow_instance_id,
            tx.activity_id
        FROM {transactionTable} tx
        WHERE tx.is_deleted = false
        ORDER BY tx.workflow_instance_id,
            CASE
                WHEN tx.action_status = 0 AND UPPER(TRIM(COALESCE(tx.stage_type, ''))) <> 'END' THEN 0
                WHEN {WorkflowStepTransitionHelper.FinishedEndRowSql("tx")} THEN 1
                ELSE 2
            END,
            tx.id DESC
    ) cur
    WHERE {instanceJoin}
      AND REPLACE(LOWER(BTRIM(COALESCE(cur.activity_id, ''))), '-', '')
        = REPLACE(LOWER(BTRIM(COALESCE(m.activity_id, ''))), '-', '')
)
""";
    }

    private async Task EnrichFormDataAsync(
        NpgsqlConnection connection,
        IList<LegacyMailboxRowDto> items,
        CancellationToken cancellationToken)
    {
        var controlsByForm = new Dictionary<string, List<FormControlSlot>>(StringComparer.OrdinalIgnoreCase);
        var allControlsByForm = new Dictionary<string, List<FormControlNode>>(StringComparer.OrdinalIgnoreCase);

        // Rows without stored form_data (e.g. migrated tickets) read it from the form's ezfb table:
        // one batch per form for the whole page, not about 5 round trips per row.
        var loadedFormData = new Dictionary<(string FormId, Guid EntryId), string>();
        foreach (var group in items
                     .Where(r => string.IsNullOrWhiteSpace(r.FormData) && !string.IsNullOrWhiteSpace(r.FormId))
                     .Select(r => (FormId: r.FormId!, EntryId: Guid.TryParse(r.FormEntryId, out var id) ? id : Guid.Empty))
                     .Where(x => x.EntryId != Guid.Empty)
                     .GroupBy(x => x.FormId, StringComparer.OrdinalIgnoreCase))
        {
            var batch = await _formDataLoader.LoadFormDataJsonBatchAsync(
                group.Key, group.Select(x => x.EntryId).Distinct().ToArray(), deleted: false, cancellationToken);
            foreach (var (entryId, json) in batch)
                loadedFormData[(group.Key.ToLowerInvariant(), entryId)] = json;
        }

        for (var i = 0; i < items.Count; i++)
        {
            var row = items[i];
            var formData = row.FormData;
            if (string.IsNullOrWhiteSpace(formData)
                && !string.IsNullOrWhiteSpace(row.FormId)
                && Guid.TryParse(row.FormEntryId, out var entryId)
                && entryId != Guid.Empty)
            {
                formData = loadedFormData.GetValueOrDefault((row.FormId.ToLowerInvariant(), entryId));
            }

            if (string.IsNullOrWhiteSpace(row.FormId))
            {
                if (!string.Equals(formData, row.FormData, StringComparison.Ordinal))
                    items[i] = row with { FormData = formData };
                continue;
            }

            if (!allControlsByForm.TryGetValue(row.FormId, out var allControls))
            {
                allControls = await LoadAllFormControlsAsync(connection, row.FormId, cancellationToken);
                allControlsByForm[row.FormId] = allControls;
            }

            // The frontend needs a stable jsonId key, not the human label. WorkflowEzfbFormDataLoader
            // deliberately emits both (Label primary + jsonId alias) for new-form columns, and FTL's
            // table-row writer duplicates both per cell too -- collapse every such pair down to
            // jsonId-only here, at any nesting depth (including inside DYNAMIC_TABLE row arrays),
            // so inbox/sent/completed is always jsonId-keyed regardless of where formData came from.
            formData = NormalizeFormDataKeysToJsonId(formData, allControls);

            if (!controlsByForm.TryGetValue(row.FormId, out var controls))
            {
                controls = await LoadRootFormControlsAsync(connection, row.FormId, cancellationToken);
                controlsByForm[row.FormId] = controls;
            }

            formData = IncludeEveryControl(formData, controls);
            if (!string.Equals(formData, row.FormData, StringComparison.Ordinal))
                items[i] = row with { FormData = formData };
        }

        // Multi-form requests: add the other filled forms' values, so the title and preview fields
        // can come from any form.
        var instanceIds = items
            .Select(r => Guid.TryParse(r.WorkflowInstanceId, out var id) ? id : Guid.Empty)
            .Where(id => id != Guid.Empty)
            .Distinct()
            .ToArray();
        var connected = await ConnectedFormValuesMerger.LoadAsync(connection, instanceIds, cancellationToken);
        if (connected.Count == 0)
            return;
        for (var i = 0; i < items.Count; i++)
        {
            var row = items[i];
            if (!Guid.TryParse(row.WorkflowInstanceId, out var instanceId)
                || !connected.TryGetValue(instanceId.ToString(), out var forms))
                continue;
            var merged = ConnectedFormValuesMerger.Merge(row.FormData, row.FormId, forms);
            if (!string.Equals(merged, row.FormData, StringComparison.Ordinal))
                items[i] = row with { FormData = merged };
        }
    }

    internal sealed record FormControlNode(int Id, int ParentId, string JsonId, string? Name, string? ColumnName = null);

    private static async Task<List<FormControlNode>> LoadAllFormControlsAsync(
        NpgsqlConnection connection,
        string formId,
        CancellationToken cancellationToken)
    {
        // to_jsonb: older tenant databases may not have the "columnName" column yet.
        const string sql = """
            SELECT c.id, COALESCE(c."parentId", 0), c."jsonId", c.name, to_jsonb(c) ->> 'columnName'
            FROM dbo."wFormControl" c
            WHERE c."wFormId" = @FormId
              AND c."isDeleted" = false
              AND c."jsonId" IS NOT NULL
              AND BTRIM(c."jsonId") <> ''
            ORDER BY c.id
            """;
        var controls = new List<FormControlNode>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@FormId", formId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            controls.Add(new FormControlNode(
                reader.GetInt32(0),
                reader.GetInt32(1),
                reader.GetString(2).Trim(),
                reader.IsDBNull(3) ? null : reader.GetString(3),
                reader.IsDBNull(4) ? null : reader.GetString(4)));
        }

        return controls;
    }

    /// <summary>The jsonIds and label-to-jsonId names that keys of one object are resolved against.</summary>
    private sealed record ControlKeys(HashSet<string> JsonIds, Dictionary<string, string> NameToJsonId);

    /// <summary>
    /// Rewrites formData so every control is keyed by its jsonId only. Properties already named
    /// with a known jsonId win; a label-named property for the same control is dropped once its
    /// jsonId counterpart has been written (or renamed to the jsonId if no counterpart exists).
    /// Unrecognized keys (e.g. FTL's "quote_2"/"compare" wrapper keys) pass through unchanged.
    /// Applied recursively so nested DYNAMIC_TABLE row objects get the same treatment.
    /// Inside a table's rows, keys are matched to that table's own columns first: column names
    /// often repeat the table's name, or a column of another table.
    /// </summary>
    internal static string? NormalizeFormDataKeysToJsonId(string? formData, IReadOnlyList<FormControlNode> allControls)
    {
        if (string.IsNullOrWhiteSpace(formData) || allControls.Count == 0)
            return formData;

        var formKeys = new ControlKeys(
            new HashSet<string>(StringComparer.OrdinalIgnoreCase),
            new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase));
        foreach (var control in allControls)
        {
            formKeys.JsonIds.Add(control.JsonId);
            if (!string.IsNullOrWhiteSpace(control.Name))
                formKeys.NameToJsonId.TryAdd(control.Name.Trim(), control.JsonId);
        }

        var childKeys = BuildChildKeys(allControls);

        try
        {
            using var doc = JsonDocument.Parse(formData);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
                return formData;

            using var stream = new MemoryStream();
            using (var writer = new Utf8JsonWriter(stream))
                WriteWithJsonIdKeys(writer, doc.RootElement, formKeys, childKeys, scope: null);

            return Encoding.UTF8.GetString(stream.ToArray());
        }
        catch (JsonException)
        {
            return formData;
        }
    }

    /// <summary>Keys of each control that has child controls (a table's columns), by the parent's jsonId.</summary>
    private static Dictionary<string, ControlKeys> BuildChildKeys(IReadOnlyList<FormControlNode> allControls)
    {
        var result = new Dictionary<string, ControlKeys>(StringComparer.OrdinalIgnoreCase);
        var byId = allControls.ToDictionary(c => c.Id);
        foreach (var group in allControls.Where(c => c.ParentId != 0).GroupBy(c => c.ParentId))
        {
            if (!byId.TryGetValue(group.Key, out var parent))
                continue;

            var keys = new ControlKeys(
                new HashSet<string>(group.Select(c => c.JsonId), StringComparer.OrdinalIgnoreCase),
                new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase));

            // Stored table cells are keyed by column name, else label, so that key wins over a
            // sibling's label.
            foreach (var child in group)
            {
                var storedKey = string.IsNullOrWhiteSpace(child.ColumnName) ? child.Name : child.ColumnName;
                if (!string.IsNullOrWhiteSpace(storedKey))
                    keys.NameToJsonId.TryAdd(storedKey.Trim(), child.JsonId);
            }

            foreach (var child in group)
            {
                if (!string.IsNullOrWhiteSpace(child.Name))
                    keys.NameToJsonId.TryAdd(child.Name.Trim(), child.JsonId);
            }

            result.TryAdd(parent.JsonId, keys);
        }

        return result;
    }

    /// <param name="scope">Columns of the table whose value is being written; null outside tables.</param>
    private static void WriteWithJsonIdKeys(
        Utf8JsonWriter writer,
        JsonElement element,
        ControlKeys formKeys,
        IReadOnlyDictionary<string, ControlKeys> childKeys,
        ControlKeys? scope)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                writer.WriteStartObject();
                var written = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var ownKeys = scope ?? formKeys;

                void Write(string key, JsonElement value, bool isColumnOfScope)
                {
                    if (!written.Add(key))
                        return;

                    // A table's value takes that table's columns; a cell's value leaves them; a
                    // wrapper key (e.g. "rows") keeps them.
                    var valueScope = childKeys.TryGetValue(key, out var columns)
                        ? columns
                        : isColumnOfScope ? null : scope;
                    writer.WritePropertyName(key);
                    WriteWithJsonIdKeys(writer, value, formKeys, childKeys, valueScope);
                }

                // jsonId-named properties are authoritative -- write these first.
                foreach (var prop in element.EnumerateObject())
                {
                    if (ownKeys.JsonIds.Contains(prop.Name))
                        Write(prop.Name, prop.Value, scope != null);
                }

                // Label-named columns of this table: skipped if the jsonId was written above (the
                // label duplicate is dropped), otherwise renamed to the jsonId.
                if (scope != null)
                {
                    foreach (var prop in element.EnumerateObject())
                    {
                        if (!scope.JsonIds.Contains(prop.Name)
                            && scope.NameToJsonId.TryGetValue(prop.Name, out var columnId))
                            Write(columnId, prop.Value, isColumnOfScope: true);
                    }
                }

                // Everything else resolves against the whole form (jsonIds first); unknown keys
                // pass through.
                foreach (var prop in element.EnumerateObject().OrderByDescending(p => formKeys.JsonIds.Contains(p.Name)))
                {
                    if (ownKeys.JsonIds.Contains(prop.Name)
                        || (scope != null && scope.NameToJsonId.ContainsKey(prop.Name)))
                        continue;

                    var key = !formKeys.JsonIds.Contains(prop.Name)
                        && formKeys.NameToJsonId.TryGetValue(prop.Name, out var mapped)
                            ? mapped
                            : prop.Name;
                    Write(key, prop.Value, isColumnOfScope: false);
                }

                writer.WriteEndObject();
                break;

            case JsonValueKind.Array:
                writer.WriteStartArray();
                foreach (var item in element.EnumerateArray())
                    WriteWithJsonIdKeys(writer, item, formKeys, childKeys, scope);
                writer.WriteEndArray();
                break;

            default:
                element.WriteTo(writer);
                break;
        }
    }

    private static async Task<List<FormControlSlot>> LoadRootFormControlsAsync(
        NpgsqlConnection connection,
        string formId,
        CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT "jsonId", type
            FROM dbo."wFormControl"
            WHERE "wFormId" = @FormId
              AND "isDeleted" = false
              AND COALESCE("parentId", 0) = 0
              AND "jsonId" IS NOT NULL
              AND BTRIM("jsonId") <> ''
            ORDER BY id
            """;
        var controls = new List<FormControlSlot>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@FormId", formId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var type = reader.IsDBNull(1) ? string.Empty : reader.GetString(1);
            controls.Add(new FormControlSlot(
                reader.GetString(0).Trim(),
                type.Contains("TABLE", StringComparison.OrdinalIgnoreCase)));
        }

        return controls;
    }

    /// <summary>Every root control jsonId is returned. Missing values are "" and missing tables are [].</summary>
    private static string? IncludeEveryControl(string? formData, IReadOnlyList<FormControlSlot> controls)
    {
        if (controls.Count == 0)
            return formData;

        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartObject();
            var written = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (!string.IsNullOrWhiteSpace(formData))
            {
                try
                {
                    using var doc = JsonDocument.Parse(formData);
                    if (doc.RootElement.ValueKind == JsonValueKind.Object)
                    {
                        foreach (var prop in doc.RootElement.EnumerateObject())
                        {
                            if (!written.Add(prop.Name))
                                continue;
                            writer.WritePropertyName(prop.Name);
                            prop.Value.WriteTo(writer);
                        }
                    }
                }
                catch (JsonException)
                {
                }
            }

            foreach (var control in controls)
            {
                if (!written.Add(control.JsonId))
                    continue;
                writer.WritePropertyName(control.JsonId);
                if (control.IsTable)
                {
                    writer.WriteStartArray();
                    writer.WriteEndArray();
                }
                else
                {
                    writer.WriteStringValue(string.Empty);
                }
            }

            writer.WriteEndObject();
        }

        return Encoding.UTF8.GetString(stream.ToArray());
    }

    private sealed record FormControlSlot(string JsonId, bool IsTable);

    private async Task EnrichRepositoryItemAsync(IList<LegacyMailboxRowDto> items, CancellationToken cancellationToken)
    {
        if (_tenantContext.TenantId is not Guid tenantId || tenantId == Guid.Empty)
            return;

        var cache = new Dictionary<(Guid RepoId, Guid ItemId), LegacyMailboxRepositoryItemDto?>();

        for (var i = 0; i < items.Count; i++)
        {
            var row = items[i];
            if (string.IsNullOrWhiteSpace(row.RepositoryId) || string.IsNullOrWhiteSpace(row.ItemId))
                continue;
            if (!Guid.TryParse(row.RepositoryId, out var repoId) || repoId == Guid.Empty)
                continue;
            if (!Guid.TryParse(row.ItemId, out var itemId) || itemId == Guid.Empty)
                continue;

            var key = (repoId, itemId);
            if (!cache.TryGetValue(key, out var snapshot))
            {
                snapshot = await LoadRepositoryItemSnapshotAsync(tenantId, repoId, itemId, cancellationToken);
                cache[key] = snapshot;
            }

            if (snapshot is null)
                continue;

            items[i] = row with { RepositoryItem = snapshot };
        }
    }

    private async Task<LegacyMailboxRepositoryItemDto?> LoadRepositoryItemSnapshotAsync(
        Guid tenantId,
        Guid repositoryId,
        Guid itemId,
        CancellationToken cancellationToken)
    {
        try
        {
            var detail = await _repositoryItems.GetItemAsync(repositoryId, tenantId, itemId, cancellationToken);
            if (detail is null)
                return null;

            return new LegacyMailboxRepositoryItemDto(
                detail.FileName,
                detail.FilePath,
                detail.FileType,
                detail.FileSize,
                detail.Fields);
        }
        catch
        {
            // Missing repo / deleted item must not break mailbox list.
            return null;
        }
    }

    public async Task<LegacyMailboxInstanceCountResult> GetInstanceCountsAsync(
        LegacyMailboxInstanceCountRequest request,
        CancellationToken cancellationToken = default)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException("Tenant connection string not resolved.");

        var suffix = request.WorkflowId.ToString("N")[..8];
        var fullWorkflowKey = request.WorkflowId.ToString("N");

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var transactionTableName = $"transaction_{suffix}";
        var transactionTable = $"workflow.{transactionTableName}";
        var transactionTableExists = await TableExistsAsync(connection, transactionTableName, cancellationToken);
        var (inboxCount, inboxExists) = await CountMailboxTableAsync(
            connection, "inbox", suffix, fullWorkflowKey, request, LegacyMailboxTableKind.Inbox, transactionTable, transactionTableExists, cancellationToken);
        var (sentCount, sentExists) = await CountMailboxTableAsync(
            connection, "sent", suffix, fullWorkflowKey, request, LegacyMailboxTableKind.Sent, transactionTable, transactionTableExists, cancellationToken);
        var (completedCount, completedExists) = await CountMailboxTableAsync(
            connection, "completed", suffix, fullWorkflowKey, request, LegacyMailboxTableKind.Completed, transactionTable, transactionTableExists, cancellationToken);

        return new LegacyMailboxInstanceCountResult(
            request.WorkflowId,
            inboxCount,
            sentCount,
            completedCount,
            inboxExists,
            sentExists,
            completedExists);
    }

    private static async Task<(int Count, bool TableExists)> CountMailboxTableAsync(
        NpgsqlConnection connection,
        string tablePrefix,
        string suffix,
        string fullWorkflowKey,
        LegacyMailboxInstanceCountRequest request,
        LegacyMailboxTableKind kind,
        string transactionTable,
        bool transactionTableExists,
        CancellationToken cancellationToken)
    {
        var (tableName, tableFull, exists) = await ResolveMailboxTableAsync(
            connection, tablePrefix, suffix, fullWorkflowKey, cancellationToken);
        if (!exists)
            return (0, false);

        var keepStageRows = KeepMjbStageRows(request.WorkflowId);
        var (whereSql, parameters) = BuildUserFilter(request, kind, transactionTable, transactionTableExists, keepStageRows);
        var countSql = BuildCountSql(tableFull, whereSql, latestOnlyPerInstance: !keepStageRows);
        await using var cmd = new NpgsqlCommand(AdaptUuidGuards(connection, countSql), connection) { CommandTimeout = 120 };
        foreach (var p in parameters)
            cmd.Parameters.Add(CloneParameter(p));

        var count = Convert.ToInt32(await cmd.ExecuteScalarAsync(cancellationToken));
        return (count, true);
    }

    private static (string WhereSql, List<NpgsqlParameter> Parameters) BuildUserFilter(
        LegacyMailboxInstanceCountRequest request,
        LegacyMailboxTableKind kind,
        string transactionTable,
        bool transactionTableExists,
        bool keepStageRows = false) =>
        BuildUserFilterCore(
            request.CurrentUserId, kind, transactionTable, transactionTableExists,
            instanceId: null, transactionId: null, keepStageRows);

    private static (string WhereSql, List<NpgsqlParameter> Parameters) BuildUserFilter(
        LegacyMailboxListRequest request,
        string transactionTable,
        bool transactionTableExists,
        bool keepStageRows = false) =>
        BuildUserFilterCore(
            request.CurrentUserId,
            request.Kind,
            transactionTable,
            transactionTableExists,
            request.InstanceId,
            request.TransactionId,
            keepStageRows,
            request.IgnoreUserFilter);

    private static bool KeepMjbStageRows(Guid workflowId) =>
        workflowId == MjbUsAgent.WorkflowId;

    private static (string WhereSql, List<NpgsqlParameter> Parameters) BuildUserFilterCore(
        Guid currentUserId,
        LegacyMailboxTableKind kind,
        string transactionTable,
        bool transactionTableExists,
        Guid? instanceId,
        string? transactionId,
        bool keepStageRows = false,
        bool ignoreUserFilter = false)
    {
        var userId = currentUserId.ToString("D");
        var whereParts = new List<string>();
        var parameters = new List<NpgsqlParameter>
        {
            new("@CurrentUserId", userId),
            new("@CurrentUserGuid", currentUserId)
        };

        if (kind == LegacyMailboxTableKind.Inbox)
        {
            if (transactionTableExists)
            {
                // Inbox is only the current assignee (not the starter/CreatedBy of the next step),
                // unless the caller explicitly asked to skip that (e.g. locate-by-instance).
                if (!ignoreUserFilter)
                    whereParts.Add(BuildInboxMailboxUserMatchSql("m"));
                whereParts.AddRange(BuildInboxOpenTransactionFilter(transactionTable));
            }
            else if (!ignoreUserFilter)
                whereParts.Add(BuildInboxMailboxUserMatchSql("m"));
        }
        else
        {
            if (!ignoreUserFilter)
                whereParts.Add(BuildMailboxUserMatchSql("m"));
            if (transactionTableExists)
                whereParts.AddRange(BuildTransactionStateFilter(kind, transactionTable, keepStageRows));
        }

        if (instanceId is Guid instanceGuid && instanceGuid != Guid.Empty)
        {
            whereParts.Add("m.workflow_instance_id = @InstanceId");
            parameters.Add(new NpgsqlParameter("@InstanceId", instanceGuid.ToString("D")));
        }

        if (!string.IsNullOrWhiteSpace(transactionId))
        {
            whereParts.Add("m.transaction_id = @TransactionId");
            parameters.Add(new NpgsqlParameter("@TransactionId", transactionId.Trim()));
        }

        return (string.Join(" AND ", whereParts), parameters);
    }

    /// <summary>Inbox: current assignee (or group), not transaction CreatedBy.</summary>
    private static string BuildInboxMailboxUserMatchSql(string alias) => $"""
(
    {alias}.user_id = @CurrentUserId
    OR (
        {alias}.group_id IS NOT NULL
        AND EXISTS (
            SELECT 1
            FROM workflow."groupUser" gu
            WHERE gu."GroupId" = {alias}.group_id
              AND gu."UserId" = @CurrentUserGuid
              AND gu."IsDeleted" = false
        )
    )
)
""";

    /// <summary>Sent/Completed: assignee, creator, or group member.</summary>
    private static string BuildMailboxUserMatchSql(string alias) => $"""
(
    {alias}.user_id = @CurrentUserId
    OR {alias}.transaction_created_by = @CurrentUserId
    OR (
        {alias}.group_id IS NOT NULL
        AND EXISTS (
            SELECT 1
            FROM workflow."groupUser" gu
            WHERE gu."GroupId" = {alias}.group_id
              AND gu."UserId" = @CurrentUserGuid
              AND gu."IsDeleted" = false
        )
    )
)
""";

    private static string BuildInboxAssigneeMatchSql(string alias, bool matchConfiguredUsers = false)
    {
        var configuredUsers = matchConfiguredUsers
            ? $"""
    OR (
        {alias}.user_ids IS NOT NULL
        AND position(lower(@CurrentUserId) in lower({alias}.user_ids)) > 0
    )
"""
            : "";

        return $"""
(
    {alias}.activity_user_id = @CurrentUserGuid
    OR (
        {alias}.activity_group_id IS NOT NULL
        AND EXISTS (
            SELECT 1
            FROM workflow."groupUser" gu
            WHERE gu."GroupId" = {alias}.activity_group_id
              AND gu."UserId" = @CurrentUserGuid
              AND gu."IsDeleted" = false
        )
    ){configuredUsers}
)
""";
    }

    private static string BuildTransactionParticipantMatchSql(string alias) => $"""
(
    {alias}.activity_user_id = @CurrentUserGuid
    OR {alias}.created_by = @CurrentUserGuid
    OR {alias}.modified_by = @CurrentUserGuid
    OR (
        {alias}.activity_group_id IS NOT NULL
        AND EXISTS (
            SELECT 1
            FROM workflow."groupUser" gu
            WHERE gu."GroupId" = {alias}.activity_group_id
              AND gu."UserId" = @CurrentUserGuid
              AND gu."IsDeleted" = false
        )
    )
)
""";

    /// <summary>
    /// A request waiting on a Workflow Connector step has an open row on it, but nobody acts there:
    /// it is not in anyone's Inbox and stays in Sent for the people who moved it there.
    /// </summary>
    private static readonly string ConnectorStageType = WorkflowConnectorJson.BlockType.ToUpperInvariant();

    /// <summary>Inbox = open transaction (action_status 0) for this instance and user.</summary>
    private static IEnumerable<string> BuildInboxOpenTransactionFilter(string transactionTable)
    {
        var instanceJoin = $"{TryCastInstanceId("m.workflow_instance_id")} = tx.workflow_instance_id";
        var assigneeMatch = BuildInboxAssigneeMatchSql("tx", matchConfiguredUsers: true);
        yield return $"""
EXISTS (
    SELECT 1
    FROM {transactionTable} tx
    WHERE tx.is_deleted = false
      AND tx.action_status = 0
      AND UPPER(TRIM(COALESCE(tx.stage_type, ''))) NOT IN ('END', '{ConnectorStageType}')
      AND {instanceJoin}
      AND {assigneeMatch}
)
""";
        // A request that reached End is Completed, never Inbox (even if a step row was left open).
        yield return $"""
NOT EXISTS (
    SELECT 1
    FROM {transactionTable} tx_end
    WHERE tx_end.is_deleted = false
      AND tx_end.workflow_instance_id = {TryCastInstanceId("m.workflow_instance_id")}
      AND {WorkflowStepTransitionHelper.FinishedEndRowSql("tx_end")}
)
""";
    }

    /// <summary>Hide sent rows when the current user still has the same instance in inbox (self-assign).</summary>
    private static string BuildSentExcludeOpenInboxForCurrentUserFilter(string transactionTable)
    {
        var instanceJoin = $"{TryCastInstanceId("m.workflow_instance_id")} = tx_open.workflow_instance_id";
        var assigneeMatch = BuildInboxAssigneeMatchSql("tx_open");
        return $"""
NOT EXISTS (
    SELECT 1
    FROM {transactionTable} tx_open
    WHERE tx_open.is_deleted = false
      AND tx_open.action_status = 0
      AND UPPER(TRIM(COALESCE(tx_open.stage_type, ''))) NOT IN ('END', '{ConnectorStageType}')
      AND {instanceJoin}
      AND {assigneeMatch}
)
""";
    }

    /// <summary>
    /// Sent: submitted steps (action_status 1), or open Forward watches (still open but current user is not assignee).
    /// Completed: END stage.
    /// </summary>
    private static IEnumerable<string> BuildTransactionStateFilter(
        LegacyMailboxTableKind kind,
        string transactionTable,
        bool keepStageRows = false)
    {
        var instanceJoin = $"{TryCastInstanceId("m.workflow_instance_id")} = tx.workflow_instance_id";
        var participantMatch = BuildTransactionParticipantMatchSql("tx");
        var workflowCompleted = $"""
NOT EXISTS (
    SELECT 1
    FROM {transactionTable} tx_end
    WHERE tx_end.is_deleted = false
      AND tx_end.workflow_instance_id = {TryCastInstanceId("m.workflow_instance_id")}
      AND {WorkflowStepTransitionHelper.FinishedEndRowSql("tx_end")}
)
""";

        switch (kind)
        {
            case LegacyMailboxTableKind.Sent:
                yield return workflowCompleted;
                // Include open Forward watches: step stays action_status=0 after Forward,
                // but forwarder must still see the ticket in Sent until Completed.
                yield return $"""
EXISTS (
    SELECT 1
    FROM {transactionTable} tx
    WHERE tx.is_deleted = false
      AND UPPER(TRIM(COALESCE(tx.stage_type, ''))) <> 'END'
      AND {instanceJoin}
      AND {participantMatch}
      AND (
            tx.action_status = 1
         OR (
              tx.action_status = 0
              AND (tx.activity_user_id IS NULL OR tx.activity_user_id IS DISTINCT FROM @CurrentUserGuid)
            )
          )
)
""";
                // Same user still has an open inbox task — show inbox only, not sent.
                // MJB keeps the finished stage in sent while the next agent step is in inbox.
                if (!keepStageRows)
                    yield return BuildSentExcludeOpenInboxForCurrentUserFilter(transactionTable);
                break;
            case LegacyMailboxTableKind.Completed:
                yield return $"""
EXISTS (
    SELECT 1
    FROM {transactionTable} tx
    WHERE tx.is_deleted = false
      AND {WorkflowStepTransitionHelper.FinishedEndRowSql("tx")}
      AND {instanceJoin}
)
""";
                break;
        }
    }

    /// <summary>One current row per instance (latest transaction). Skip when a specific transaction is requested.</summary>
    private static bool ShouldReturnLatestOnlyPerInstance(LegacyMailboxListRequest request) =>
        string.IsNullOrWhiteSpace(request.TransactionId);

    private static string BuildCountSql(string tableFull, string whereSql, bool latestOnlyPerInstance)
    {
        if (!latestOnlyPerInstance)
            return $"SELECT COUNT(*) FROM {tableFull} m WHERE {whereSql};";

        return $@"
SELECT COUNT(*)
FROM (
    SELECT
        ROW_NUMBER() OVER (
            PARTITION BY m.workflow_instance_id
            ORDER BY m.transaction_created_at DESC, m.id DESC) AS mailbox_rn
    FROM {tableFull} m
    WHERE {whereSql}
) ranked
WHERE ranked.mailbox_rn = 1;";
    }

    /// <summary>Ticket current stage: open step first, else END, else latest transaction.</summary>
    private static string BuildCurrentStageJoin(string transactionTable, bool transactionTableExists)
    {
        if (!transactionTableExists)
        {
            return """
LEFT JOIN LATERAL (
    SELECT
        NULL::text AS current_stage_type,
        NULL::text AS current_stage_name,
        NULL::text AS current_activity_user_email,
        NULL::text AS current_activity_id
) cs ON true
LEFT JOIN LATERAL (
    SELECT NULL::text AS requester_email, NULL::text AS requester_user_id
) rq ON true
""";
        }

        return $@"
LEFT JOIN LATERAL (
    SELECT
        tx.stage_type AS current_stage_type,
        tx.stage_name AS current_stage_name,
        au.""Email"" AS current_activity_user_email,
        tx.activity_id::text AS current_activity_id
    FROM {transactionTable} tx
    LEFT JOIN users.""Users"" au ON au.""Id"" = tx.activity_user_id AND au.""IsDeleted"" = false
    WHERE tx.is_deleted = false
      AND tx.workflow_instance_id = {TryCastInstanceId("m.workflow_instance_id")}
    ORDER BY
        CASE
            WHEN tx.action_status = 0 AND UPPER(TRIM(COALESCE(tx.stage_type, ''))) <> 'END' THEN 0
            WHEN {WorkflowStepTransitionHelper.FinishedEndRowSql("tx")} THEN 1
            ELSE 2
        END,
        tx.id DESC
    LIMIT 1
) cs ON true
LEFT JOIN LATERAL (
    SELECT su.""Email"" AS requester_email, first_tx.created_by::text AS requester_user_id
    FROM {transactionTable} first_tx
    LEFT JOIN users.""Users"" su ON su.""Id"" = first_tx.created_by AND su.""IsDeleted"" = false
    WHERE first_tx.is_deleted = false
      AND first_tx.workflow_instance_id = {TryCastInstanceId("m.workflow_instance_id")}
    ORDER BY first_tx.id
    LIMIT 1
) rq ON true";
    }

    private static string BuildListSql(
        string tableFull,
        string whereSql,
        string agentJoin,
        string currentStageJoin,
        bool latestOnlyPerInstance,
        bool useRowStage = false,
        bool showViewerActions = false)
    {
        // Other workflows show the ticket's current stage. MJB shows the stage stored on that inbox/sent/completed row.
        var stageTypeSql = useRowStage
            ? "m.stage_type AS stage_type"
            : "COALESCE(cs.current_stage_type, m.stage_type) AS stage_type";
        var stageSql = useRowStage
            ? "m.stage AS stage"
            : "COALESCE(cs.current_stage_name, m.stage) AS stage";
        // The block the stage above is on (read by name in MapRow). activity_id stays the row's own step.
        var currentActivitySql = useRowStage
            ? "m.activity_id AS current_activity_id"
            : "COALESCE(cs.current_activity_id, m.activity_id) AS current_activity_id";
        // Inbox rows for every user on the step must look like that user's own task,
        // otherwise the client hides approve/verify because activityUserEmail is the first user only.
        var activityUserEmailSql = showViewerActions
            ? """
    CASE
        WHEN m.user_id = @CurrentUserId AND COALESCE(m."action", 1) = 1
            THEN COALESCE(viewer."Email", cs.current_activity_user_email, m.activity_user_email)
        ELSE COALESCE(cs.current_activity_user_email, m.activity_user_email)
    END AS activity_user_email
"""
            : "    COALESCE(cs.current_activity_user_email, m.activity_user_email) AS activity_user_email";
        var viewerJoin = showViewerActions
            ? """
LEFT JOIN users."Users" viewer ON viewer."Id" = @CurrentUserGuid AND viewer."IsDeleted" = false
"""
            : "";
        var selectColumns = $"""
    m.id, m.user_id, m.group_id, m.workflow_id, m.name, m.workflow_instance_id, m.reference_number, m.created_at_utc, m.started_at_utc, m.completed_at_utc, m.context,
    m.transaction_id, m.activity_id, m.rule_id,
    {stageTypeSql},
    {stageSql},
    m.review,
    m.transaction_created_at, m.transaction_created_by, m.transaction_created_by_email,
    m.transaction_modified_at, m.transaction_modified_by,
    m.repository_id, m.item_id, m.form_id, m.form_entry_id, m.form_data,
    m.ml_prediction, m.ml_condition, m.user_type,
    COALESCE(NULLIF(m.created_by_name, ''), rq.requester_email) AS created_by_name,
    COALESCE(m.last_action_stage_type, m.stage_type) AS last_action_stage_type,
    COALESCE(m.last_action_stage_name, m.stage) AS last_action_stage_name,
    m.last_action,
    m.comments_count, m.attachment_count,
    {activityUserEmailSql},
    m.activity_group_name,
    av.agent_validation_workflow_id,
    COALESCE(av.agent_response, '') AS agent_response,
    COALESCE(av.agent_html_response, '') AS agent_html,
    av.qualify_agent_response,
    av.quote_agent_response,
    av.classification_agent_response,
    av.ocr_agent_response,
    av.ftp_agent_response,
    COALESCE(m."action", 1) AS action,
    {currentActivitySql},
    rq.requester_user_id
""";

        if (!latestOnlyPerInstance)
        {
            return $@"
SELECT
{selectColumns}
FROM {tableFull} m
{currentStageJoin}
{viewerJoin}
{agentJoin}
WHERE {whereSql}
ORDER BY m.transaction_created_at DESC, m.id DESC
OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY;";
        }

        // Rank only the key columns (wide columns like form_data would be sorted for every matching
        // row, spilling to disk on big mailboxes), page, then read the full rows for the page only.
        // total_count is the number of tickets (rank-1 rows) before paging, so the list does not
        // need a second pass over the same filter to count (see TotalCountColumn).
        return $@"
WITH mailbox_ranked AS (
    SELECT
        m.id,
        m.transaction_created_at,
        ROW_NUMBER() OVER (
            PARTITION BY m.workflow_instance_id
            ORDER BY m.transaction_created_at DESC, m.id DESC) AS mailbox_rn
    FROM {tableFull} m
    WHERE {whereSql}
),
page_keys AS (
    SELECT r.id, COUNT(*) OVER () AS total_count
    FROM mailbox_ranked r
    WHERE r.mailbox_rn = 1
    ORDER BY r.transaction_created_at DESC, r.id DESC
    OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY
)
SELECT
{selectColumns},
    pk.total_count
FROM page_keys pk
JOIN {tableFull} m ON m.id = pk.id
{currentStageJoin}
{viewerJoin}
{agentJoin}
ORDER BY m.transaction_created_at DESC, m.id DESC;";
    }

    private static async Task<int> ExecuteCountAsync(
        NpgsqlConnection connection,
        string countSql,
        List<NpgsqlParameter> parameters,
        CancellationToken cancellationToken)
    {
        await using var countCmd = new NpgsqlCommand(AdaptUuidGuards(connection, countSql), connection) { CommandTimeout = 120 };
        foreach (var p in parameters)
            countCmd.Parameters.Add(CloneParameter(p));
        return Convert.ToInt32(await countCmd.ExecuteScalarAsync(cancellationToken));
    }

    /// <summary>Column after the mapped row columns, present only on the latest-per-instance list SQL.</summary>
    private const string TotalCountColumn = "total_count";

    private static async Task<List<LegacyMailboxRowDto>> ReadListPageAsync(
        NpgsqlConnection connection,
        string dataSql,
        List<NpgsqlParameter> parameters,
        int offset,
        int pageSize,
        CancellationToken cancellationToken) =>
        (await ReadListPageWithTotalAsync(connection, dataSql, parameters, offset, pageSize, cancellationToken)).Items;

    /// <summary>Total is the SQL's total_count column, or null when it has none or the page is empty.</summary>
    private static async Task<(List<LegacyMailboxRowDto> Items, int? Total)> ReadListPageWithTotalAsync(
        NpgsqlConnection connection,
        string dataSql,
        List<NpgsqlParameter> parameters,
        int offset,
        int pageSize,
        CancellationToken cancellationToken)
    {
        var items = new List<LegacyMailboxRowDto>();
        int? total = null;
        await using var cmd = new NpgsqlCommand(AdaptUuidGuards(connection, dataSql), connection) { CommandTimeout = 120 };
        foreach (var p in parameters)
            cmd.Parameters.Add(CloneParameter(p));
        cmd.Parameters.AddWithValue("@Offset", offset);
        cmd.Parameters.AddWithValue("@PageSize", pageSize);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        var totalOrdinal = -1;
        for (var i = 0; i < reader.FieldCount; i++)
        {
            if (string.Equals(reader.GetName(i), TotalCountColumn, StringComparison.OrdinalIgnoreCase))
                totalOrdinal = i;
        }

        while (await reader.ReadAsync(cancellationToken))
        {
            items.Add(MapRow(reader));
            if (totalOrdinal >= 0 && total is null && !reader.IsDBNull(totalOrdinal))
                total = Convert.ToInt32(reader.GetValue(totalOrdinal));
        }

        return (items, total);
    }

    private static async Task<(string TableName, string TableFull, bool Exists)> ResolveMailboxTableAsync(
        NpgsqlConnection connection,
        string tablePrefix,
        string suffix,
        string fullWorkflowKey,
        CancellationToken cancellationToken)
    {
        var tableName = $"{tablePrefix}_{suffix}";
        if (await TableExistsAsync(connection, tableName, cancellationToken))
            return (tableName, $"workflow.{tableName}", true);

        var legacyTableName = $"{tablePrefix}_{fullWorkflowKey}";
        if (!string.Equals(legacyTableName, tableName, StringComparison.Ordinal)
            && await TableExistsAsync(connection, legacyTableName, cancellationToken))
            return (legacyTableName, $"workflow.{legacyTableName}", true);

        return (tableName, $"workflow.{tableName}", false);
    }

    private static NpgsqlParameter CloneParameter(NpgsqlParameter p) =>
        new(p.ParameterName, p.Value ?? DBNull.Value) { NpgsqlDbType = p.NpgsqlDbType };

    private static async Task<bool> TableExistsAsync(
        NpgsqlConnection connection,
        string tableName,
        CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT COUNT(*)
            FROM information_schema.tables
            WHERE table_schema = 'workflow' AND table_name = @TableName
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TableName", tableName);
        return Convert.ToInt32(await cmd.ExecuteScalarAsync(cancellationToken)) > 0;
    }

    private static LegacyMailboxRowDto MapRow(NpgsqlDataReader reader) =>
        new(
            Id: reader.GetInt32(0),
            UserId: reader.IsDBNull(1) ? null : reader.GetString(1),
            GroupId: reader.IsDBNull(2) ? null : reader.GetInt32(2),
            WorkflowId: reader.IsDBNull(3) ? null : reader.GetString(3),
            Name: reader.IsDBNull(4) ? null : reader.GetString(4),
            WorkflowInstanceId: reader.IsDBNull(5) ? null : reader.GetString(5),
            ReferenceNumber: reader.IsDBNull(6) ? null : reader.GetString(6),
            CreatedAtUtc: reader.IsDBNull(7) ? null : reader.GetDateTime(7),
            StartedAtUtc: reader.IsDBNull(8) ? null : reader.GetDateTime(8),
            CompletedAtUtc: reader.IsDBNull(9) ? null : reader.GetDateTime(9),
            Context: reader.IsDBNull(10) ? null : reader.GetString(10),
            TransactionId: reader.IsDBNull(11) ? null : reader.GetString(11),
            ActivityId: reader.IsDBNull(12) ? null : reader.GetString(12),
            RuleId: reader.IsDBNull(13) ? null : reader.GetString(13),
            StageType: reader.IsDBNull(14) ? null : reader.GetString(14),
            Stage: reader.IsDBNull(15) ? null : reader.GetString(15),
            Review: reader.IsDBNull(16) ? null : reader.GetString(16),
            TransactionCreatedAt: reader.IsDBNull(17) ? null : reader.GetDateTime(17),
            TransactionCreatedBy: reader.IsDBNull(18) ? null : reader.GetString(18),
            TransactionCreatedByEmail: reader.IsDBNull(19) ? null : reader.GetString(19),
            TransactionModifiedAt: reader.IsDBNull(20) ? null : reader.GetDateTime(20),
            TransactionModifiedBy: reader.IsDBNull(21) ? null : reader.GetString(21),
            RepositoryId: reader.IsDBNull(22) ? null : reader.GetString(22),
            ItemId: reader.IsDBNull(23) ? null : reader.GetString(23),
            FormId: reader.IsDBNull(24) ? null : reader.GetString(24),
            FormEntryId: reader.IsDBNull(25) ? null : reader.GetString(25),
            FormData: reader.IsDBNull(26) ? null : reader.GetString(26),
            MlPrediction: reader.IsDBNull(27) ? null : reader.GetString(27),
            MlCondition: reader.IsDBNull(28) ? null : reader.GetString(28),
            UserType: reader.IsDBNull(29) ? null : reader.GetString(29),
            CreatedByName: reader.IsDBNull(30) ? null : reader.GetString(30),
            LastActionStageType: reader.IsDBNull(31) ? null : reader.GetString(31),
            LastActionStageName: reader.IsDBNull(32) ? null : reader.GetString(32),
            LastAction: reader.IsDBNull(33) ? null : reader.GetString(33),
            CommentsCount: reader.IsDBNull(34) ? null : reader.GetInt32(34),
            AttachmentCount: reader.IsDBNull(35) ? null : reader.GetInt32(35),
            ActivityUserEmail: reader.IsDBNull(36) ? null : reader.GetString(36),
            ActivityGroupName: reader.IsDBNull(37) ? null : reader.GetString(37),
            AgentValidationWorkflowId: reader.IsDBNull(38) ? null : reader.GetString(38),
            AgentResponse: reader.IsDBNull(39) ? null : reader.GetString(39),
            AgentHtml: reader.IsDBNull(40) ? null : reader.GetString(40),
            QualifyAgentResponse: reader.FieldCount > 41 && !reader.IsDBNull(41) ? reader.GetString(41) : null,
            QuoteAgentResponse: reader.FieldCount > 42 && !reader.IsDBNull(42) ? reader.GetString(42) : null,
            ClassificationAgentResponse: reader.FieldCount > 43 && !reader.IsDBNull(43) ? reader.GetString(43) : null,
            OcrAgentResponse: reader.FieldCount > 44 && !reader.IsDBNull(44) ? reader.GetString(44) : null,
            FtpAgentResponse: reader.FieldCount > 45 && !reader.IsDBNull(45) ? reader.GetString(45) : null,
            Action: reader.FieldCount > 46 && !reader.IsDBNull(46) ? reader.GetInt32(46) : 1,
            CurrentActivityId: ReadOptionalText(reader, CurrentActivityIdColumn),
            RequesterUserId: ReadOptionalText(reader, "requester_user_id"));

    private const string CurrentActivityIdColumn = "current_activity_id";

    /// <summary>A text column read by name: null when this query does not select it or it is null.</summary>
    private static string? ReadOptionalText(NpgsqlDataReader reader, string column)
    {
        for (var i = 0; i < reader.FieldCount; i++)
        {
            if (string.Equals(reader.GetName(i), column, StringComparison.OrdinalIgnoreCase))
                return reader.IsDBNull(i) ? null : Convert.ToString(reader.GetValue(i));
        }

        return null;
    }

    private static async Task<string> BuildAgentValidationApplyAsync(
        NpgsqlConnection connection,
        string agentTableName,
        CancellationToken cancellationToken)
    {
        if (!await TableExistsAsync(connection, agentTableName, cancellationToken))
        {
            return """
LEFT JOIN LATERAL (
    SELECT
        NULL::text AS agent_validation_workflow_id,
        NULL::text AS agent_response,
        NULL::text AS agent_html_response,
        NULL::text AS qualify_agent_response,
        NULL::text AS quote_agent_response,
        NULL::text AS classification_agent_response,
        NULL::text AS ocr_agent_response,
        NULL::text AS ftp_agent_response
) av ON true
""";
        }

        return $@"
LEFT JOIN LATERAL (
    SELECT
        a.workflow_id::text AS agent_validation_workflow_id,
        a.agent_response,
        a.agent_html_response,
        {AgentResponseByTypeSql(agentTableName, "'QUALIFY_AGENT'")} AS qualify_agent_response,
        {AgentResponseByTypeSql(agentTableName, "'QUOTE_AGENT'")} AS quote_agent_response,
        {AgentResponseByTypeSql(agentTableName, "'CLASSIFICATION_AGENT', 'CLASSIFICATION'")} AS classification_agent_response,
        {AgentResponseByTypeSql(agentTableName, "'OCR', 'OCR_AGENT'")} AS ocr_agent_response,
        {AgentResponseByTypeSql(agentTableName, "'FTP_AGENT', 'FTP'")} AS ftp_agent_response
    FROM workflow.{agentTableName} a
    WHERE a.is_deleted = false
      AND a.process_id = {TryCastInstanceId("m.workflow_instance_id")}
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT 1
) av ON true";
    }

    private static string AgentResponseByTypeSql(string agentTableName, string typeList) => $"""
        (
            SELECT q.agent_response
            FROM workflow.{agentTableName} q
            WHERE q.is_deleted = false
              AND q.process_id = {TryCastInstanceId("m.workflow_instance_id")}
              AND UPPER(TRIM(COALESCE(q.type, ''))) IN ({typeList})
            ORDER BY q.created_at DESC, q.id DESC
            LIMIT 1
        )
        """;
}
