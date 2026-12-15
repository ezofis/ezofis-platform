using System.Collections.Concurrent;
using System.Threading.Channels;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.ActivityLog.Application.Contracts;

namespace SaaSApp.ActivityLog.Infrastructure.Services;

/// <summary>
/// One queued write for a tenant DB: an Event Log row built in the background (<see cref="Build"/>, optionally also
/// sent to the Audit &amp; Logs outbox) and/or a ready outbox row (<see cref="Outbox"/>).
/// </summary>
public sealed record AuditWorkItem(
    string ConnectionString,
    Func<CancellationToken, Task<EventLogEntry?>>? Build,
    bool BuildAlsoToOutbox,
    AuditOutboxRow? Outbox);

/// <summary>
/// In-memory queue between requests and <see cref="AuditWriteService"/>. Bounded at 10,000: when full, the oldest item
/// is dropped and counted, so a slow database can never use up memory or slow requests down.
/// </summary>
public sealed class AuditWriteQueue
{
    public const int Capacity = 10_000;

    private readonly Channel<AuditWorkItem> _channel;
    private long _dropped;

    public AuditWriteQueue()
    {
        _channel = Channel.CreateBounded<AuditWorkItem>(
            new BoundedChannelOptions(Capacity)
            {
                FullMode = BoundedChannelFullMode.DropOldest,
                SingleReader = true,
                SingleWriter = false
            },
            _ => Interlocked.Increment(ref _dropped));
    }

    /// <summary>Items dropped because the queue was full (since start).</summary>
    public long Dropped => Interlocked.Read(ref _dropped);

    public int Count => _channel.Reader.Count;

    public ChannelReader<AuditWorkItem> Reader => _channel.Reader;

    public void Enqueue(AuditWorkItem item) => _channel.Writer.TryWrite(item);

    private readonly ConcurrentDictionary<string, byte> _outboxWritten = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>Notes that this tenant DB has new Audit &amp; Logs outbox rows, so the log worker copies it next round.</summary>
    public void MarkOutboxWritten(string connectionString) => _outboxWritten.TryAdd(DatabaseKey(connectionString), 0);

    /// <summary>The tenant DBs (<see cref="DatabaseKey"/>) with new outbox rows since the last call.</summary>
    public IReadOnlyCollection<string> TakeOutboxWritten()
    {
        var keys = _outboxWritten.Keys.ToList();
        foreach (var key in keys)
            _outboxWritten.TryRemove(key, out _);
        return keys;
    }

    /// <summary>Host and database of a connection string, whatever its other options.</summary>
    public static string DatabaseKey(string connectionString)
    {
        try
        {
            var b = new NpgsqlConnectionStringBuilder(connectionString);
            return $"{b.Host}|{b.Port}|{b.Database}";
        }
        catch (ArgumentException)
        {
            return connectionString;
        }
    }
}

/// <summary>Event Log writes: the request only queues them (about 0 ms); <see cref="AuditWriteService"/> saves them.</summary>
public sealed class EventLogWriter : IEventLogWriter
{
    private readonly AuditWriteQueue _queue;

    public EventLogWriter(AuditWriteQueue queue) => _queue = queue;

    public void Enqueue(EventLogEntry entry, string connectionString) =>
        _queue.Enqueue(new AuditWorkItem(connectionString, _ => Task.FromResult<EventLogEntry?>(entry), false, null));

    public void Enqueue(string connectionString, Func<CancellationToken, Task<EventLogEntry?>> build, bool alsoToAuditOutbox) =>
        _queue.Enqueue(new AuditWorkItem(connectionString, build, alsoToAuditOutbox, null));
}

/// <summary>
/// Saves queued Event Log and outbox rows: up to 500 at a time, one connection and one transaction per tenant DB.
/// Replaces the old fire-and-forget <c>Task.Run</c> per event (which also re-ran the table DDL on every insert).
/// </summary>
public sealed class AuditWriteService : BackgroundService
{
    public const int BatchSize = 500;

    private static readonly TimeSpan BuildTimeout = TimeSpan.FromSeconds(10);

    private readonly AuditWriteQueue _queue;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<AuditWriteService> _logger;

