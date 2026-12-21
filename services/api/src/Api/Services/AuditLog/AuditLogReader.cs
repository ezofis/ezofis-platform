using System.Globalization;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>The customer's log database for one tenant, and which environment (app | sandbox) that tenant writes.</summary>
/// <param name="ConnectionString">Read-only (<c>ezofis_log_reader</c>).</param>
/// <param name="WriterConnectionString">For the admins' own settings in the log database (alert rules), as <c>ezofis_log_writer</c>.</param>
/// <param name="TenantConnectionString">The tenant's own database, to turn ids in the log into names (request numbers, roles, users).</param>
public sealed record AuditLogSource(Guid TenantId, string Environment, string ConnectionString, string? WriterConnectionString = null,
    string? TenantConnectionString = null);

/// <summary>Filters of Settings â€º Audit &amp; Logs. <see cref="From"/>/<see cref="To"/> are always set (at most 12 months apart).</summary>
public sealed record AuditEventFilter(
    DateTimeOffset From,
    DateTimeOffset To,
    string Environment,
    string? View = null,
    IReadOnlyList<string>? Categories = null,
    string? Agent = null,
    string? ActorType = null,
    string? Result = null,
    string? Severity = null,
    string? Search = null,
    IReadOnlyList<string>? SearchIds = null);

public sealed record AuditEventRow(
    Guid Id, DateTimeOffset CreatedAt, string Category, string Action, string Title, string Severity, string Result,
    string ActorType, string? ActorName, string? ActorEmail, string? TargetType, string? TargetId, string? TargetName,
    string? Agent, string? AgentKind, Guid? RunId,
    [property: System.Text.Json.Serialization.JsonIgnore] string? Refs = null,
    string? Place = null, string? PlaceType = null);

public sealed record AuditEventPage(IReadOnlyList<AuditEventRow> Items, string? NextCursor);

public sealed record AuditEventDetail(
    AuditEventRow Event, string? CorrelationId, string Source, string? IpAddress, string? HttpMethod, string? Path,
    int? StatusCode, int? DurationMs, JsonElement? Changes, JsonElement? Context);

public sealed record AuditRunStep(
    int Seq, string Name, string Status, string? Summary, JsonElement? Evidence, int? DurationMs, string? Model,
    int? InputTokens, int? OutputTokens, string? ErrorMessage, DateTimeOffset StartedAt);

public sealed record AuditRun(
    Guid RunId, string Agent, string? AgentKind, string? AgentVersion, string? TriggerType, string? StartedBy,
    string? SubjectType, string? SubjectId, string? SubjectName, string? Outcome, string? OutcomeReason,
    DateTimeOffset StartedAt, DateTimeOffset? FinishedAt, int? DurationMs, int? Steps, string? Model, int? InputTokens,
    int? OutputTokens, decimal? Credits, string? ErrorCode, IReadOnlyList<AuditRunStep> StepList);

/// <summary>How many events each quick view holds for the current filters (the view itself left out).</summary>
public sealed record AuditViewCounts(long All, long Ai, long Security, long Changes, long Attention);

/// <summary>An agent for the Agent filter: <see cref="Kind"/> is <c>builtin</c> or <c>builder</c> when known.</summary>
public sealed record AuditAgentOption(string Name, string? Kind);

public sealed record AuditRetentionRule(string Table, string Environment, int LiveMonths, bool Archive, int? ArchiveYears);

/// <summary>
/// Reads Settings â€º Audit &amp; Logs from the customer's log database, read-only (<c>ezofis_log_reader</c>). Every query
/// is limited to one environment and a time window, newest first, paged by (created_at, id).
/// </summary>
public sealed class AuditLogReader(IDbContextFactory<CatalogDbContext> catalog, IOptions<AuditLogDatabaseOptions> options)
{
    public const int PageSize = 50;
    public const int MaxExportRows = 100_000;
    public static readonly TimeSpan MaxWindow = TimeSpan.FromDays(366);

