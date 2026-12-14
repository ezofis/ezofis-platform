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
}
