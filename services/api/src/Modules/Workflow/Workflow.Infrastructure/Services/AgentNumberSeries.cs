using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>When the counter of a series restarts at its start value.</summary>
public static class AgentSeriesReset
{
    public const string None = "none";
    public const string Yearly = "yearly";
    public const string Monthly = "monthly";
}

/// <summary>Format, start and reset of one series. Format tokens: <c>{name}</c>, <c>{n}</c> / <c>{n:0000}</c> (padding), <c>{yyyy}</c>, <c>{yy}</c>, <c>{mm}</c>.</summary>
public sealed record AgentNumberSeriesConfig(string Format = "{name}-{n:0000}", long StartAt = 1, string Reset = AgentSeriesReset.None);

/// <summary>A stored series as it is now (<see cref="LastNumber"/> is null before the first number was issued).</summary>
public sealed record AgentNumberSeriesState(string Format, long StartAt, string Reset, long? LastNumber);

/// <summary>
/// Agent Builder P2-C. Named number series generalising <see cref="WorkflowTicketNumberService"/> (counter table + transactional increment).
/// Differences: many named series instead of one counter per workflow; configurable format/start/reset; a per-(run_id, field) allocation
/// log so a retry returns the same number; calls for one series are serialised with a transaction-scoped advisory lock (no serialization
/// failures to retry). A <c>variant</c> (Q2, Q3) does not use a new number: it is the base number of (run_id, field) plus "-variant".
/// </summary>
public sealed class AgentNumberSeries : IAgentNumberSeries
{
    private static readonly ConcurrentDictionary<string, bool> EnsuredSchemas = new();
    private static readonly Regex TokenPattern = new(@"\{(name|n|yyyy|yy|mm)(?::(0+))?\}", RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private readonly ITenantContext _tenantContext;
    private readonly Func<DateTime> _utcNow;

    public AgentNumberSeries(ITenantContext tenantContext)
        : this(tenantContext, () => DateTime.UtcNow)
    {
    }

    internal AgentNumberSeries(ITenantContext tenantContext, Func<DateTime> utcNow)
    {
        _tenantContext = tenantContext;
        _utcNow = utcNow;
    }

    /// <summary>Create or change a series. Changing the start does not move an existing counter.</summary>
    public async Task ConfigureAsync(string seriesName, AgentNumberSeriesConfig config, CancellationToken cancellationToken = default)
    {
        RequireName(seriesName);
        await using var connection = await OpenAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await LockAsync(connection, transaction, seriesName, cancellationToken);
        await UpsertConfigAsync(connection, transaction, seriesName, config, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>Creates the series with this config only when it does not exist yet; an existing series is never touched. Returns true when it was created.</summary>
    public async Task<bool> CreateIfMissingAsync(string seriesName, AgentNumberSeriesConfig config, CancellationToken cancellationToken = default)
    {
        RequireName(seriesName);
        await using var connection = await OpenAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await LockAsync(connection, transaction, seriesName, cancellationToken);
        await using (var cmd = new NpgsqlCommand(
            """
            INSERT INTO workflow.agent_number_series (series_name, format, start_at, reset)
            VALUES (@Name, @Format, @Start, @Reset)
            ON CONFLICT (series_name) DO NOTHING
            """, connection, transaction))
        {
            cmd.Parameters.AddWithValue("@Name", seriesName);
            cmd.Parameters.AddWithValue("@Format", config.Format);
            cmd.Parameters.AddWithValue("@Start", config.StartAt);
            cmd.Parameters.AddWithValue("@Reset", config.Reset);
            var created = await cmd.ExecuteNonQueryAsync(cancellationToken) == 1;
            await transaction.CommitAsync(cancellationToken);
            return created;
        }
    }

    /// <summary>The stored series, or null when there is none (also when the series tables do not exist yet). Read-only.</summary>
    public async Task<AgentNumberSeriesState?> InspectAsync(string seriesName, CancellationToken cancellationToken = default)
    {
        RequireName(seriesName);
        var cs = _tenantContext.ConnectionString ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        await using var connection = new NpgsqlConnection(cs);
        await connection.OpenAsync(cancellationToken);
        await using (var exists = new NpgsqlCommand("SELECT to_regclass('workflow.agent_number_series') IS NOT NULL", connection))
            if (await exists.ExecuteScalarAsync(cancellationToken) is not true)
                return null;
        await using var cmd = new NpgsqlCommand(
            "SELECT format, start_at, reset, last_number FROM workflow.agent_number_series WHERE series_name = @Name", connection);
        cmd.Parameters.AddWithValue("@Name", seriesName);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;
        return new AgentNumberSeriesState(reader.GetString(0), reader.GetInt64(1), reader.GetString(2), reader.IsDBNull(3) ? null : reader.GetInt64(3));
    }

    public async Task<string> AllocateAsync(string seriesName, string runId, string field, string? variant = null, CancellationToken cancellationToken = default)
    {
        RequireName(seriesName);
        if (string.IsNullOrWhiteSpace(runId))
            throw new ArgumentException("runId is required.", nameof(runId));
        if (string.IsNullOrWhiteSpace(field))
            throw new ArgumentException("field is required.", nameof(field));

        await using var connection = await OpenAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        try
        {
            await LockAsync(connection, transaction, seriesName, cancellationToken);

            var number = await ReadAllocationAsync(connection, transaction, seriesName, runId, field, cancellationToken);
            if (number is null)
            {
                await UpsertConfigAsync(connection, transaction, seriesName, new AgentNumberSeriesConfig(), cancellationToken, onlyIfMissing: true);
                var (config, last, resetKey) = await ReadSeriesAsync(connection, transaction, seriesName, cancellationToken);
                var now = _utcNow();
                var key = ResetKey(config.Reset, now);
                var next = last is null || resetKey != key ? config.StartAt : last.Value + 1;

                await using (var update = new NpgsqlCommand(
                    """
                    UPDATE workflow.agent_number_series
                    SET last_number = @Last, last_reset_key = @Key, modified_at_utc = now()
                    WHERE series_name = @Name
                    """, connection, transaction))
                {
                    update.Parameters.AddWithValue("@Last", next);
                    update.Parameters.AddWithValue("@Key", key);
                    update.Parameters.AddWithValue("@Name", seriesName);
                    await update.ExecuteNonQueryAsync(cancellationToken);
                }

                number = Render(config.Format, seriesName, next, now);
                await using var insert = new NpgsqlCommand(
                    """
                    INSERT INTO workflow.agent_number_allocations (run_id, field, series_name, number, created_at_utc)
                    VALUES (@RunId, @Field, @Name, @Number, now())
                    """, connection, transaction);
                insert.Parameters.AddWithValue("@RunId", runId);
                insert.Parameters.AddWithValue("@Field", field);
                insert.Parameters.AddWithValue("@Name", seriesName);
                insert.Parameters.AddWithValue("@Number", number);
                await insert.ExecuteNonQueryAsync(cancellationToken);
            }

            await transaction.CommitAsync(cancellationToken);
            return string.IsNullOrWhiteSpace(variant) ? number : $"{number}-{variant.Trim()}";
        }
        catch
        {
            await transaction.RollbackAsync(cancellationToken);
            throw;
        }
    }

    internal static string Render(string format, string seriesName, long n, DateTime utcNow) =>
        TokenPattern.Replace(format, match =>
        {
            var pad = match.Groups[2].Success ? match.Groups[2].Value.Length : 0;
            return match.Groups[1].Value.ToLowerInvariant() switch
            {
                "name" => seriesName,
                "n" => n.ToString(CultureInfo.InvariantCulture).PadLeft(pad, '0'),
                "yyyy" => utcNow.ToString("yyyy", CultureInfo.InvariantCulture),
                "yy" => utcNow.ToString("yy", CultureInfo.InvariantCulture),
                "mm" => utcNow.ToString("MM", CultureInfo.InvariantCulture),
                _ => match.Value,
            };
        });

    internal static string ResetKey(string? reset, DateTime utcNow) => (reset ?? AgentSeriesReset.None).ToLowerInvariant() switch
    {
        AgentSeriesReset.Yearly => utcNow.ToString("yyyy", CultureInfo.InvariantCulture),
        AgentSeriesReset.Monthly => utcNow.ToString("yyyy-MM", CultureInfo.InvariantCulture),
        _ => string.Empty,
    };

    private static void RequireName(string seriesName)
    {
        if (string.IsNullOrWhiteSpace(seriesName))
            throw new ArgumentException("seriesName is required.", nameof(seriesName));
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var cs = _tenantContext.ConnectionString ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(cs);
        await connection.OpenAsync(cancellationToken);
        if (!EnsuredSchemas.ContainsKey(cs))
        {
            await EnsureTablesAsync(connection, cancellationToken);
            EnsuredSchemas[cs] = true;
        }

        return connection;
    }

    /// <summary>Same ensure-on-first-use pattern as WorkflowTicketNumberService.EnsureCounterTableAsync; the advisory lock keeps two first callers from racing the DDL.</summary>
    private static async Task EnsureTablesAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        const string sql = """
            CREATE SCHEMA IF NOT EXISTS workflow;
            CREATE TABLE IF NOT EXISTS workflow.agent_number_series (
                series_name text NOT NULL CONSTRAINT pk_agent_number_series PRIMARY KEY,
                format text NOT NULL DEFAULT '{name}-{n:0000}',
                start_at bigint NOT NULL DEFAULT 1,
                reset text NOT NULL DEFAULT 'none',
                last_number bigint NULL,
                last_reset_key text NULL,
                modified_at_utc timestamptz NOT NULL DEFAULT now()
            );
            CREATE TABLE IF NOT EXISTS workflow.agent_number_allocations (
                run_id text NOT NULL,
                field text NOT NULL,
                series_name text NOT NULL,
                number text NOT NULL,
                created_at_utc timestamptz NOT NULL DEFAULT now(),
                CONSTRAINT pk_agent_number_allocations PRIMARY KEY (run_id, field, series_name)
            );
            """;
        // Transaction-scoped lock: released at commit, so the next first caller sees the created tables.
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        await using (var lockCmd = new NpgsqlCommand("SELECT pg_advisory_xact_lock(hashtext('workflow.agent_number_series.ddl'));", connection, tx))
            await lockCmd.ExecuteNonQueryAsync(cancellationToken);
        await using (var cmd = new NpgsqlCommand(sql, connection, tx) { CommandTimeout = 60 })
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        await tx.CommitAsync(cancellationToken);
    }

    private static async Task LockAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, string seriesName, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("SELECT pg_advisory_xact_lock(hashtextextended(@Name, 0));", connection, transaction);
        cmd.Parameters.AddWithValue("@Name", seriesName);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task UpsertConfigAsync(
        NpgsqlConnection connection, NpgsqlTransaction transaction, string seriesName, AgentNumberSeriesConfig config,
        CancellationToken cancellationToken, bool onlyIfMissing = false)
    {
        var sql = onlyIfMissing
            ? """
              INSERT INTO workflow.agent_number_series (series_name, format, start_at, reset)
              VALUES (@Name, @Format, @Start, @Reset)
              ON CONFLICT (series_name) DO NOTHING
              """
            : """
              INSERT INTO workflow.agent_number_series (series_name, format, start_at, reset)
              VALUES (@Name, @Format, @Start, @Reset)
              ON CONFLICT (series_name) DO UPDATE
              SET format = EXCLUDED.format, start_at = EXCLUDED.start_at, reset = EXCLUDED.reset, modified_at_utc = now()
              """;
        await using var cmd = new NpgsqlCommand(sql, connection, transaction);
        cmd.Parameters.AddWithValue("@Name", seriesName);
        cmd.Parameters.AddWithValue("@Format", config.Format);
        cmd.Parameters.AddWithValue("@Start", config.StartAt);
        cmd.Parameters.AddWithValue("@Reset", config.Reset);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task<string?> ReadAllocationAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, string seriesName, string runId, string field, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            "SELECT number FROM workflow.agent_number_allocations WHERE run_id = @RunId AND field = @Field AND series_name = @Name", connection, transaction);
        cmd.Parameters.AddWithValue("@Name", seriesName);
        cmd.Parameters.AddWithValue("@RunId", runId);
        cmd.Parameters.AddWithValue("@Field", field);
        return await cmd.ExecuteScalarAsync(cancellationToken) as string;
    }

    private static async Task<(AgentNumberSeriesConfig Config, long? Last, string? ResetKey)> ReadSeriesAsync(
        NpgsqlConnection connection, NpgsqlTransaction transaction, string seriesName, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            "SELECT format, start_at, reset, last_number, last_reset_key FROM workflow.agent_number_series WHERE series_name = @Name",
            connection, transaction);
        cmd.Parameters.AddWithValue("@Name", seriesName);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            throw new InvalidOperationException($"Number series '{seriesName}' was not found.");
        return (
            new AgentNumberSeriesConfig(reader.GetString(0), reader.GetInt64(1), reader.GetString(2)),
            reader.IsDBNull(3) ? null : reader.GetInt64(3),
            reader.IsDBNull(4) ? null : reader.GetString(4));
    }
}
