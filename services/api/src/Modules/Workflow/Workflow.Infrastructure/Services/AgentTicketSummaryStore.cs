using System.Collections.Concurrent;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Workflow.Application;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Agent Builder contract 4.5: the latest result per (ticket, agent node) in workflow.agent_ticket_summary, one shared table per tenant
/// database. Implements the writer (engine) and reader (ticket header, list pages). The table is ensured in code like ApAgentJobProgress;
/// the same DDL is in scripts/postgres/Create_AgentTicketSummary.sql. Nothing but short display values is stored here: never the output,
/// prompts, document text or keys (history lives in agents.run).
/// </summary>
public sealed class AgentTicketSummaryStore : IAgentTicketSummaryWriter, IAgentTicketSummaryReader
{
    public const int InsightMaxLength = 120;
    private const int ShortTextMaxLength = 200;

    private const string Columns =
        "instance_id, activity_id, workflow_id, node_name, agent_slug, agent_version, run_id, status, outcome, insight, " +
        "headline_amount, currency, reference_no, project, party, score, created_at, updated_at";

    private static readonly ConcurrentDictionary<string, byte> TableEnsured = new(StringComparer.Ordinal);

    private readonly ITenantContext _tenantContext;

    public AgentTicketSummaryStore(ITenantContext tenantContext) => _tenantContext = tenantContext;

    // ---------------------------------------------------------------- writer

