namespace SaaSApp.ActivityLog.Application.Contracts;

/// <summary>
/// A business event for Settings › Audit &amp; Logs, e.g. "Invoice sent for review", "Ticket approved",
/// "Export downloaded", "Connector failed".
/// </summary>
/// <param name="Category">users, access, workflow, data, sign_in, agent, connector, settings, billing, system.</param>
/// <param name="Action">Machine name, e.g. <c>ap.invoice_sent_for_review</c>.</param>
/// <param name="Title">The plain-language line shown in the list.</param>
/// <param name="Result">success | failed | review | denied.</param>
/// <param name="Severity">info | warning | error | critical.</param>
/// <param name="Changes">Optional list of <c>{ field, old, new }</c>.</param>
/// <param name="Context">Anything else shown in the details popup.</param>
public sealed record AuditRecord(
    string Category,
    string Action,
    string Title,
    string Result = "success",
    string Severity = "info",
    string? TargetType = null,
    string? TargetId = null,
    string? TargetName = null,
    string? Agent = null,
    Guid? RunId = null,
    object? Changes = null,
    object? Context = null);

/// <summary>Who did it. <see cref="Type"/> is user | agent | system | api_key | integration.</summary>
public sealed record AuditActor(
    string Type,
    string? Id = null,
    string? Name = null,
    string? Email = null,
    string? CorrelationId = null,
    string? IpAddress = null)
{
    public static readonly AuditActor System = new("system");
}

/// <summary>
/// Records business events (<c>audit.Record</c>). Returns at once: the row is written to the tenant's outbox in the
/// background, in batches. Does nothing while Audit &amp; Logs is switched off. Use
/// <c>AuditOutbox.AddAsync</c> instead when the record must be saved in the same transaction as the change.
/// </summary>
public interface IAuditRecorder
{
    /// <summary>For the current request's tenant and signed-in person.</summary>
    void Record(AuditRecord record);

    /// <summary>For a given tenant DB (background jobs).</summary>
    void Record(string tenantConnectionString, AuditRecord record, AuditActor actor);
}