    internal const string EventColumns =
        "id, created_at, category, action, title, severity, result, actor_type, actor_name, actor_email, " +
        "target_type, target_id, target_name, agent, agent_kind, run_id, " +
        // The ids an entry points at (role, user, workflow, folder), so the page can name them: see AuditNameResolver.
        // From the changed fields, then the row's link ids the trigger keeps in the context (v2), then an agent's workflow_id.
        "(coalesce((SELECT jsonb_object_agg(c ->> 'field', coalesce(c ->> 'new', c ->> 'old')) FROM jsonb_array_elements(" +
        "CASE WHEN jsonb_typeof(changes) = 'array' THEN changes ELSE '[]'::jsonb END) c " +
        "WHERE c ->> 'field' IN ('RoleId', 'UserId', 'GroupId', 'WorkflowId', 'RepositoryId', 'MenuId', 'CreatedBy')), '{}'::jsonb) || " +
        "CASE WHEN jsonb_typeof(context) = 'object' THEN jsonb_strip_nulls(jsonb_build_object(" +
        "'RoleId', context ->> 'RoleId', 'UserId', context ->> 'UserId', 'GroupId', context ->> 'GroupId', " +
        "'WorkflowId', coalesce(context ->> 'WorkflowId', context ->> 'workflow_id'), " +
        "'RepositoryId', coalesce(context ->> 'RepositoryId', context ->> 'repository_id'), " +
        "'MenuId', context ->> 'MenuId')) ELSE '{}'::jsonb END || " +
        // Who did it when only their user id was kept (trigger v3 takes it from the row's CreatedBy / ModifiedBy).
        "CASE WHEN actor_name IS NULL AND actor_id IS NOT NULL THEN jsonb_build_object('ActorId', actor_id) " +
        "ELSE '{}'::jsonb END || " +
        // An Agent Builder run on sample data (test set / Try it): named as a test, not as work on a ticket.
        "CASE WHEN correlation_id LIKE 'eval-%' THEN '{\"Test\": \"evaluation\"}'::jsonb " +
        "WHEN correlation_id LIKE 'try-%' THEN '{\"Test\": \"try\"}'::jsonb " +
        "WHEN jsonb_typeof(context) = 'object' AND context ->> 'test' IS NOT NULL THEN jsonb_build_object('Test', context ->> 'test') " +
        "ELSE '{}'::jsonb END)::text AS refs";

    /// <summary>Null while Audit &amp; Logs is off or the tenant has no log database yet.</summary>
    public async Task<AuditLogSource?> SourceAsync(Guid tenantId, CancellationToken ct)
    {
        if (!options.Value.Enabled)
            return null;
        await using var db = await catalog.CreateDbContextAsync(ct);
        await using var conn = new NpgsqlConnection(db.Database.GetConnectionString());
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(
            """SELECT "Environment", "ConnectionString", "LogConnectionString" FROM catalog."Tenants" WHERE "Id" = @id""", conn);
        cmd.Parameters.AddWithValue("id", tenantId);
        try
        {
            await using var r = await cmd.ExecuteReaderAsync(ct);
            if (!await r.ReadAsync(ct) || r.IsDBNull(2) || r.IsDBNull(1))
                return null;
            var env = string.Equals(r.IsDBNull(0) ? null : r.GetString(0), "sandbox", StringComparison.OrdinalIgnoreCase) ? "sandbox" : "app";
            return new AuditLogSource(tenantId, env, ReaderConnectionString(r.GetString(2), r.GetString(1)),
                WriterConnectionString(r.GetString(2), r.GetString(1)), r.GetString(1));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedColumn)
        {
            return null; // catalog script not run yet
        }
    }

    /// <summary>The reader login when configured, otherwise the tenant's admin login acting as <c>ezofis_log_reader</c>.</summary>
    public string ReaderConnectionString(string logConnectionString, string tenantConnectionString)
    {
        var b = new NpgsqlConnectionStringBuilder(logConnectionString)
        {
            Pooling = true, MaxPoolSize = 5, MinPoolSize = 0, ConnectionIdleLifetime = 60, Timeout = 15, CommandTimeout = 60,
        };
        if (!string.IsNullOrWhiteSpace(options.Value.ReaderUsername))
        {
            b.Username = options.Value.ReaderUsername;
            b.Password = options.Value.ReaderPassword;
        }
        else
        {
            var tenant = new NpgsqlConnectionStringBuilder(tenantConnectionString);
            b.Username = tenant.Username;
            b.Password = tenant.Password;
            b.Options = $"-c role={LogDatabaseCreator.ReaderRole}";
        }
        return b.ConnectionString;
    }

    /// <summary>The writer login when configured, otherwise the tenant's admin login acting as <c>ezofis_log_writer</c>.</summary>
    public string WriterConnectionString(string logConnectionString, string tenantConnectionString)
    {
        var b = new NpgsqlConnectionStringBuilder(logConnectionString)
        {
            Pooling = true, MaxPoolSize = 3, MinPoolSize = 0, ConnectionIdleLifetime = 60, Timeout = 15, CommandTimeout = 30,
        };
        if (!string.IsNullOrWhiteSpace(options.Value.WriterUsername))
        {
            b.Username = options.Value.WriterUsername;
            b.Password = options.Value.WriterPassword;
        }
        else
        {
            var tenant = new NpgsqlConnectionStringBuilder(tenantConnectionString);
            b.Username = tenant.Username;
            b.Password = tenant.Password;
            b.Options = $"-c role={LogDatabaseCreator.WriterRole}";
        }
        return b.ConnectionString;
    }