    public async Task UpsertAsync(AgentTicketSummaryRow row, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(row);
        if (string.IsNullOrWhiteSpace(row.ActivityId))
            throw new ArgumentException("ActivityId is required.", nameof(row));
        if (string.IsNullOrWhiteSpace(row.AgentSlug))
            throw new ArgumentException("AgentSlug is required.", nameof(row));
        if (string.IsNullOrWhiteSpace(row.Status))
            throw new ArgumentException("Status is required.", nameof(row));

        await using var connection = await OpenAsync(cancellationToken);
        await EnsureTableAsync(connection, cancellationToken);

        // A newer attempt replaces the row. A late, older write (a retried job finishing after the rerun) must not overwrite it, so the update
        // only applies when the incoming updated_at is not older than the stored one. Writing the same row twice is a no-op in effect.
        const string sql = """
            INSERT INTO workflow.agent_ticket_summary
                (instance_id, activity_id, workflow_id, node_name, agent_slug, agent_version, run_id, status, outcome, insight,
                 headline_amount, currency, reference_no, project, party, score, created_at, updated_at)
            VALUES
                (@instance_id, @activity_id, @workflow_id, @node_name, @agent_slug, @agent_version, @run_id, @status, @outcome, @insight,
                 @headline_amount, @currency, @reference_no, @project, @party, @score, @created_at, @updated_at)
            ON CONFLICT (instance_id, activity_id) DO UPDATE SET
                workflow_id = EXCLUDED.workflow_id,
                node_name = EXCLUDED.node_name,
                agent_slug = EXCLUDED.agent_slug,
                agent_version = EXCLUDED.agent_version,
                run_id = EXCLUDED.run_id,
                status = EXCLUDED.status,
                outcome = EXCLUDED.outcome,
                insight = EXCLUDED.insight,
                headline_amount = EXCLUDED.headline_amount,
                currency = EXCLUDED.currency,
                reference_no = EXCLUDED.reference_no,
                project = EXCLUDED.project,
                party = EXCLUDED.party,
                score = EXCLUDED.score,
                updated_at = EXCLUDED.updated_at
            WHERE workflow.agent_ticket_summary.updated_at <= EXCLUDED.updated_at;
            """;

        var now = DateTimeOffset.UtcNow;
        var updatedAt = row.UpdatedAt == default ? now : row.UpdatedAt;
        var createdAt = row.CreatedAt == default ? updatedAt : row.CreatedAt;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.Add(new NpgsqlParameter("@instance_id", NpgsqlDbType.Uuid) { Value = row.InstanceId });
        cmd.Parameters.Add(new NpgsqlParameter("@activity_id", NpgsqlDbType.Text) { Value = row.ActivityId.Trim() });
        cmd.Parameters.Add(new NpgsqlParameter("@workflow_id", NpgsqlDbType.Uuid) { Value = row.WorkflowId });
        cmd.Parameters.Add(Text("@node_name", row.NodeName, ShortTextMaxLength));
        cmd.Parameters.Add(Text("@agent_slug", row.AgentSlug.Trim(), ShortTextMaxLength));
        cmd.Parameters.Add(new NpgsqlParameter("@agent_version", NpgsqlDbType.Integer) { Value = row.AgentVersion });
        cmd.Parameters.Add(new NpgsqlParameter("@run_id", NpgsqlDbType.Uuid) { Value = row.RunId });
        cmd.Parameters.Add(Text("@status", row.Status.Trim(), 32));
        cmd.Parameters.Add(Text("@outcome", row.Outcome, 64));
        cmd.Parameters.Add(Text("@insight", row.Insight, InsightMaxLength));
        cmd.Parameters.Add(new NpgsqlParameter("@headline_amount", NpgsqlDbType.Numeric) { Value = AmountOrNull(row.HeadlineAmount) });
        cmd.Parameters.Add(Text("@currency", row.Currency, 8));
        cmd.Parameters.Add(Text("@reference_no", row.ReferenceNo, ShortTextMaxLength));
        cmd.Parameters.Add(Text("@project", row.Project, ShortTextMaxLength));
        cmd.Parameters.Add(Text("@party", row.Party, ShortTextMaxLength));
        cmd.Parameters.Add(new NpgsqlParameter("@score", NpgsqlDbType.Numeric) { Value = ScoreOrNull(row.Score) });
        cmd.Parameters.Add(new NpgsqlParameter("@created_at", NpgsqlDbType.TimestampTz) { Value = createdAt.UtcDateTime });
        cmd.Parameters.Add(new NpgsqlParameter("@updated_at", NpgsqlDbType.TimestampTz) { Value = updatedAt.UtcDateTime });
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    // ---------------------------------------------------------------- reader

    public async Task<AgentTicketSummaryRow?> GetAsync(Guid instanceId, string activityId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var sql = $"SELECT {Columns} FROM workflow.agent_ticket_summary WHERE instance_id = @i AND activity_id = @a;";
        var rows = await ReadAsync(connection, sql, cmd =>
        {
            cmd.Parameters.Add(new NpgsqlParameter("@i", NpgsqlDbType.Uuid) { Value = instanceId });
            cmd.Parameters.Add(new NpgsqlParameter("@a", NpgsqlDbType.Text) { Value = activityId });
        }, cancellationToken);
        return rows.FirstOrDefault();
    }

    public async Task<IReadOnlyList<AgentTicketSummaryRow>> ListForInstanceAsync(Guid instanceId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var sql = $"SELECT {Columns} FROM workflow.agent_ticket_summary WHERE instance_id = @i ORDER BY updated_at, activity_id;";
        return await ReadAsync(connection, sql,
            cmd => cmd.Parameters.Add(new NpgsqlParameter("@i", NpgsqlDbType.Uuid) { Value = instanceId }), cancellationToken);
    }

    public async Task<IReadOnlyDictionary<Guid, IReadOnlyList<AgentTicketSummaryRow>>> GetManyAsync(
        IReadOnlyCollection<Guid> instanceIds, CancellationToken cancellationToken = default)
    {
        if (instanceIds.Count == 0)
            return new Dictionary<Guid, IReadOnlyList<AgentTicketSummaryRow>>();
        await using var connection = await OpenAsync(cancellationToken);
        var sql = $"SELECT {Columns} FROM workflow.agent_ticket_summary WHERE instance_id = ANY(@ids) ORDER BY instance_id, updated_at, activity_id;";
        var rows = await ReadAsync(connection, sql,
            cmd => cmd.Parameters.Add(new NpgsqlParameter("@ids", NpgsqlDbType.Array | NpgsqlDbType.Uuid) { Value = instanceIds.ToArray() }),
            cancellationToken);
        return rows
            .GroupBy(r => r.InstanceId)
            .ToDictionary(g => g.Key, g => (IReadOnlyList<AgentTicketSummaryRow>)g.ToList());
    }

    // ---------------------------------------------------------------- list/inbox dual read

    /// <summary>
    /// Dual read for the list pages: after the legacy query has produced its page, attach the latest generic agent result to each ticket that
    /// has one (one query by primary key for the whole page, no per-row calls). Legacy tickets have no row and are returned untouched, so their
    /// output is identical to before. When the table does not exist yet (no generic run ever happened in this tenant) nothing happens, and
    /// the read never creates it. Never fails the list.
    /// </summary>
    public static async Task AttachAsync(
        NpgsqlConnection connection,
        IList<LegacyMailboxRowDto> items,
        CancellationToken cancellationToken)
    {
        if (items.Count == 0)
            return;
        try
        {
            var ids = items
                .Select(i => Guid.TryParse(i.WorkflowInstanceId, out var id) ? id : Guid.Empty)
                .Where(id => id != Guid.Empty)
                .Distinct()
                .ToArray();
            if (ids.Length == 0)
                return;

            // The latest node per ticket (newest updated_at; ties by activity id so the result is stable).
            var sql = $"""
                SELECT DISTINCT ON (instance_id) {Columns}
                FROM workflow.agent_ticket_summary
                WHERE instance_id = ANY(@ids)
                ORDER BY instance_id, updated_at DESC, activity_id;
                """;
            var found = await ReadAsync(connection, sql,
                cmd => cmd.Parameters.Add(new NpgsqlParameter("@ids", NpgsqlDbType.Array | NpgsqlDbType.Uuid) { Value = ids }),
                cancellationToken, emptyWhenTableMissing: false);
            if (found.Count == 0)
                return;

            var byInstance = found.ToDictionary(r => r.InstanceId);
            for (var i = 0; i < items.Count; i++)
            {
                if (Guid.TryParse(items[i].WorkflowInstanceId, out var id) && byInstance.TryGetValue(id, out var row))
                    items[i] = items[i] with { AgentSummary = ToDto(row) };
            }
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            // No generic agent run has ever written in this tenant: nothing to attach.
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Summaries are optional; the list must still load.
        }
    }

    public static LegacyMailboxAgentSummaryDto ToDto(AgentTicketSummaryRow row) =>
        new(
            row.ActivityId, row.NodeName, row.AgentSlug, row.AgentVersion, row.RunId.ToString("D"), row.Status, row.Outcome,
            row.Insight, row.HeadlineAmount, row.Currency, row.ReferenceNo, row.Project, row.Party, row.Score,
            DateTime.SpecifyKind(row.UpdatedAt.UtcDateTime, DateTimeKind.Utc));

    // ---------------------------------------------------------------- plumbing

    private static NpgsqlParameter Text(string name, string? value, int max)
    {
        string? v = null;
        if (!string.IsNullOrWhiteSpace(value))
        {
            v = value.Trim();
            if (v.Length > max)
                v = v[..max];
        }

        return new NpgsqlParameter(name, NpgsqlDbType.Text) { Value = (object?)v ?? DBNull.Value };
    }

    /// <summary>numeric(18,2) holds at most 16 integer digits; anything larger is not a display amount, so it is dropped rather than failing the run.</summary>
    private static object AmountOrNull(decimal? amount) =>
        amount is { } a && Math.Abs(a) < 1e16m ? Math.Round(a, 2, MidpointRounding.AwayFromZero) : DBNull.Value;

    private static object ScoreOrNull(decimal? score) =>
        score is { } s ? Math.Round(Math.Clamp(s, 0m, 1m), 4, MidpointRounding.AwayFromZero) : DBNull.Value;

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        return connection;
    }