    public AuditWriteService(AuditWriteQueue queue, IServiceScopeFactory scopeFactory, ILogger<AuditWriteService> logger)
    {
        _queue = queue;
        _scopeFactory = scopeFactory;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            while (await _queue.Reader.WaitToReadAsync(stoppingToken))
                await DrainOnceAsync(stoppingToken);
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Shutting down: save what is still queued (best effort, a few seconds at most).
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            try
            {
                while (_queue.Count > 0 && !cts.IsCancellationRequested)
                    await DrainOnceAsync(cts.Token);
            }
            catch
            {
                // ignore on shutdown
            }
        }
    }

    /// <summary>Saves up to <see cref="BatchSize"/> queued items. Returns how many items were taken.</summary>
    public async Task<int> DrainOnceAsync(CancellationToken cancellationToken)
    {
        var batch = new List<AuditWorkItem>(BatchSize);
        while (batch.Count < BatchSize && _queue.Reader.TryRead(out var item))
            batch.Add(item);

        foreach (var group in batch.GroupBy(i => i.ConnectionString, StringComparer.Ordinal))
        {
            var items = group.ToList();
            try
            {
                await WriteGroupAsync(group.Key, items, cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Failed to write {Count} event log / audit rows", items.Count);
            }
        }

        return batch.Count;
    }

    private async Task WriteGroupAsync(string connectionString, List<AuditWorkItem> items, CancellationToken cancellationToken)
    {
        var eventLogs = new List<EventLogEntry>();
        var outbox = new List<AuditOutboxRow>();

        foreach (var item in items)
        {
            if (item.Build is not null)
            {
                EventLogEntry? entry = null;
                try
                {
                    using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                    cts.CancelAfter(BuildTimeout);
                    entry = await item.Build(cts.Token);
                }
                catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
                {
                    _logger.LogWarning(ex, "Event log row could not be built");
                }

                if (entry is not null)
                {
                    eventLogs.Add(entry);
                    if (item.BuildAlsoToOutbox)
                        outbox.Add(AuditOutbox.FromEventLog(entry));
                }
            }

            if (item.Outbox is not null)
                outbox.Add(item.Outbox);
        }

        if (eventLogs.Count == 0 && outbox.Count == 0)
            return;

        try
        {
            await SaveAsync(connectionString, eventLogs, outbox, cancellationToken);
            if (outbox.Count > 0)
                _queue.MarkOutboxWritten(connectionString);
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            // A tenant DB whose activitylog tables are not made yet: make them once, then retry.
            await using (var scope = _scopeFactory.CreateAsyncScope())
            {
                var schema = scope.ServiceProvider.GetRequiredService<IActivityLogSchemaService>();
                await schema.ApplyBaseSchemaAsync(connectionString, cancellationToken);
                if (outbox.Count > 0)
                    await schema.ApplyAuditOutboxSchemaAsync(connectionString, cancellationToken);
            }

            await SaveAsync(connectionString, eventLogs, outbox, cancellationToken);
            if (outbox.Count > 0)
                _queue.MarkOutboxWritten(connectionString);
        }
    }

    private static async Task SaveAsync(
        string connectionString,
        List<EventLogEntry> eventLogs,
        List<AuditOutboxRow> outbox,
        CancellationToken cancellationToken)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

        if (eventLogs.Count > 0)
            await EventLogInsertService.InsertManyAsync(connection, transaction, eventLogs, cancellationToken);
        if (outbox.Count > 0)
            await AuditOutbox.AddManyAsync(connection, transaction, outbox, cancellationToken);

        await transaction.CommitAsync(cancellationToken);
    }
}

/// <summary>Inserts rows into <c>activitylog."EventLogs"</c> (the table the current Event Log page reads).</summary>
public sealed class EventLogInsertService
{
    public async Task InsertAsync(EventLogEntry entry, string connectionString, CancellationToken cancellationToken)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await InsertManyAsync(connection, null, [entry], cancellationToken);
    }

    /// <summary>One INSERT for all rows. The table is made by the activitylog schema script, not here.</summary>
    public static async Task InsertManyAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction? transaction,
        IReadOnlyList<EventLogEntry> entries,
        CancellationToken cancellationToken)
    {
        const string sql = """
            INSERT INTO activitylog."EventLogs" (
                "Id", "TenantId", "UserId", "UserDisplayName", "UserEmail",
                "EventTitle", "EventType", "Category", "Severity",
                "IpAddress", "HttpMethod", "Path", "StatusCode", "CorrelationId", "CreatedAtUtc")
            SELECT * FROM unnest(
                @ids, @tenantIds, @userIds, @names, @emails,
                @titles, @types, @categories, @severities,
                @ips, @methods, @paths, @statuses, @correlations, @times)
            ON CONFLICT ("Id") DO NOTHING
            """;

        await using var command = new NpgsqlCommand(sql, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter<Guid[]>("ids", entries.Select(e => e.Id).ToArray()));
        command.Parameters.Add(new NpgsqlParameter<Guid[]>("tenantIds", entries.Select(e => e.TenantId).ToArray()));
        command.Parameters.Add(new NpgsqlParameter<Guid?[]>("userIds", entries.Select(e => e.UserId).ToArray()));
        AddText(command, "names", entries.Select(e => Cut(e.UserDisplayName, 256)));
        AddText(command, "emails", entries.Select(e => Cut(e.UserEmail, 256)));
        AddText(command, "titles", entries.Select(e => Cut(e.EventTitle, 512)));
        AddText(command, "types", entries.Select(e => Cut(e.EventType, 128)));
        AddText(command, "categories", entries.Select(e => Cut(e.Category, 64)));
        AddText(command, "severities", entries.Select(e => Cut(e.Severity, 32)));
        AddText(command, "ips", entries.Select(e => Cut(e.IpAddress, 64)));
        AddText(command, "methods", entries.Select(e => Cut(e.HttpMethod, 10)));
        AddText(command, "paths", entries.Select(e => Cut(e.Path, 512)));
        command.Parameters.Add(new NpgsqlParameter<int?[]>("statuses", entries.Select(e => e.StatusCode).ToArray()));
        AddText(command, "correlations", entries.Select(e => Cut(e.CorrelationId, 64)));
        command.Parameters.Add(new NpgsqlParameter<DateTime[]>(
            "times", entries.Select(e => DateTime.SpecifyKind(e.CreatedAtUtc, DateTimeKind.Utc)).ToArray())
        {
            NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.TimestampTz
        });

        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static void AddText(NpgsqlCommand command, string name, IEnumerable<string?> values) =>
        command.Parameters.Add(new NpgsqlParameter<string?[]>(name, values.ToArray())
        {
            NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.Varchar
        });

    private static string? Cut(string? value, int max) =>
        value is null || value.Length <= max ? value : value[..max];
}
