namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>Contract 4.4 (P2-C). Named number series generalising <c>WorkflowTicketNumberService</c>.</summary>
public interface IAgentNumberSeries
{
    /// <summary>
    /// The next number of the series, formatted. Idempotent per (<paramref name="runId"/>, <paramref name="field"/>): a retry returns the same
    /// number. Concurrent callers never get the same number. <paramref name="variant"/> adds a suffix such as <c>Q2</c>.
    /// </summary>
    Task<string> AllocateAsync(string seriesName, string runId, string field, string? variant = null, CancellationToken cancellationToken = default);
}