    private static async Task<List<AgentTicketSummaryRow>> ReadAsync(
        NpgsqlConnection connection, string sql, Action<NpgsqlCommand> bind, CancellationToken cancellationToken,
        bool emptyWhenTableMissing = true)
    {
        await using var cmd = new NpgsqlCommand(sql, connection);
        bind(cmd);
        var rows = new List<AgentTicketSummaryRow>();
        try
        {
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                rows.Add(new AgentTicketSummaryRow(
                    InstanceId: reader.GetGuid(0),
                    ActivityId: reader.GetString(1),
                    WorkflowId: reader.GetGuid(2),
                    NodeName: reader.IsDBNull(3) ? null : reader.GetString(3),
                    AgentSlug: reader.GetString(4),
                    AgentVersion: reader.GetInt32(5),
                    RunId: reader.GetGuid(6),
                    Status: reader.GetString(7),
                    Outcome: reader.IsDBNull(8) ? null : reader.GetString(8),
                    Insight: reader.IsDBNull(9) ? null : reader.GetString(9),
                    HeadlineAmount: reader.IsDBNull(10) ? null : reader.GetDecimal(10),
                    Currency: reader.IsDBNull(11) ? null : reader.GetString(11),
                    ReferenceNo: reader.IsDBNull(12) ? null : reader.GetString(12),
                    Project: reader.IsDBNull(13) ? null : reader.GetString(13),
                    Party: reader.IsDBNull(14) ? null : reader.GetString(14),
                    Score: reader.IsDBNull(15) ? null : reader.GetDecimal(15),
                    CreatedAt: new DateTimeOffset(DateTime.SpecifyKind(reader.GetDateTime(16), DateTimeKind.Utc)),
                    UpdatedAt: new DateTimeOffset(DateTime.SpecifyKind(reader.GetDateTime(17), DateTimeKind.Utc))));
            }
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable && emptyWhenTableMissing)
        {
            // Reader methods on a tenant that never had a generic run: empty, not an error.
        }

