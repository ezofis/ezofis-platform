namespace SaaSApp.Workflow.Infrastructure.Options;

public sealed class WorkflowSlaOptions
{
    public const string SectionName = "WorkflowSla";

    /// <summary>
    /// Runs the SLA mail process (<c>WorkflowSlaBackgroundService</c>) in this API process. On by default,
    /// for every active tenant; only an explicit <c>WorkflowSla:Enabled=false</c> switches it off.
    /// </summary>
    public bool Enabled { get; set; } = true;

    /// <summary>Seconds between passes (minimum 15).</summary>
    public int IntervalSeconds { get; set; } = 60;

    /// <summary>Due SLA timers fired per tenant per pass; the rest wait for the next pass.</summary>
    public int TimerBatchSize { get; set; } = 200;

    /// <summary>
    /// Queued emails/SMS sent per tenant per pass. Tenants are handled one after another and SMTP takes
    /// about 1–2 s per mail, so keep this small enough that one tenant's backlog does not hold the pass.
    /// </summary>
    public int OutboxBatchSize { get; set; } = 30;

    /// <summary>Send attempts before an outbox message is marked failed.</summary>
    public int MaxSendAttempts { get; set; } = 5;

    /// <summary>
    /// Timers more than this many minutes past due are skipped (no email, SMS or escalation), so switching
    /// SLA on, or a long outage, does not notify about old tickets. 0 sends them however late.
    /// </summary>
    public int MaxLateMinutes { get; set; } = 60;
}