    // ---------------------------------------------------------------- events

    public async Task<AuditEventPage> ListAsync(AuditLogSource source, AuditEventFilter filter, string? cursor, CancellationToken ct)
    {
        await using var conn = await OpenAsync(source, ct);
        await using var cmd = BuildEventQuery(conn, filter, cursor, PageSize + 1);
        var items = new List<AuditEventRow>(PageSize + 1);
        await using (var r = await cmd.ExecuteReaderAsync(ct))
            while (await r.ReadAsync(ct))
                items.Add(ReadEvent(r));
        string? next = null;
        if (items.Count > PageSize)
        {
            items.RemoveAt(PageSize);
            var last = items[^1];
            next = EncodeCursor(last.CreatedAt, last.Id);
        }
        return new AuditEventPage(items, next);
    }

    /// <summary>Rows for the CSV export (at most <see cref="MaxExportRows"/>), streamed.</summary>
    public async IAsyncEnumerable<AuditEventRow> ExportAsync(AuditLogSource source, AuditEventFilter filter,
        [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken ct)
    {
        await using var conn = await OpenAsync(source, ct);
        await using var cmd = BuildEventQuery(conn, filter, null, MaxExportRows);
        cmd.CommandTimeout = 300;
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            yield return ReadEvent(r);
    }

    public async Task<AuditEventDetail?> GetEventAsync(AuditLogSource source, Guid id, string environment, CancellationToken ct)
    {
        await using var conn = await OpenAsync(source, ct);
        await using var cmd = new NpgsqlCommand(
            $"SELECT {EventColumns}, correlation_id, source, ip_address, http_method, path, status_code, duration_ms, " +
            "changes::text, context::text FROM audit.events WHERE environment = @env AND id = @id LIMIT 1", conn);
        cmd.Parameters.AddWithValue("env", environment);
        cmd.Parameters.AddWithValue("id", id);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        if (!await r.ReadAsync(ct))
            return null;
        return new AuditEventDetail(ReadEvent(r), Str(r, 17), r.GetString(18), Str(r, 19), Str(r, 20), Str(r, 21),
            Int(r, 22), Int(r, 23), Json(r, 24), Json(r, 25));
    }

    public async Task<AuditRun?> GetRunAsync(AuditLogSource source, Guid runId, string environment, CancellationToken ct)
    {
        await using var conn = await OpenAsync(source, ct);
        AuditRun? run;
        await using (var cmd = new NpgsqlCommand(
            """
            SELECT run_id, agent, agent_kind, agent_version, trigger_type, started_by, subject_type, subject_id, subject_name,
                   outcome, outcome_reason, started_at, finished_at, duration_ms, steps, model, input_tokens, output_tokens,
                   credits, error_code
            FROM audit.agent_runs WHERE environment = @env AND run_id = @id
            ORDER BY finished_at DESC NULLS LAST LIMIT 1
            """, conn))
        {
            cmd.Parameters.AddWithValue("env", environment);
            cmd.Parameters.AddWithValue("id", runId);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            if (!await r.ReadAsync(ct))
                return null;
            run = new AuditRun(r.GetGuid(0), r.GetString(1), Str(r, 2), Str(r, 3), Str(r, 4), Str(r, 5), Str(r, 6), Str(r, 7),
                Str(r, 8), Str(r, 9), Str(r, 10), r.GetFieldValue<DateTimeOffset>(11),
                r.IsDBNull(12) ? null : r.GetFieldValue<DateTimeOffset>(12), Int(r, 13), Int(r, 14), Str(r, 15), Int(r, 16),
                Int(r, 17), r.IsDBNull(18) ? null : r.GetDecimal(18), Str(r, 19), []);
        }

        var steps = new List<AuditRunStep>();
        await using (var cmd = new NpgsqlCommand(
            """
            SELECT seq, name, status, summary, evidence::text, duration_ms, model, input_tokens, output_tokens, error_message, started_at
            FROM audit.agent_run_steps WHERE environment = @env AND run_id = @id ORDER BY seq, started_at
            """, conn))
        {
            cmd.Parameters.AddWithValue("env", environment);
            cmd.Parameters.AddWithValue("id", runId);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
                steps.Add(new AuditRunStep(r.GetInt32(0), r.GetString(1), r.GetString(2), Str(r, 3), Json(r, 4), Int(r, 5),
                    Str(r, 6), Int(r, 7), Int(r, 8), Str(r, 9), r.GetFieldValue<DateTimeOffset>(10)));
        }
        return run with { StepList = steps };
    }

    public async Task<IReadOnlyList<AuditRetentionRule>> RetentionAsync(AuditLogSource source, CancellationToken ct)
    {
        await using var conn = await OpenAsync(source, ct);
        await using var cmd = new NpgsqlCommand(
            "SELECT table_name, environment, live_months, archive, archive_years FROM audit.retention ORDER BY environment, table_name", conn);
        var list = new List<AuditRetentionRule>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new AuditRetentionRule(r.GetString(0), r.GetString(1), r.GetInt32(2), r.GetBoolean(3), r.IsDBNull(4) ? null : r.GetInt32(4)));
        return list;
    }