        return rows;
    }

    private static async Task EnsureTableAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        var cacheKey = connection.ConnectionString;
        if (TableEnsured.ContainsKey(cacheKey))
            return;

        // Same DDL as contracts/agent-builder/summary-table.sql and scripts/postgres/Create_AgentTicketSummary.sql. Idempotent.
        const string sql = """
            CREATE SCHEMA IF NOT EXISTS workflow;
            CREATE TABLE IF NOT EXISTS workflow.agent_ticket_summary (
                instance_id     uuid        NOT NULL,
                activity_id     text        NOT NULL,
                workflow_id     uuid        NOT NULL,
                node_name       text        NULL,
                agent_slug      text        NOT NULL,
                agent_version   integer     NOT NULL,
                run_id          uuid        NOT NULL,
                status          text        NOT NULL,
                outcome         text        NULL,
                insight         text        NULL,
                headline_amount numeric(18,2) NULL,
                currency        text        NULL,
                reference_no    text        NULL,
                project         text        NULL,
                party           text        NULL,
                score           numeric(5,4) NULL CHECK (score IS NULL OR (score >= 0 AND score <= 1)),
                created_at      timestamptz NOT NULL DEFAULT now(),
                updated_at      timestamptz NOT NULL DEFAULT now(),
                PRIMARY KEY (instance_id, activity_id)
            );
            CREATE INDEX IF NOT EXISTS ix_agent_ticket_summary_workflow_updated
                ON workflow.agent_ticket_summary (workflow_id, updated_at DESC);
            CREATE INDEX IF NOT EXISTS ix_agent_ticket_summary_outcome
                ON workflow.agent_ticket_summary (outcome);
            """;
        try
        {
            await using var cmd = new NpgsqlCommand(sql, connection) { CommandTimeout = 120 };
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState is PostgresErrorCodes.UniqueViolation or PostgresErrorCodes.DuplicateTable or "42710")
        {
            // Two first writers racing on CREATE ... IF NOT EXISTS: the loser sees a catalog collision; the table exists now.
        }

        TableEnsured.TryAdd(cacheKey, 0);
    }
}
