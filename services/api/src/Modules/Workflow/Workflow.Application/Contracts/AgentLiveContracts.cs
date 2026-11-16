namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>One line of a running Agent step's progress list (already a human label; the browser shows it as it is).</summary>
/// <param name="Kind">model_call | tool_call | validator | repair | current (the step in progress now, no duration yet).</param>
/// <param name="Label">English text, e.g. "Reading the specification", "Searching catalog for 'door operator'".</param>
/// <param name="Ms">Duration of the finished step in milliseconds; null for the current step.</param>
public sealed record AgentLiveStep(string Kind, string Label, int? Ms, DateTimeOffset? At);

/// <summary>The progress of one Agent node's run while it is running. <see cref="Steps"/> are the finished steps (oldest first) followed by one "current" line.</summary>
public sealed record AgentLiveRun(string RunId, string Status, DateTimeOffset? StartedAt, IReadOnlyList<AgentLiveStep> Steps);
