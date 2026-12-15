namespace SaaSApp.ActivityLog.Application.Contracts;

public sealed record EventLogEntry(
    Guid Id,
    Guid TenantId,
    Guid? UserId,
    string? UserDisplayName,
    string? UserEmail,
    string EventTitle,
    string EventType,
    string Category,
    string Severity,
    string? IpAddress,
    string? HttpMethod,
    string? Path,
    int? StatusCode,
    string? CorrelationId,
    DateTime CreatedAtUtc);

public sealed record EventLogEntryDto(
    Guid Id,
    string EventTitle,
    string EventType,
    string? UserDisplayName,
    string? UserEmail,
    string Category,
    string Severity,
    string? IpAddress,
    DateTime CreatedAtUtc);

public sealed record ListEventLogsQuery(
    int Page = 1,
    int PageSize = 50,
    string? Category = null,
    string? Severity = null,
    string? UserEmail = null,
    DateTime? DateFrom = null,
    DateTime? DateTo = null,
    string? Search = null);

public interface IEventLogWriter
{
    void Enqueue(EventLogEntry entry, string connectionString);

    /// <summary>
    /// Queues an Event Log row that is built in the background (name lookups run there, not on the request).
    /// <paramref name="build"/> returns null to skip. With <paramref name="alsoToAuditOutbox"/> the row is also
    /// written to the Audit &amp; Logs outbox, in the same transaction.
    /// </summary>
    void Enqueue(string connectionString, Func<CancellationToken, Task<EventLogEntry?>> build, bool alsoToAuditOutbox);
}

public interface IEventLogQueryService
{
    Task<PagedResult<EventLogEntryDto>> ListAsync(
        Guid tenantId,
        ListEventLogsQuery query,
        CancellationToken cancellationToken = default);
}
