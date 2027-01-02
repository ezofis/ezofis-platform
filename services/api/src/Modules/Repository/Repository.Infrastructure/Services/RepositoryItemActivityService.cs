using System.Text.Json;
using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.SharedKernel.Audit;

namespace SaaSApp.Repository.Infrastructure.Services;

public sealed class RepositoryItemActivityService : IRepositoryItemActivityService
{
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IStaticRepositoryProvisioner _provisioner;
    private readonly IRequestVia? _via;

    public RepositoryItemActivityService(
        ITenantConnectionProvider connectionProvider,
        IStaticRepositoryProvisioner provisioner,
        IRequestVia? via = null)
    {
        _connectionProvider = connectionProvider;
        _provisioner = provisioner;
        _via = via;
    }

    public async Task<RepositoryItemTimelineResultDto?> GetTimelineAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        CancellationToken cancellationToken = default)
    {
        if (!await ItemExistsAsync(repositoryId, tenantId, itemId, cancellationToken))
            return null;

        var connectionString = RequireConnectionString();
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var stored = new List<RepositoryItemTimelineEventDto>();
        if (await TimelineTableExistsAsync(connection, cancellationToken))
        {
            var hasVia = await TimelineViaColumnsExistAsync(connection, cancellationToken);
            var sql = $"""
                SELECT "Id", "EventType", "Title", "Description", "ActorType", "ActorName", "ActorUserId", "CreatedAtUtc",
                       {(hasVia ? "\"Via\", \"ViaClient\", \"ViaKeyHint\"" : "NULL::text, NULL::text, NULL::text")}
                FROM repository."ItemTimelineEvents"
                WHERE "RepositoryId" = @RepositoryId AND "ItemId" = @ItemId AND "TenantId" = @TenantId AND "IsDeleted" = false
                ORDER BY "CreatedAtUtc" ASC;
                """;

            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@ItemId", itemId);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);

            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var title = reader.GetString(2);
                // Hide noisy metadata-change rows from the FE timeline.
                if (string.Equals(title, "Metadata updated", StringComparison.OrdinalIgnoreCase))
                    continue;

                stored.Add(new RepositoryItemTimelineEventDto(
                    reader.GetGuid(0),
                    reader.GetString(1),
                    title,
                    reader.IsDBNull(3) ? null : reader.GetString(3),
                    reader.IsDBNull(4) ? null : reader.GetString(4),
                    reader.IsDBNull(5) ? null : reader.GetString(5),
                    reader.GetDateTime(7),
                    IsDerived: false,
                    Via: TimelineVia.Describe(
                        reader.IsDBNull(8) ? null : reader.GetString(8),
                        reader.IsDBNull(9) ? null : reader.GetString(9),
                        reader.IsDBNull(10) ? null : reader.GetString(10))));
            }
        }

        // Back to the pool before the next call opens its own: tenant pools are small.
        await connection.CloseAsync();
        var fields = await LoadItemFieldsForTimelineAsync(repositoryId, tenantId, itemId, cancellationToken);
        string? createdByName = null;
        Guid? linkedInstanceId = null;
        Guid? linkedWorkflowId = null;
        string? linkedReference = null;
        string? currentStage = null;
        string? ticketStatus = null;
        string? assigneeEmail = null;
        IReadOnlyList<RepositoryItemTicketHistoryStepDto> ticketHistory =
            Array.Empty<RepositoryItemTicketHistoryStepDto>();

        if (fields != null)
        {
            if (fields.TryGetValue("CreatedBy", out var createdByRaw)
                && RepositoryUserNameResolver.TryParseUserId(createdByRaw, out var createdById))
            {
                var profile = await RepositoryUserNameResolver.ResolveProfileAsync(connection, createdById, cancellationToken);
                createdByName = RepositoryUserNameResolver.PreferEmail(profile?.Email, profile?.DisplayName, createdById);
            }

            if (fields.TryGetValue("WorkflowInstanceId", out var wfRaw)
                && RepositoryUserNameResolver.TryParseUserId(wfRaw, out var wfId))
            {
                linkedInstanceId = wfId;
            }
        }

        // Raise-ticket attach may have written process_addon / attachments without setting
        // items.workflow_instance_id — recover the link so timeline still shows the ticket.
        if (linkedInstanceId is null)
        {
            linkedInstanceId = await FindLinkedInstanceIdByItemAsync(connection, itemId, cancellationToken);
            if (linkedInstanceId is Guid recoveredId)
                await TryBackfillItemWorkflowInstanceIdAsync(
                    connection, repositoryId, tenantId, itemId, recoveredId, cancellationToken);
        }

        var events = new List<RepositoryItemTimelineEventDto>();
        if (fields != null)
            events.AddRange(RepositoryItemTimelineDeriver.Derive(fields, createdByName));

        events.AddRange(stored);

        if (linkedInstanceId is Guid instanceId)
        {
            var workflowEvents = await LoadWorkflowHistoryEventsAsync(connection, instanceId, cancellationToken);
            events.AddRange(workflowEvents.Events);
            linkedWorkflowId = workflowEvents.WorkflowId;
            linkedReference = workflowEvents.ReferenceNumber;
            currentStage = workflowEvents.CurrentStage;
            ticketStatus = workflowEvents.TicketStatus;
            assigneeEmail = workflowEvents.AssigneeEmail;
            ticketHistory = workflowEvents.TicketHistory;
        }

        events.AddRange(await LoadSignRequestTimelineEventsAsync(
            connection, repositoryId, tenantId, itemId, cancellationToken));

        events.AddRange(await LoadCommentTimelineEventsAsync(
            connection, repositoryId, tenantId, itemId, cancellationToken));

        events.AddRange(BuildMetadataTimelineEvents(
            await RepositoryItemMetadataHistoryStore.ListAsync(connection, tenantId, repositoryId, itemId, cancellationToken)));

        events = await ResolveActorNamesAsync(connection, events, cancellationToken);
        events = DeduplicateTimelineEvents(events)
            .Select(e => ShowRequestNumber(e, linkedReference))
            .OrderBy(e => e.CreatedAtUtc)
            .ThenBy(e => e.Title, StringComparer.OrdinalIgnoreCase)
            .ToList();

        var hasTicket = linkedInstanceId is Guid linked && linked != Guid.Empty;
        return new RepositoryItemTimelineResultDto(
            events,
            events.Count,
            linkedInstanceId,
            linkedWorkflowId,
            linkedReference,
            HasTicket: hasTicket,
            CurrentStage: currentStage,
            TicketStatus: ticketStatus ?? (hasTicket ? currentStage : null),
            AssigneeEmail: assigneeEmail,
            TicketHistory: hasTicket ? ticketHistory : null);
    }

    public async Task<RepositoryItemMetadataHistoryResultDto?> GetMetadataHistoryAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        CancellationToken cancellationToken = default)
    {
        if (!await ItemExistsAsync(repositoryId, tenantId, itemId, cancellationToken))
            return null;

        await using var connection = new NpgsqlConnection(RequireConnectionString());
        await connection.OpenAsync(cancellationToken);

        var rows = await RepositoryItemMetadataHistoryStore.ListAsync(
            connection, tenantId, repositoryId, itemId, cancellationToken);
        var userIds = rows.Where(r => r.ChangedBy.HasValue).Select(r => r.ChangedBy!.Value).Distinct().ToList();
        var names = userIds.Count == 0
            ? new Dictionary<Guid, string>()
            : await RepositoryUserNameResolver.ResolveDisplayNamesAsync(connection, userIds, cancellationToken);

        var entries = rows
            .GroupBy(r => r.ChangeId)
            .Select(g =>
            {
                var first = g.First();
                return new RepositoryItemMetadataHistoryEntryDto(
                    g.Key,
                    first.ChangedAtUtc,
                    first.ChangedBy,
                    first.ChangedBy is Guid by && names.TryGetValue(by, out var name) ? name : null,
                    g.Select(ToChangeDto).ToList());
            })
            .OrderByDescending(e => e.ChangedAtUtc)
            .ToList();

        return new RepositoryItemMetadataHistoryResultDto(itemId, entries.Count, entries);
    }

    /// <summary>One <c>metadata</c> timeline event per save, listing each field's old → new value.</summary>
    private static IEnumerable<RepositoryItemTimelineEventDto> BuildMetadataTimelineEvents(
        IReadOnlyList<RepositoryItemMetadataHistoryStore.HistoryRow> rows) =>
        rows
            .GroupBy(r => r.ChangeId)
            .Select(g =>
            {
                var first = g.First();
                var changes = g.Select(ToChangeDto).ToList();
                var description = string.Join("; ", changes.Select(c =>
                    $"{c.Field}: {FormatMetadataValue(c.OldValue)} → {FormatMetadataValue(c.NewValue)}"));
                return new RepositoryItemTimelineEventDto(
                    g.Key,
                    "metadata",
                    changes.Count == 1 ? $"Metadata edited — {changes[0].Field}" : $"Metadata edited ({changes.Count} fields)",
                    description,
                    first.ChangedBy.HasValue ? "User" : "System",
                    first.ChangedBy?.ToString("D"),
                    first.ChangedAtUtc,
                    IsDerived: false,
                    MetadataChanges: changes);
            });

    /// <summary>
    /// Timeline text for one value. Table fields are stored as JSON (a row array, or
    /// <c>{"data": [...]}</c>); show those as a row count instead of the raw JSON.
    /// </summary>
    internal static string FormatMetadataValue(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return "(empty)";

        var text = value.Trim();
        if (text[0] is not ('[' or '{'))
            return text;

        try
        {
            using var doc = JsonDocument.Parse(text);
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.Object
                && root.TryGetProperty("data", out var data)
                && data.ValueKind == JsonValueKind.Array)
                root = data;
            if (root.ValueKind != JsonValueKind.Array)
                return text;

            var rows = root.EnumerateArray().Count(HasAnyValue);
            return rows == 0 ? "(empty)" : rows == 1 ? "1 row" : $"{rows} rows";
        }
        catch (JsonException)
        {
            return text;
        }
    }

    private static bool HasAnyValue(JsonElement row) => row.ValueKind switch
    {
        JsonValueKind.Object => row.EnumerateObject().Any(p => HasAnyValue(p.Value)),
        JsonValueKind.Array => row.EnumerateArray().Any(HasAnyValue),
        JsonValueKind.String => !string.IsNullOrWhiteSpace(row.GetString()),
        JsonValueKind.Null or JsonValueKind.Undefined => false,
        _ => true,
    };

    private static RepositoryItemMetadataChangeDto ToChangeDto(RepositoryItemMetadataHistoryStore.HistoryRow row) =>
        new(row.FieldName, row.ColumnName, row.OldValue, row.NewValue);

    public async Task<RepositoryItemTicketResultDto?> GetTicketAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        CancellationToken cancellationToken = default)
    {
        var timeline = await GetTimelineAsync(repositoryId, tenantId, itemId, cancellationToken);
        if (timeline == null)
            return null;

        if (!timeline.HasTicket || timeline.LinkedWorkflowInstanceId is not Guid instanceId)
            return new RepositoryItemTicketResultDto(itemId, HasTicket: false);

        var main = new RepositoryItemTicketSummaryDto(
            instanceId,
            timeline.LinkedWorkflowId,
            timeline.LinkedWorkflowReferenceNumber,
            timeline.CurrentStage,
            timeline.TicketStatus,
            timeline.AssigneeEmail,
            timeline.TicketHistory ?? Array.Empty<RepositoryItemTicketHistoryStepDto>());

        // The same file can be sent to more than one workflow; list them all, main one first.
        var tickets = new List<RepositoryItemTicketSummaryDto> { main };
        await using var connection = new NpgsqlConnection(RequireConnectionString());
        await connection.OpenAsync(cancellationToken);
        foreach (var otherId in await FindAllLinkedInstanceIdsByItemAsync(connection, itemId, cancellationToken))
        {
            if (otherId == instanceId)
                continue;
            var other = await LoadWorkflowHistoryEventsAsync(connection, otherId, cancellationToken);
            if (other.WorkflowId is null)
                continue; // instance no longer exists
            tickets.Add(new RepositoryItemTicketSummaryDto(
                otherId,
                other.WorkflowId,
                other.ReferenceNumber,
                other.CurrentStage,
                other.TicketStatus ?? other.CurrentStage,
                other.AssigneeEmail,
                other.TicketHistory));
        }

        // Workflow name and who started it, for the ticket cards.
        for (var i = 0; i < tickets.Count; i++)
            tickets[i] = await WithInstanceInfoAsync(connection, tickets[i], cancellationToken);

        return new RepositoryItemTicketResultDto(itemId, HasTicket: true, tickets[0], tickets);
    }

    private static async Task<RepositoryItemTicketSummaryDto> WithInstanceInfoAsync(
        NpgsqlConnection connection,
        RepositoryItemTicketSummaryDto ticket,
        CancellationToken cancellationToken)
    {
        string? workflowName = null;
        Guid? startedBy = null;
        DateTime? createdAt = null;

        if (ticket.WorkflowId is Guid workflowId)
        {
            var instancesTable = $"workflow_instances_{workflowId.ToString("N")[..8]}";
            if (await WorkflowTableExistsAsync(connection, instancesTable, cancellationToken))
            {
                var sql = $"""
                    SELECT workflow_name, started_by, created_at_utc
                    FROM workflow.{instancesTable}
                    WHERE id = @InstanceId
                    LIMIT 1;
                    """;
                try
                {
                    await using var cmd = new NpgsqlCommand(sql, connection);
                    cmd.Parameters.AddWithValue("@InstanceId", ticket.WorkflowInstanceId);
                    await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
                    if (await reader.ReadAsync(cancellationToken))
                    {
                        workflowName = reader.IsDBNull(0) ? null : reader.GetString(0);
                        startedBy = reader.IsDBNull(1) ? null : reader.GetGuid(1);
                        createdAt = reader.IsDBNull(2) ? null : reader.GetDateTime(2);
                    }
                }
                catch (PostgresException)
                {
                    // Table shape may differ across tenants; fall back to the history below.
                }
            }
        }

        string? createdBy = null;
        if (startedBy is Guid userId && userId != Guid.Empty)
        {
            var profile = await RepositoryUserNameResolver.ResolveProfileAsync(connection, userId, cancellationToken);
            createdBy = RepositoryUserNameResolver.PreferEmail(profile?.Email, profile?.DisplayName, userId);
        }

        var first = ticket.History.Count > 0 ? ticket.History[0] : null;
        return ticket with
        {
            WorkflowName = string.IsNullOrWhiteSpace(workflowName) ? null : workflowName.Trim(),
            CreatedBy = createdBy ?? first?.ActorName,
            CreatedAtUtc = createdAt ?? first?.OccurredAtUtc,
        };
    }

    public async Task<RepositoryItemTimelineEventDto?> AddTimelineEventAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        AddRepositoryItemTimelineEventRequest request,
        Guid? userId,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(request.Title))
            throw new ArgumentException("Title is required.");

        if (!await ItemExistsAsync(repositoryId, tenantId, itemId, cancellationToken))
            return null;

        var eventType = string.IsNullOrWhiteSpace(request.EventType) ? "user" : request.EventType.Trim();
        var actorName = request.ActorName;
        if (string.IsNullOrWhiteSpace(actorName) && userId.HasValue)
        {
            await using var connection = new NpgsqlConnection(RequireConnectionString());
            await connection.OpenAsync(cancellationToken);
            var profile = await RepositoryUserNameResolver.ResolveProfileAsync(connection, userId.Value, cancellationToken);
            actorName = RepositoryUserNameResolver.PreferEmail(profile?.Email, profile?.DisplayName, userId);
        }

        var connectionString = RequireConnectionString();
        await using var writeConnection = new NpgsqlConnection(connectionString);
        await writeConnection.OpenAsync(cancellationToken);
        if (!await TimelineTableExistsAsync(writeConnection, cancellationToken))
            throw new InvalidOperationException("Timeline is not enabled for this tenant database. Apply repository schema or run CreateRepositorySchema.sql.");

        // Back to the pool before the next call opens its own: tenant pools are small.
        await writeConnection.CloseAsync();
        var id = Guid.NewGuid();
        await RecordTimelineEventInternalAsync(
            id,
            repositoryId,
            tenantId,
            itemId,
            eventType,
            request.Title.Trim(),
            string.IsNullOrWhiteSpace(request.Description) ? null : request.Description.Trim(),
            eventType.Equals("system", StringComparison.OrdinalIgnoreCase) ? "System" : "User",
            actorName,
            userId,
            userId,
            cancellationToken);

        return new RepositoryItemTimelineEventDto(
            id,
            eventType,
            request.Title.Trim(),
            string.IsNullOrWhiteSpace(request.Description) ? null : request.Description.Trim(),
            eventType.Equals("system", StringComparison.OrdinalIgnoreCase) ? "System" : "User",
            actorName,
            DateTime.UtcNow);
    }

    public Task RecordTimelineEventAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        string eventType,
        string title,
        string? description,
        string actorType,
        string? actorName,
        Guid? actorUserId,
        Guid? createdBy,
        CancellationToken cancellationToken = default) =>
        RecordTimelineEventInternalAsync(
            Guid.NewGuid(),
            repositoryId,
            tenantId,
            itemId,
            eventType,
            title,
            description,
            actorType,
            actorName,
            actorUserId,
            createdBy,
            cancellationToken);

    public async Task LinkItemToWorkflowInstanceAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        Guid workflowInstanceId,
        Guid? userId,
        CancellationToken cancellationToken = default)
    {
        if (workflowInstanceId == Guid.Empty || itemId == Guid.Empty)
            return;

        try
        {
            var repo = await _provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken);
            if (repo != null && RepositorySqlHelper.IsValidItemsTableName(repo.ItemsTableName))
            {
                await using var connection = new NpgsqlConnection(RequireConnectionString());
                await connection.OpenAsync(cancellationToken);

                var columns = await RepositoryItemTableColumns.LoadAsync(
                    connection, repo.ItemsTableName, cancellationToken);
                if (RepositoryItemTableColumns.Has(columns, "WorkflowInstanceId"))
                {
                    var table = RepositorySqlHelper.QualifiedItemsTable(repo.ItemsTableName);
                    var setParts = new List<string> { "workflow_instance_id = @InstanceId" };
                    if (RepositoryItemTableColumns.Has(columns, "ModifiedAtUtc"))
                        setParts.Add("modified_at_utc = now()");
                    if (RepositoryItemTableColumns.Has(columns, "ModifiedBy") && userId is Guid modBy)
                        setParts.Add("modified_by = @ModifiedBy");

                    var sql = $"""
                        UPDATE {table}
                        SET {string.Join(", ", setParts)}
                        WHERE id = @ItemId
                          AND repository_id = @RepositoryId
                          AND tenant_id = @TenantId
                          AND is_deleted = false;
                        """;

                    await using var cmd = new NpgsqlCommand(sql, connection);
                    cmd.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
                    cmd.Parameters.AddWithValue("@ItemId", itemId);
                    cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
                    cmd.Parameters.AddWithValue("@TenantId", tenantId);
                    if (RepositoryItemTableColumns.Has(columns, "ModifiedBy") && userId is Guid modifiedBy)
                        cmd.Parameters.AddWithValue("@ModifiedBy", modifiedBy);
                    await cmd.ExecuteNonQueryAsync(cancellationToken);
                }
            }
        }
        catch
        {
            // Best-effort link for timeline UX.
        }

        try
        {
            await RecordTimelineEventAsync(
                repositoryId,
                tenantId,
                itemId,
                "workflow",
                "Request initiated for this file",
                workflowInstanceId.ToString("D"),
                "User",
                null,
                userId,
                userId,
                cancellationToken);
        }
        catch
        {
            // Timeline table may be missing on older tenants.
        }
    }

    public async Task<RepositoryItemCommentsResultDto?> GetCommentsAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        int page,
        int pageSize,
        CancellationToken cancellationToken = default)
    {
        if (!await ItemExistsAsync(repositoryId, tenantId, itemId, cancellationToken))
            return null;

        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 100);
        var offset = (page - 1) * pageSize;

        var connectionString = RequireConnectionString();
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        if (!await CommentsTableExistsAsync(connection, cancellationToken))
            return new RepositoryItemCommentsResultDto(Array.Empty<RepositoryItemCommentDto>(), 0, page, pageSize);

        const string countSql = """
            SELECT COUNT(1)
            FROM repository."ItemComments"
            WHERE "RepositoryId" = @RepositoryId AND "ItemId" = @ItemId AND "TenantId" = @TenantId AND "IsDeleted" = false;
            """;

        int total;
        await using (var countCmd = new NpgsqlCommand(countSql, connection))
        {
            countCmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            countCmd.Parameters.AddWithValue("@ItemId", itemId);
            countCmd.Parameters.AddWithValue("@TenantId", tenantId);
            total = Convert.ToInt32(await countCmd.ExecuteScalarAsync(cancellationToken) ?? 0);
        }

        const string sql = """
            SELECT "Id", "Body", "CreatedBy", "CreatedAtUtc", "ModifiedAtUtc"
            FROM repository."ItemComments"
            WHERE "RepositoryId" = @RepositoryId AND "ItemId" = @ItemId AND "TenantId" = @TenantId AND "IsDeleted" = false
            ORDER BY "CreatedAtUtc" DESC
            OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY;
            """;

        var raw = new List<(Guid Id, string Body, Guid AuthorUserId, DateTime CreatedAtUtc, DateTime? ModifiedAtUtc)>();
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@ItemId", itemId);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@Offset", offset);
            cmd.Parameters.AddWithValue("@PageSize", pageSize);

            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                raw.Add((
                    reader.GetGuid(0),
                    reader.GetString(1),
                    reader.GetGuid(2),
                    reader.GetDateTime(3),
                    reader.IsDBNull(4) ? null : reader.GetDateTime(4)));
            }
        }

        // Reader must be closed before another command uses this connection.
        var profiles = await RepositoryUserNameResolver.ResolveProfilesAsync(
            connection, raw.Select(r => r.AuthorUserId), cancellationToken);

        var comments = raw.Select(r =>
        {
            profiles.TryGetValue(r.AuthorUserId, out var profile);
            var authorEmail = profile.Email;
            var authorName = RepositoryUserNameResolver.PreferEmail(authorEmail, profile.DisplayName, r.AuthorUserId);
            return new RepositoryItemCommentDto(
                r.Id,
                r.Body,
                r.AuthorUserId,
                r.CreatedAtUtc,
                r.ModifiedAtUtc,
                authorName,
                authorEmail);
        }).ToList();

        return new RepositoryItemCommentsResultDto(comments, total, page, pageSize);
    }

    public async Task<AddRepositoryItemCommentResult?> AddCommentAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        AddRepositoryItemCommentRequest request,
        Guid userId,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(request.Body))
            throw new ArgumentException("Comment body is required.");

        if (!await ItemExistsAsync(repositoryId, tenantId, itemId, cancellationToken))
            return null;

        var commentId = Guid.NewGuid();
        var connectionString = RequireConnectionString();
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        if (!await CommentsTableExistsAsync(connection, cancellationToken))
            throw new InvalidOperationException("Comments are not enabled for this tenant database. Apply repository schema or run CreateRepositorySchema.sql.");

        const string sql = """
            INSERT INTO repository."ItemComments" ("Id", "TenantId", "RepositoryId", "ItemId", "Body", "CreatedBy")
            VALUES (@Id, @TenantId, @RepositoryId, @ItemId, @Body, @CreatedBy);
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", commentId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@Body", request.Body.Trim());
        cmd.Parameters.AddWithValue("@CreatedBy", userId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);

        var profile = await RepositoryUserNameResolver.ResolveProfileAsync(connection, userId, cancellationToken);
        return new AddRepositoryItemCommentResult(
            commentId,
            RepositoryUserNameResolver.PreferEmail(profile?.Email, profile?.DisplayName, userId),
            profile?.Email);
    }

    private async Task RecordTimelineEventInternalAsync(
        Guid id,
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        string eventType,
        string title,
        string? description,
        string actorType,
        string? actorName,
        Guid? actorUserId,
        Guid? createdBy,
        CancellationToken cancellationToken)
    {
        var connectionString = RequireConnectionString();
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        if (!await TimelineTableExistsAsync(connection, cancellationToken))
            return;

        if (string.IsNullOrWhiteSpace(actorName) && actorUserId is Guid uid)
        {
            var profile = await RepositoryUserNameResolver.ResolveProfileAsync(connection, uid, cancellationToken);
            actorName = RepositoryUserNameResolver.PreferEmail(profile?.Email, profile?.DisplayName, uid);
        }

        // "via MCP (client, key hint)" next to the person (design N-06). Only written when the request has a channel and the
        // tenant's table has the columns (older tenants get them from CreateRepositorySchema.sql on their next repository call).
        var via = _via?.Current;
        var writeVia = via is not null && await TimelineViaColumnsExistAsync(connection, cancellationToken);
        var sql = writeVia
            ? """
                INSERT INTO repository."ItemTimelineEvents"
                    ("Id", "TenantId", "RepositoryId", "ItemId", "EventType", "Title", "Description", "ActorType", "ActorName", "ActorUserId", "CreatedBy", "Via", "ViaClient", "ViaKeyHint")
                VALUES
                    (@Id, @TenantId, @RepositoryId, @ItemId, @EventType, @Title, @Description, @ActorType, @ActorName, @ActorUserId, @CreatedBy, @Via, @ViaClient, @ViaKeyHint);
                """
            : """
                INSERT INTO repository."ItemTimelineEvents"
                    ("Id", "TenantId", "RepositoryId", "ItemId", "EventType", "Title", "Description", "ActorType", "ActorName", "ActorUserId", "CreatedBy")
                VALUES
                    (@Id, @TenantId, @RepositoryId, @ItemId, @EventType, @Title, @Description, @ActorType, @ActorName, @ActorUserId, @CreatedBy);
                """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@EventType", eventType);
        cmd.Parameters.AddWithValue("@Title", title);
        cmd.Parameters.AddWithValue("@Description", (object?)description ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@ActorType", actorType);
        cmd.Parameters.AddWithValue("@ActorName", (object?)actorName ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@ActorUserId", (object?)actorUserId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@CreatedBy", (object?)createdBy ?? DBNull.Value);
        if (writeVia)
        {
            cmd.Parameters.AddWithValue("@Via", TimelineVia.Clip(via!.Via, TimelineVia.ViaMax)!);
            cmd.Parameters.AddWithValue("@ViaClient", (object?)TimelineVia.Clip(via.Client, TimelineVia.ClientMax) ?? DBNull.Value);
            cmd.Parameters.AddWithValue("@ViaKeyHint", (object?)TimelineVia.Clip(via.KeyHint, TimelineVia.KeyHintMax) ?? DBNull.Value);
        }
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private async Task<IReadOnlyDictionary<string, object?>?> LoadItemFieldsForTimelineAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        CancellationToken cancellationToken)
    {
        var repo = await _provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken);
        if (repo == null)
            return null;

        var table = RepositorySqlHelper.QualifiedItemsTable(repo.ItemsTableName);
        var connectionString = RequireConnectionString();
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var columns = await RepositoryItemTableColumns.LoadAsync(connection, repo.ItemsTableName, cancellationToken);
        var (selectCols, selectList) = BuildTimelineFieldsSelect(columns);

        var sql = $"""
            SELECT {selectList}
            FROM {table}
            WHERE id = @ItemId AND repository_id = @RepositoryId AND tenant_id = @TenantId AND is_deleted = false;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        var map = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < selectCols.Count; i++)
            map[selectCols[i]] = reader.IsDBNull(i) ? null : reader.GetValue(i);

        return map;
    }

    /// <summary>
    /// The columns the ticket timeline reads from an items table: CreatedAtUtc plus the optional ones the
    /// table actually has. Returns the logical names (the keys RepositoryItemTimelineDeriver.Derive reads)
    /// and the SELECT list, which aliases each column back to that logical name.
    /// </summary>
    internal static (IReadOnlyList<string> LogicalNames, string SelectList) BuildTimelineFieldsSelect(HashSet<string> columns)
    {
        var selectCols = new List<string> { "CreatedAtUtc" };
        var selectExprs = new List<string> { $"{RepositorySqlHelper.ColumnRef("CreatedAtUtc")} AS \"CreatedAtUtc\"" };
        foreach (var col in new[] { "Source", "OcrScore", "AiStatus", "MatchedStatus", "WorkflowInstanceId", "CreatedBy" })
        {
            // The column list matches case-insensitively, but a quoted name in SQL is exact-case: select the
            // table's real spelling (e.g. a custom "source" field), not the logical name (issue #168).
            if (!RepositoryItemTableColumns.TryGetCanonicalName(columns, col, out var actual))
                continue;
            selectCols.Add(col);
            selectExprs.Add($"\"{actual.Replace("\"", "\"\"")}\" AS \"{col}\"");
        }

        // Alias back to the logical PascalCase name -- map[selectCols[i]] reads by that
        // same literal string, and RepositoryItemTimelineDeriver.Derive expects those keys.
        return (selectCols, string.Join(", ", selectExprs));
    }

    private static async Task<(
        IReadOnlyList<RepositoryItemTimelineEventDto> Events,
        Guid? WorkflowId,
        string? ReferenceNumber,
        string? CurrentStage,
        string? TicketStatus,
        string? AssigneeEmail,
        IReadOnlyList<RepositoryItemTicketHistoryStepDto> TicketHistory)> LoadWorkflowHistoryEventsAsync(
        NpgsqlConnection connection,
        Guid workflowInstanceId,
        CancellationToken cancellationToken)
    {
        var emptyHistory = Array.Empty<RepositoryItemTicketHistoryStepDto>();
        if (!await WorkflowTableExistsAsync(connection, "WorkflowInstanceLookup", cancellationToken))
            return (Array.Empty<RepositoryItemTimelineEventDto>(), null, null, null, null, null, emptyHistory);

        Guid? workflowId = null;
        string? referenceNumber = null;
        const string lookupSql = """
            SELECT "WorkflowId", "WorkflowName"
            FROM workflow."WorkflowInstanceLookup"
            WHERE "InstanceId" = @InstanceId
            LIMIT 1;
            """;
        string? workflowName = null;
        await using (var lookupCmd = new NpgsqlCommand(lookupSql, connection))
        {
            lookupCmd.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
            await using var lookupReader = await lookupCmd.ExecuteReaderAsync(cancellationToken);
            if (!await lookupReader.ReadAsync(cancellationToken))
                return (Array.Empty<RepositoryItemTimelineEventDto>(), null, null, null, null, null, emptyHistory);
            workflowId = lookupReader.GetGuid(0);
            workflowName = lookupReader.IsDBNull(1) ? null : lookupReader.GetString(1);
        }

        var suffix = workflowId.Value.ToString("N")[..8];
        // workflow_instances_{suffix}/transaction_{suffix}: dynamic tables from
        // WorkflowTableCreator.cs (ported earlier in Phase 4), snake_case unquoted columns.
        var instancesTable = $"workflow_instances_{suffix}";
        if (await WorkflowTableExistsAsync(connection, instancesTable, cancellationToken))
        {
            var refSql = $"""
                SELECT reference_number
                FROM workflow.{instancesTable}
                WHERE id = @InstanceId
                LIMIT 1;
                """;
            await using var refCmd = new NpgsqlCommand(refSql, connection);
            refCmd.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
            var refObj = await refCmd.ExecuteScalarAsync(cancellationToken);
            if (refObj is string s && !string.IsNullOrWhiteSpace(s))
                referenceNumber = s.Trim();
        }

        referenceNumber ??= workflowName;
        var txTable = $"transaction_{suffix}";
        if (!await WorkflowTableExistsAsync(connection, txTable, cancellationToken))
            return (Array.Empty<RepositoryItemTimelineEventDto>(), workflowId, referenceNumber, null, null, null, emptyHistory);

        var sql = $"""
            SELECT id, stage_name, stage_type, review, action_status, activity_user_id, created_by, modified_by, created_at, modified_at
            FROM workflow.{txTable}
            WHERE workflow_instance_id = @InstanceId AND is_deleted = false
            ORDER BY id ASC;
            """;

        var rows = new List<(int Id, string? StageName, string? StageType, string? Review, int ActionStatus, Guid? ActivityUserId, Guid? CreatedBy, Guid? ModifiedBy, DateTime CreatedAt, DateTime? ModifiedAt)>();
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                rows.Add((
                    reader.GetInt32(0),
                    reader.IsDBNull(1) ? null : reader.GetString(1),
                    reader.IsDBNull(2) ? null : reader.GetString(2),
                    reader.IsDBNull(3) ? null : reader.GetString(3),
                    reader.GetInt32(4),
                    reader.IsDBNull(5) ? null : reader.GetGuid(5),
                    reader.IsDBNull(6) ? null : reader.GetGuid(6),
                    reader.IsDBNull(7) ? null : reader.GetGuid(7),
                    reader.GetDateTime(8),
                    reader.IsDBNull(9) ? null : reader.GetDateTime(9)));
            }
        }

        var userIds = rows
            .SelectMany(r => new[] { r.ActivityUserId, r.CreatedBy, r.ModifiedBy })
            .Where(id => id is Guid g && g != Guid.Empty)
            .Select(id => id!.Value);
        var names = await RepositoryUserNameResolver.ResolveDisplayNamesAsync(connection, userIds, cancellationToken);

        var events = new List<RepositoryItemTimelineEventDto>();
        var history = new List<RepositoryItemTicketHistoryStepDto>();
        string? currentStage = null;
        string? ticketStatus = null;
        string? assigneeEmail = null;
        var sequence = 0;

        foreach (var row in rows)
        {
            sequence++;
            var stage = string.IsNullOrWhiteSpace(row.StageName) ? row.StageType : row.StageName;
            stage = string.IsNullOrWhiteSpace(stage) ? "Stage" : stage.Trim();
            var performerId = row.ModifiedBy ?? row.ActivityUserId ?? row.CreatedBy;
            names.TryGetValue(performerId ?? Guid.Empty, out var performerName);
            if (string.IsNullOrWhiteSpace(performerName))
                performerName = "System";

            string? assigneeName = null;
            if (row.ActivityUserId is Guid assignee && names.TryGetValue(assignee, out var resolvedAssignee))
                assigneeName = resolvedAssignee;

            var (title, description, milestone, when) = MapWorkflowHistoryTitle(
                sequence,
                stage,
                row.StageType,
                row.Review,
                row.ActionStatus,
                assigneeName,
                row.CreatedAt,
                row.ModifiedAt);

            if (row.ActionStatus == 0
                && !string.Equals(row.StageType, "END", StringComparison.OrdinalIgnoreCase))
            {
                currentStage = stage;
                ticketStatus = title.StartsWith("Pending", StringComparison.OrdinalIgnoreCase)
                    ? title
                    : $"Pending — {stage}";
                assigneeEmail = assigneeName;
            }

            events.Add(new RepositoryItemTimelineEventDto(
                Guid.Empty,
                "workflow",
                title,
                description,
                "User",
                performerName,
                when,
                IsDerived: true));

            history.Add(new RepositoryItemTicketHistoryStepDto(
                sequence,
                title,
                description,
                stage,
                performerName,
                when,
                milestone,
                row.ActionStatus));
        }

        if (string.IsNullOrWhiteSpace(ticketStatus) && history.Count > 0)
        {
            var last = history[^1];
            ticketStatus = last.Title;
            currentStage ??= last.StageName;
        }

        return (events, workflowId, referenceNumber, currentStage, ticketStatus, assigneeEmail, history);
    }

    private static (string Title, string? Description, string Milestone, DateTime When) MapWorkflowHistoryTitle(
        int sequence,
        string stage,
        string? stageType,
        string? review,
        int actionStatus,
        string? assigneeName,
        DateTime createdAt,
        DateTime? modifiedAt)
    {
        var when = modifiedAt ?? createdAt;

        if (string.Equals(stageType, "END", StringComparison.OrdinalIgnoreCase))
        {
            return ("Workflow completed",
                string.IsNullOrWhiteSpace(review) ? null : review.Trim(),
                "completed",
                when);
        }

        if (!string.IsNullOrWhiteSpace(review))
        {
            var reviewText = review.Trim();
            if (string.Equals(reviewText, "Forward", StringComparison.OrdinalIgnoreCase))
            {
                var toUser = string.IsNullOrWhiteSpace(assigneeName) ? "user" : assigneeName;
                return ("Forwarded", $"Forwarded to {toUser}", "forwarded", when);
            }

            if (reviewText.Contains("approv", StringComparison.OrdinalIgnoreCase)
                || string.Equals(reviewText, "APPROVED", StringComparison.OrdinalIgnoreCase))
            {
                return ("Approved", reviewText, "approved", when);
            }

            if (reviewText.Contains("verif", StringComparison.OrdinalIgnoreCase))
                return ("Verified", reviewText, "verified", when);

            if (reviewText.Contains("reject", StringComparison.OrdinalIgnoreCase)
                || reviewText.Contains("escalat", StringComparison.OrdinalIgnoreCase))
            {
                return ($"{stage}: {reviewText}", reviewText, "submitted", when);
            }

            return ($"Submitted — {stage}", reviewText, "submitted", when);
        }

        if (actionStatus == 0)
        {
            if (sequence == 1)
            {
                return (
                    "Request initiated for this file",
                    string.IsNullOrWhiteSpace(assigneeName) ? $"Opened at {stage}" : $"Assigned to {assigneeName}",
                    "start",
                    createdAt);
            }

            var pendingDesc = string.IsNullOrWhiteSpace(assigneeName) ? null : $"Assigned to {assigneeName}";
            return ($"Pending — {stage}", pendingDesc, "pending", createdAt);
        }

        if (sequence == 1)
        {
            return (
                "Request initiated for this file",
                $"Moved to {stage}",
                "start",
                createdAt);
        }

        return ($"Moved to {stage}", null, "moved", when);
    }

    /// <summary>
    /// Prefer stored "Request initiated" over derived duplicate from WorkflowInstanceId column.
    /// </summary>
    /// <summary>"Request initiated" rows carry the instance id; users know the request by its number.</summary>
    internal static RepositoryItemTimelineEventDto ShowRequestNumber(
        RepositoryItemTimelineEventDto timelineEvent,
        string? referenceNumber) =>
        Guid.TryParse(timelineEvent.Description, out _)
        && timelineEvent.Title.StartsWith("Request initiated", StringComparison.OrdinalIgnoreCase)
            ? timelineEvent with { Description = referenceNumber }
            : timelineEvent;

    private static List<RepositoryItemTimelineEventDto> DeduplicateTimelineEvents(
        List<RepositoryItemTimelineEventDto> events)
    {
        var hasStoredInitiate = events.Any(e =>
            !e.IsDerived
            && e.Title.Contains("Request initiated", StringComparison.OrdinalIgnoreCase));

        if (!hasStoredInitiate)
            return events;

        return events
            .Where(e => !(e.IsDerived
                && e.Title.Contains("Request initiated", StringComparison.OrdinalIgnoreCase)))
            .ToList();
    }

    private static async Task<Guid?> FindLinkedInstanceIdByItemAsync(
        NpgsqlConnection connection,
        Guid itemId,
        CancellationToken cancellationToken)
    {
        // Prefer process_addon_* (raise-ticket link), then workflow_attachments_*.
        const string tablesSql = """
            SELECT table_name
            FROM information_schema.tables
            WHERE table_schema = 'workflow'
              AND (table_name LIKE 'process_addon_%' OR table_name LIKE 'workflow_attachments_%')
            ORDER BY CASE WHEN table_name LIKE 'process_addon_%' THEN 0 ELSE 1 END, table_name;
            """;

        var tables = new List<string>();
        await using (var cmd = new NpgsqlCommand(tablesSql, connection))
        await using (var reader = await cmd.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
                tables.Add(reader.GetString(0));
        }

        foreach (var table in tables)
        {
            var isProcessAddon = table.StartsWith("process_addon_", StringComparison.OrdinalIgnoreCase);
            var sql = isProcessAddon
                ? $"""
                    SELECT process_id
                    FROM workflow.{table}
                    WHERE item_id = @ItemId AND is_deleted = false
                    ORDER BY created_at DESC
                    LIMIT 1;
                    """
                : $"""
                    SELECT workflow_instance_id
                    FROM workflow.{table}
                    WHERE item_id = @ItemId AND is_deleted = false
                    ORDER BY created_at_utc DESC
                    LIMIT 1;
                    """;

            try
            {
                await using var findCmd = new NpgsqlCommand(sql, connection);
                findCmd.Parameters.AddWithValue("@ItemId", itemId);
                var result = await findCmd.ExecuteScalarAsync(cancellationToken);
                if (result is Guid id && id != Guid.Empty)
                    return id;
            }
            catch (PostgresException)
            {
                // Table shape may differ across tenants; skip and try next.
            }
        }

        return null;
    }

    /// <summary>
    /// Every workflow instance this item is attached to (raise-ticket links and workflow
    /// attachments in all workflows), newest first, without duplicates.
    /// </summary>
    private static async Task<IReadOnlyList<Guid>> FindAllLinkedInstanceIdsByItemAsync(
        NpgsqlConnection connection,
        Guid itemId,
        CancellationToken cancellationToken)
    {
        const string tablesSql = """
            SELECT table_name
            FROM information_schema.tables
            WHERE table_schema = 'workflow'
              AND (table_name LIKE 'process_addon_%' OR table_name LIKE 'workflow_attachments_%');
            """;

        var tables = new List<string>();
        await using (var cmd = new NpgsqlCommand(tablesSql, connection))
        await using (var reader = await cmd.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
                tables.Add(reader.GetString(0));
        }

        var found = new Dictionary<Guid, DateTime>();
        foreach (var table in tables)
        {
            var sql = table.StartsWith("process_addon_", StringComparison.OrdinalIgnoreCase)
                ? $"""
                    SELECT process_id, MAX(created_at)
                    FROM workflow.{table}
                    WHERE item_id = @ItemId AND is_deleted = false
                    GROUP BY process_id;
                    """
                : $"""
                    SELECT workflow_instance_id, MAX(created_at_utc)
                    FROM workflow.{table}
                    WHERE item_id = @ItemId AND is_deleted = false
                    GROUP BY workflow_instance_id;
                    """;

            try
            {
                await using var findCmd = new NpgsqlCommand(sql, connection);
                findCmd.Parameters.AddWithValue("@ItemId", itemId);
                await using var reader = await findCmd.ExecuteReaderAsync(cancellationToken);
                while (await reader.ReadAsync(cancellationToken))
                {
                    if (reader.IsDBNull(0) || reader.GetValue(0) is not Guid id || id == Guid.Empty)
                        continue;
                    var at = reader.IsDBNull(1) ? DateTime.MinValue : reader.GetDateTime(1);
                    if (!found.TryGetValue(id, out var seen) || at > seen)
                        found[id] = at;
                }
            }
            catch (PostgresException)
            {
                // Table shape may differ across tenants; skip it.
            }
        }

        return found.OrderByDescending(pair => pair.Value).Select(pair => pair.Key).ToList();
    }

    private async Task TryBackfillItemWorkflowInstanceIdAsync(
        NpgsqlConnection connection,
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        Guid workflowInstanceId,
        CancellationToken cancellationToken)
    {
        try
        {
            var repo = await _provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken);
            if (repo == null || !RepositorySqlHelper.IsValidItemsTableName(repo.ItemsTableName))
                return;

            var columns = await RepositoryItemTableColumns.LoadAsync(connection, repo.ItemsTableName, cancellationToken);
            if (!RepositoryItemTableColumns.Has(columns, "WorkflowInstanceId"))
                return;

            var table = RepositorySqlHelper.QualifiedItemsTable(repo.ItemsTableName);
            var sql = $"""
                UPDATE {table}
                SET workflow_instance_id = @InstanceId, modified_at_utc = now()
                WHERE id = @ItemId
                  AND repository_id = @RepositoryId
                  AND tenant_id = @TenantId
                  AND is_deleted = false
                  AND (workflow_instance_id IS NULL OR workflow_instance_id = '00000000-0000-0000-0000-000000000000'::uuid);
                """;

            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
            cmd.Parameters.AddWithValue("@ItemId", itemId);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        catch
        {
            // Best-effort backfill; timeline still works from recovered instance id.
        }
    }

    private static async Task<IReadOnlyList<RepositoryItemTimelineEventDto>> LoadSignRequestTimelineEventsAsync(
        NpgsqlConnection connection,
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        CancellationToken cancellationToken)
    {
        if (!await TableExistsAsync(connection, "repository", "SignRequests", cancellationToken)
            || !await TableExistsAsync(connection, "repository", "SignRequestSigners", cancellationToken))
            return Array.Empty<RepositoryItemTimelineEventDto>();

        var requests = new List<(
            Guid Id,
            string Mode,
            string Status,
            string? Message,
            string InitiatedByEmail,
            string InitiatedByName,
            DateTime CreatedAtUtc,
            DateTime? ModifiedAtUtc,
            DateTime? CompletedAtUtc)>();

        await using (var cmd = new NpgsqlCommand("""
            SELECT "Id", "SigningMode", "Status", "Message", "InitiatedByEmail", "InitiatedByName",
                   "CreatedAtUtc", "ModifiedAtUtc", "CompletedAtUtc"
            FROM repository."SignRequests"
            WHERE "TenantId" = @TenantId
              AND "RepositoryId" = @RepositoryId
              AND "ItemId" = @ItemId
              AND "IsDeleted" = false
            ORDER BY "CreatedAtUtc" ASC;
            """, connection))
        {
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@ItemId", itemId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                requests.Add((
                    reader.GetGuid(0),
                    reader.GetString(1),
                    reader.GetString(2),
                    reader.IsDBNull(3) ? null : reader.GetString(3),
                    reader.GetString(4),
                    reader.GetString(5),
                    reader.GetDateTime(6),
                    reader.IsDBNull(7) ? null : reader.GetDateTime(7),
                    reader.IsDBNull(8) ? null : reader.GetDateTime(8)));
            }
        }

        if (requests.Count == 0)
            return Array.Empty<RepositoryItemTimelineEventDto>();

        var events = new List<RepositoryItemTimelineEventDto>();
        foreach (var req in requests)
        {
            var signers = new List<(
                string Email,
                string? Name,
                string Status,
                DateTime? InvitedAtUtc,
                DateTime? SignedAtUtc,
                DateTime? ModifiedAtUtc,
                string? DeclineReason)>();

            await using (var sCmd = new NpgsqlCommand("""
                SELECT "Email", "Name", "Status", "InvitedAtUtc", "SignedAtUtc", "ModifiedAtUtc", "DeclineReason"
                FROM repository."SignRequestSigners"
                WHERE "SignRequestId" = @RequestId AND "IsDeleted" = false
                ORDER BY "SortOrder", "CreatedAtUtc";
                """, connection))
            {
                sCmd.Parameters.AddWithValue("@RequestId", req.Id);
                await using var reader = await sCmd.ExecuteReaderAsync(cancellationToken);
                while (await reader.ReadAsync(cancellationToken))
                {
                    signers.Add((
                        reader.GetString(0),
                        reader.IsDBNull(1) ? null : reader.GetString(1),
                        reader.GetString(2),
                        reader.IsDBNull(3) ? null : reader.GetDateTime(3),
                        reader.IsDBNull(4) ? null : reader.GetDateTime(4),
                        reader.IsDBNull(5) ? null : reader.GetDateTime(5),
                        reader.IsDBNull(6) ? null : reader.GetString(6)));
                }
            }

            var signerSummary = signers.Count == 0
                ? "No signers"
                : string.Join(", ", signers.Select(s =>
                    $"{s.Email} ({s.Status})"));

            var sendDescription =
                $"Status: {req.Status}. Mode: {req.Mode}. Signers: {signerSummary}";

            events.Add(new RepositoryItemTimelineEventDto(
                Guid.Empty,
                "sign",
                "Sign request sent",
                sendDescription,
                "User",
                string.IsNullOrWhiteSpace(req.InitiatedByEmail) ? req.InitiatedByName : req.InitiatedByEmail,
                req.CreatedAtUtc,
                IsDerived: true));

            foreach (var signer in signers)
            {
                if (signer.SignedAtUtc is DateTime signedAt)
                {
                    events.Add(new RepositoryItemTimelineEventDto(
                        Guid.Empty,
                        "sign",
                        "Document signed",
                        $"Status: Signed. Sign request: {req.Status}",
                        "User",
                        signer.Email,
                        signedAt,
                        IsDerived: true));
                }
                else if (string.Equals(signer.Status, SignRequestSignerStatuses.Declined, StringComparison.OrdinalIgnoreCase))
                {
                    var when = signer.ModifiedAtUtc ?? req.ModifiedAtUtc ?? req.CreatedAtUtc;
                    var reason = string.IsNullOrWhiteSpace(signer.DeclineReason)
                        ? $"Status: Declined. Sign request: {req.Status}"
                        : $"Status: Declined. Reason: {signer.DeclineReason.Trim()}. Sign request: {req.Status}";
                    events.Add(new RepositoryItemTimelineEventDto(
                        Guid.Empty,
                        "sign",
                        "Signature declined",
                        reason,
                        "User",
                        signer.Email,
                        when,
                        IsDerived: true));
                }
                else if (string.Equals(signer.Status, SignRequestSignerStatuses.Pending, StringComparison.OrdinalIgnoreCase)
                         && string.Equals(req.Status, SignRequestStatuses.InProgress, StringComparison.OrdinalIgnoreCase)
                         && signer.InvitedAtUtc is DateTime invitedAt
                         && invitedAt > req.CreatedAtUtc.AddSeconds(2))
                {
                    events.Add(new RepositoryItemTimelineEventDto(
                        Guid.Empty,
                        "sign",
                        "Awaiting signature",
                        $"Status: Pending. Waiting for {signer.Email}",
                        "User",
                        signer.Email,
                        invitedAt,
                        IsDerived: true));
                }
            }

            if (string.Equals(req.Status, SignRequestStatuses.Completed, StringComparison.OrdinalIgnoreCase)
                && req.CompletedAtUtc is DateTime completedAt)
            {
                events.Add(new RepositoryItemTimelineEventDto(
                    Guid.Empty,
                    "sign",
                    "Sign request completed",
                    $"Status: {req.Status}",
                    "System",
                    "System",
                    completedAt,
                    IsDerived: true));
            }
            else if (string.Equals(req.Status, SignRequestStatuses.Cancelled, StringComparison.OrdinalIgnoreCase))
            {
                events.Add(new RepositoryItemTimelineEventDto(
                    Guid.Empty,
                    "sign",
                    "Sign request cancelled",
                    $"Status: {req.Status}",
                    "System",
                    "System",
                    req.ModifiedAtUtc ?? req.CompletedAtUtc ?? req.CreatedAtUtc,
                    IsDerived: true));
            }
            else if (string.Equals(req.Status, SignRequestStatuses.Expired, StringComparison.OrdinalIgnoreCase))
            {
                events.Add(new RepositoryItemTimelineEventDto(
                    Guid.Empty,
                    "sign",
                    "Sign request expired",
                    $"Status: {req.Status}",
                    "System",
                    "System",
                    req.ModifiedAtUtc ?? req.CompletedAtUtc ?? req.CreatedAtUtc,
                    IsDerived: true));
            }
        }

        return events;
    }

    private static async Task<IReadOnlyList<RepositoryItemTimelineEventDto>> LoadCommentTimelineEventsAsync(
        NpgsqlConnection connection,
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        CancellationToken cancellationToken)
    {
        if (!await CommentsTableExistsAsync(connection, cancellationToken))
            return Array.Empty<RepositoryItemTimelineEventDto>();

        const string sql = """
            SELECT "Id", "Body", "CreatedBy", "CreatedAtUtc"
            FROM repository."ItemComments"
            WHERE "RepositoryId" = @RepositoryId
              AND "ItemId" = @ItemId
              AND "TenantId" = @TenantId
              AND "IsDeleted" = false
            ORDER BY "CreatedAtUtc" ASC;
            """;

        var events = new List<RepositoryItemTimelineEventDto>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var body = reader.GetString(1);
            if (string.IsNullOrWhiteSpace(body))
                continue;

            events.Add(new RepositoryItemTimelineEventDto(
                reader.GetGuid(0),
                "comment",
                "Comment added",
                body.Trim(),
                "User",
                reader.GetGuid(2).ToString("D"),
                reader.GetDateTime(3),
                IsDerived: true));
        }

        return events;
    }

    private static async Task<List<RepositoryItemTimelineEventDto>> ResolveActorNamesAsync(
        NpgsqlConnection connection,
        List<RepositoryItemTimelineEventDto> events,
        CancellationToken cancellationToken)
    {
        var guidActors = new List<Guid>();
        foreach (var evt in events)
        {
            if (RepositoryUserNameResolver.TryParseUserId(evt.ActorName, out var id))
                guidActors.Add(id);
        }

        if (guidActors.Count == 0)
            return events;

        var names = await RepositoryUserNameResolver.ResolveDisplayNamesAsync(connection, guidActors, cancellationToken);
        for (var i = 0; i < events.Count; i++)
        {
            var evt = events[i];
            if (RepositoryUserNameResolver.TryParseUserId(evt.ActorName, out var id)
                && names.TryGetValue(id, out var name))
            {
                events[i] = evt with { ActorName = name };
            }
        }

        return events;
    }

    private async Task<bool> ItemExistsAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        CancellationToken cancellationToken)
    {
        var repo = await _provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken);
        if (repo == null)
            throw new InvalidOperationException("Repository not found.");

        var table = RepositorySqlHelper.QualifiedItemsTable(repo.ItemsTableName);
        var connectionString = RequireConnectionString();
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var sql = $"SELECT 1 FROM {table} WHERE id = @ItemId AND repository_id = @RepositoryId AND tenant_id = @TenantId AND is_deleted = false;";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        return await cmd.ExecuteScalarAsync(cancellationToken) != null;
    }

    private string RequireConnectionString() =>
        _connectionProvider.ConnectionString
        ?? throw new InvalidOperationException("Tenant connection string not resolved.");

    private static Task<bool> TimelineTableExistsAsync(NpgsqlConnection connection, CancellationToken cancellationToken) =>
        TableExistsAsync(connection, "repository", "ItemTimelineEvents", cancellationToken);

    private static async Task<bool> TimelineViaColumnsExistAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'repository' AND table_name = 'ItemTimelineEvents' AND column_name = 'Via';
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        return await cmd.ExecuteScalarAsync(cancellationToken) != null;
    }

    private static Task<bool> CommentsTableExistsAsync(NpgsqlConnection connection, CancellationToken cancellationToken) =>
        TableExistsAsync(connection, "repository", "ItemComments", cancellationToken);

    private static Task<bool> WorkflowTableExistsAsync(NpgsqlConnection connection, string tableName, CancellationToken cancellationToken) =>
        TableExistsAsync(connection, "workflow", tableName, cancellationToken);

    private static async Task<bool> TableExistsAsync(
        NpgsqlConnection connection,
        string schema,
        string table,
        CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = @Schema AND table_name = @Table;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Schema", schema);
        cmd.Parameters.AddWithValue("@Table", table);
        return await cmd.ExecuteScalarAsync(cancellationToken) != null;
    }
}
