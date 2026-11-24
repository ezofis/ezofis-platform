namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// When a broken step is tried again by itself. An agent call (Classification, OCR) that breaks is retried after
/// 1 and 5 minutes, a failed FTP upload after 1, 5 and 15 minutes, and an email ticket that could not be started
/// after 1 and 5 minutes. When no try is left, the request waits with a Retry (or Reprocess) button in the Agent
/// Activity report. Errors that waiting cannot fix (wrong login, no permission, a bad folder or connection) are not
/// retried.
/// </summary>
public static class MjbRetry
{
    public static readonly TimeSpan[] AgentDelays = [TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(5)];

    public static readonly TimeSpan[] FtpDelays =
        [TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(15)];

    /// <summary>Email ticket jobs (Hangfire <c>AutomaticRetry</c>): 1 and 5 minutes.</summary>
    public const int EmailTicketAttempts = 2;

    private static readonly string[] PermanentMarks =
    [
        "authentication",
        "permission denied",
        "access denied",
        "no such file",
        "not configured",
        "is missing",
        "was not found",
        "not valid",
        "must be",
        "is required",
    ];

    /// <summary>True when the error will not go away by waiting, so a retry is pointless.</summary>
    public static bool IsPermanent(string? error) =>
        !string.IsNullOrWhiteSpace(error)
        && PermanentMarks.Any(mark => error.Contains(mark, StringComparison.OrdinalIgnoreCase));

    /// <summary>
    /// How long to wait before the next automatic try, or null when there is none: the error is permanent or
    /// <paramref name="attempt"/> (0 = the first run) already used every delay in <paramref name="delays"/>.
    /// </summary>
    public static TimeSpan? NextDelay(int attempt, string? error, IReadOnlyList<TimeSpan> delays) =>
        attempt < 0 || attempt >= delays.Count || IsPermanent(error) ? null : delays[attempt];
}