    /// <summary>Agents seen in the last 90 days, for the Agent filter (grouped Built-in / Agent Builder on the page).</summary>
    public async Task<IReadOnlyList<AuditAgentOption>> RecentAgentsAsync(AuditLogSource source, string environment, CancellationToken ct)
    {
        await using var conn = await OpenAsync(source, ct);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT agent, max(agent_kind) FROM audit.events
            WHERE environment = @env AND agent IS NOT NULL AND created_at >= now() - interval '90 days'
            GROUP BY agent ORDER BY agent LIMIT 100
            """, conn);
        cmd.Parameters.AddWithValue("env", environment);
        var list = new List<AuditAgentOption>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new AuditAgentOption(r.GetString(0), Str(r, 1)));
        return list;
    }

    /// <summary>The numbers on the quick-view tabs: one pass over the same filters, without the view.</summary>
    public async Task<AuditViewCounts> CountsAsync(AuditLogSource source, AuditEventFilter filter, CancellationToken ct)
    {
        await using var conn = await OpenAsync(source, ct);
        await using var cmd = new NpgsqlCommand { Connection = conn };
        var where = BuildWhere(cmd, filter with { View = null }, null);
        cmd.CommandText =
            $"""
            SELECT count(*),
                   count(*) FILTER (WHERE {ViewCondition("ai")}),
                   count(*) FILTER (WHERE {ViewCondition("security")}),
                   count(*) FILTER (WHERE {ViewCondition("changes")}),
                   count(*) FILTER (WHERE {ViewCondition("attention")})
            FROM audit.events WHERE {where}
            """;
        await using var r = await cmd.ExecuteReaderAsync(ct);
        await r.ReadAsync(ct);
        return new AuditViewCounts(r.GetInt64(0), r.GetInt64(1), r.GetInt64(2), r.GetInt64(3), r.GetInt64(4));
    }

    // ---------------------------------------------------------------- query building

    /// <summary>Quick views of the page: ai, security, changes, attention.</summary>
    internal static NpgsqlCommand BuildEventQuery(NpgsqlConnection? conn, AuditEventFilter f, string? cursor, int limit)
    {
        var cmd = new NpgsqlCommand { Connection = conn };
        var where = BuildWhere(cmd, f, cursor);
        cmd.CommandText = $"SELECT {EventColumns} FROM audit.events WHERE {where} ORDER BY created_at DESC, id DESC LIMIT {limit}";
        return cmd;
    }

    /// <summary>SQL condition of a quick view (constants only), or null for "all".</summary>
    internal static string? ViewCondition(string? view) => view switch
    {
        "ai" => "actor_type = 'agent'",
        "security" => "category IN ('sign_in', 'access', 'security')",
        "changes" => "changes IS NOT NULL",
        "attention" => "(result IN ('failed', 'review', 'denied') OR severity IN ('warning', 'error', 'critical'))",
        _ => null
    };

    private static string BuildWhere(NpgsqlCommand cmd, AuditEventFilter f, string? cursor)
    {
        var where = new StringBuilder("environment = @env AND created_at >= @from AND created_at < @to");
        cmd.Parameters.AddWithValue("env", f.Environment);
        cmd.Parameters.AddWithValue("from", f.From.ToUniversalTime());
        cmd.Parameters.AddWithValue("to", f.To.ToUniversalTime());

        if (ViewCondition(f.View) is { } view)
            where.Append(" AND ").Append(view);
        if (f.Categories is { Count: > 0 })
        {
            where.Append(" AND category = ANY(@cats)");
            cmd.Parameters.AddWithValue("cats", f.Categories.ToArray());
        }
        AddEquals(where, cmd, "agent", f.Agent);
        AddEquals(where, cmd, "actor_type", f.ActorType);
        AddEquals(where, cmd, "result", f.Result);
        AddEquals(where, cmd, "severity", f.Severity);
        if (!string.IsNullOrWhiteSpace(f.Search))
        {
            where.Append(" AND (title ILIKE @q OR target_name ILIKE @q OR target_id ILIKE @q OR actor_name ILIKE @q OR actor_email ILIKE @q OR agent ILIKE @q");
            cmd.Parameters.AddWithValue("q", "%" + EscapeLike(f.Search.Trim()) + "%");
            if (f.SearchIds is { Count: > 0 } ids)
            {
                // What the words name in the tenant DB (a ticket by its request number, a person, a workflow, a folder):
                // every entry done by, about, or inside it, also where only the id was kept.
                where.Append(" OR target_id = ANY(@sid) OR actor_id = ANY(@sid) OR (jsonb_typeof(context) = 'object' AND (" +
                    "context ->> 'instance_id' = ANY(@sid) OR context ->> 'UserId' = ANY(@sid) OR context ->> 'GroupId' = ANY(@sid) OR " +
                    "context ->> 'WorkflowId' = ANY(@sid) OR context ->> 'workflow_id' = ANY(@sid) OR " +
                    "context ->> 'RepositoryId' = ANY(@sid) OR context ->> 'repository_id' = ANY(@sid))) OR EXISTS (" +
                    "SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(changes) = 'array' THEN changes ELSE '[]'::jsonb END) c " +
                    "WHERE c ->> 'field' IN ('UserId', 'GroupId', 'WorkflowId', 'RepositoryId', 'CreatedBy') " +
                    "AND (c ->> 'new' = ANY(@sid) OR c ->> 'old' = ANY(@sid)))");
                cmd.Parameters.AddWithValue("sid", ids.ToArray());
            }
            where.Append(')');
        }
        if (DecodeCursor(cursor) is { } c)
        {
            where.Append(" AND (created_at, id) < (@cAt, @cId)");
            cmd.Parameters.AddWithValue("cAt", c.At);
            cmd.Parameters.AddWithValue("cId", c.Id);
        }
        return where.ToString();
    }

    private static void AddEquals(StringBuilder where, NpgsqlCommand cmd, string column, string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return;
        where.Append($" AND {column} = @{column}");
        cmd.Parameters.AddWithValue(column, value.Trim());
    }

    internal static string EscapeLike(string s) => s.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_");

    internal static string EncodeCursor(DateTimeOffset at, Guid id) =>
        Convert.ToBase64String(Encoding.UTF8.GetBytes($"{at.UtcTicks}:{id:N}")).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    internal static (DateTimeOffset At, Guid Id)? DecodeCursor(string? cursor)
    {
        if (string.IsNullOrWhiteSpace(cursor))
            return null;
        try
        {
            var b64 = cursor.Replace('-', '+').Replace('_', '/');
            b64 = b64.PadRight(b64.Length + (4 - b64.Length % 4) % 4, '=');
            var parts = Encoding.UTF8.GetString(Convert.FromBase64String(b64)).Split(':');
            if (parts.Length == 2 && long.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var ticks)
                && Guid.TryParseExact(parts[1], "N", out var id))
                return (new DateTimeOffset(ticks, TimeSpan.Zero), id);
        }
        catch (FormatException)
        {
        }
        return null;
    }

    internal static async Task<NpgsqlConnection> OpenAsync(AuditLogSource source, CancellationToken ct)
    {
        var conn = new NpgsqlConnection(source.ConnectionString);
        await conn.OpenAsync(ct);
        return conn;
    }

    internal static AuditEventRow ReadEvent(NpgsqlDataReader r) => new(
        r.GetGuid(0), r.GetFieldValue<DateTimeOffset>(1), r.GetString(2), r.GetString(3), r.GetString(4), r.GetString(5),
        r.GetString(6), r.GetString(7), Str(r, 8), Str(r, 9), Str(r, 10), Str(r, 11), Str(r, 12), Str(r, 13), Str(r, 14),
        r.IsDBNull(15) ? null : r.GetGuid(15), Str(r, 16));

    internal static string? Str(NpgsqlDataReader r, int i) => r.IsDBNull(i) ? null : r.GetString(i);
    internal static int? Int(NpgsqlDataReader r, int i) => r.IsDBNull(i) ? null : r.GetInt32(i);

    private static JsonElement? Json(NpgsqlDataReader r, int i)
    {
        if (r.IsDBNull(i))
            return null;
        using var doc = JsonDocument.Parse(r.GetString(i));
        return doc.RootElement.Clone();
    }
}
