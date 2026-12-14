namespace SaaSApp.Api.Services.AuditLog;

/// <summary>
/// Audit &amp; Logs: one log database per customer, shared by its App and Sandbox (section <c>AuditLogDatabase</c>).
/// Off by default: switch it on only after <c>scripts/2026-12-14_catalog_audit_log_database.sql</c> (catalog) and
/// <c>scripts/2026-12-14_audit_log_roles.sql</c> (each tenant DB server) have been run.
/// </summary>
public sealed class AuditLogDatabaseOptions
{
    public const string SectionName = "AuditLogDatabase";

    /// <summary>Create a log database for new tenants (background job after signup).</summary>
    public bool Enabled { get; set; }

    /// <summary>Once after each start, create the log database of every active tenant that has none yet.</summary>
    public bool BackfillOnStart { get; set; } = true;

    /// <summary>
    /// Copy the old Event Log of the live period (12 months App, 3 Sandbox) into each tenant's log database, once,
    /// in the background (<c>EventLogCopyService</c>).
    /// </summary>
    public bool CopyOldEventLogs { get; set; } = true;

    /// <summary>
    /// Login of <c>ezofis_log_writer</c> (the password from script 2026-12-14_audit_log_roles.sql; keep it in Key Vault).
    /// Empty: the worker uses the tenant connection's admin login, which is fine locally but not least privilege.
    /// </summary>
    public string? WriterUsername { get; set; }

    public string? WriterPassword { get; set; }

    /// <summary>
    /// Login of <c>ezofis_log_reader</c>, used by Settings › Audit &amp; Logs (keep the password in Key Vault). Empty: the tenant
    /// connection's admin login acting as <c>ezofis_log_reader</c> (read-only either way).
    /// </summary>
    public string? ReaderUsername { get; set; }

    public string? ReaderPassword { get; set; }

    /// <summary>How often the log worker copies each tenant's outbox to its log database.</summary>
    public int ShipIntervalSeconds { get; set; } = 2;

    /// <summary>Outbox rows copied per tenant per round.</summary>
    public int ShipBatchSize { get; set; } = 500;

    /// <summary>Shipped outbox rows are deleted after this many days.</summary>
    public int KeepShippedDays { get; set; } = 7;
}
