namespace SaaSApp.ActivityLog.Application.Contracts;

public interface IActivityLogSchemaService
{
    Task ApplyBaseSchemaAsync(string connectionString, CancellationToken cancellationToken = default);

    /// <summary>
    /// Creates <c>activitylog."AuditOutbox"</c> (Audit &amp; Logs): the rows waiting to be copied to the customer's log
    /// database. Safe to run more than once.
    /// </summary>
    Task ApplyAuditOutboxSchemaAsync(string connectionString, CancellationToken cancellationToken = default);

    /// <summary>
    /// Adds the row-change triggers (users, roles, groups, permissions, workflows, repositories) that write to the
    /// outbox. Run after <see cref="ApplyAuditOutboxSchemaAsync"/>; only adds triggers that are missing.
    /// </summary>
    Task ApplyAuditTriggersAsync(string connectionString, CancellationToken cancellationToken = default);
}
