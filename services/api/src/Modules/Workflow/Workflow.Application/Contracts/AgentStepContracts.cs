using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;
using SaaSApp.Workflow.Domain.Entities;

namespace SaaSApp.Workflow.Application.Contracts;

// Engine side of the generic Agent step (Phase 2, package P2-B). The run client, mapper and summary contracts live in IAgentRunClient.cs,
// IAgentOutputMapper.cs and IAgentTicketSummary.cs; this file holds the job/step/environment seams the engine itself uses.

/// <summary>Hangfire args of one Agent node run for one ticket. Mirrors <see cref="FtlAgentJobArgs"/> without the legacy mode.</summary>
public sealed record AgentJobArgs(
    Guid TenantId,
    Guid UserId,
    Guid WorkflowId,
    Guid InstanceId,
    string ActivityId,
    string? FormId = null,
    string? RepositoryId = null,
    /// <summary>First attempt number of this job (1 for a normal arrival).</summary>
    int Attempt = 1,
    /// <summary>
    /// Set when the ticket came back to a step it already went through: a unique marker added to the run's idempotency key, so this visit
    /// gets a new run instead of the first visit's stored answer. Null on a first visit (key unchanged). Hangfire retries of the job keep it.
    /// </summary>
    string? RunMarker = null);

public interface IAgentJobClient
{
    /// <summary>Queues the run and registers the progress row. Returns the Hangfire job id.</summary>
    Task<string> EnqueueAsync(AgentJobArgs args, CancellationToken cancellationToken = default);

    string? StatusUrl(string jobId);
}

/// <summary>A user asks for a new run of a node on a ticket (POST .../agent/rerun).</summary>
public sealed record AgentRerunRequest(
    Guid TenantId,
    Guid UserId,
    Guid WorkflowId,
    Guid InstanceId,
    string ActivityId,
    bool ConfirmMove = false,
    string? NodeNote = null,
    /// <summary>Attachment ids the user unticked in the re-run dialog: these are left out of the run's inputs. Null/empty = use all.</summary>
    IReadOnlyList<string>? ExcludeDocIds = null,
    /// <summary>Attachment ids flagged as added since the last run (the ones with a tick box). Used only to record which the user included.</summary>
    IReadOnlyList<string>? NewDocIds = null);

public sealed record AgentRerunMapping(
    IReadOnlyList<string> Written,
    IReadOnlyList<string> SkippedProtected,
    IReadOnlyList<AgentMapWarning> Warnings);

/// <summary>Body of the rerun endpoint (contracts/agent-builder/fixtures/responses/rerun.response.json).</summary>
public sealed record AgentRerunResult(
    string RunId,
    int Attempt,
    string Status,
    string? Outcome,
    bool Moved,
    AgentRerunMapping Mapping,
    AgentRunEnvelope Run);

/// <summary>One node's latest run on a ticket (body item of GET .../instances/{id}/agent-runs).</summary>
public sealed record AgentInstanceRun(
    string ActivityId,
    string? NodeName,
    int Attempt,
    DateTimeOffset CreatedAt,
    AgentRunEnvelope Run,
    /// <summary>Id of the agent version the run used (lets the ticket view fetch the output schema without a version lookup). Null when unknown.</summary>
    string? VersionId = null,
    /// <summary>The run's steps as plain sentences (P4-7 d); null for a row whose run record could not be read.</summary>
    IReadOnlyList<AgentRunNarrativeLine>? Narrative = null);

public interface IAgentStepService
{
    /// <summary>The whole node: inputs, run (with attempt+1 on transient failure), summary row, comment, mapping, route.</summary>
    Task ExecuteAsync(AgentJobArgs args, string hangfireJobId, CancellationToken cancellationToken = default);

    /// <summary>A new run on request. Writes the form (protected fields kept) and never moves the ticket unless <see cref="AgentRerunRequest.ConfirmMove"/> and the ticket is on the node.</summary>
    Task<AgentRerunResult> RerunAsync(AgentRerunRequest request, CancellationToken cancellationToken = default);

    /// <summary>Latest run per Agent node of one ticket (all nodes, or just <paramref name="activityId"/>).</summary>
    Task<IReadOnlyList<AgentInstanceRun>> ListInstanceRunsAsync(Guid workflowId, Guid instanceId, string? activityId, CancellationToken cancellationToken = default);

    /// <summary>Progress of the node's run while it is running (null when nothing of that node is running). Read-only; the summary row is not touched.</summary>
    Task<AgentLiveRun?> GetLiveRunAsync(Guid instanceId, string activityId, CancellationToken cancellationToken = default) =>
        Task.FromResult<AgentLiveRun?>(null);

    /// <summary>
    /// The inputs the node would send for this ticket, resolved exactly as a real run resolves them (attachments, field mappings, upstream steps), for a
    /// builder's test run. Read-only: nothing is written, nothing is moved. <paramref name="settingsOverride"/> (the node as edited, maybe not saved yet)
    /// replaces the stored node settings. Null when the ticket or the node is not found; throws <see cref="InvalidOperationException"/> with a reason
    /// when an input cannot be built (for example a missing upstream agent step).
    /// </summary>
    Task<System.Text.Json.JsonElement?> BuildTestInputsAsync(Guid tenantId, Guid workflowId, Guid instanceId, string activityId, AgentNodeSettings? settingsOverride, CancellationToken cancellationToken = default) =>
        Task.FromResult<System.Text.Json.JsonElement?>(null);
}

/// <summary>Everything the engine knows about one Agent step before it runs.</summary>
public sealed record AgentStepContext(
    WorkflowStep Step,
    IReadOnlyList<WorkflowStep> AllSteps,
    AgentNodeSettings Settings,
    string? NodeName,
    string? FormId,
    Guid? FormEntryId,
    string? RepositoryId);

/// <summary>One filled form field as the form note (<c>Form.md</c>) shows it to the agent.</summary>
public sealed record AgentFormAnswer(string Label, string Value);

/// <summary>
/// A ticket attachment as the engine sends it to the agents: the tenant blob path, not the bytes. A file in connected storage
/// (named by <see cref="RepositoryId"/> and <see cref="ItemId"/>) has no blob path the agents can read, so its bytes are sent.
/// </summary>
public sealed record AgentInputFile(
    Guid Id,
    string Name,
    string BlobPath,
    long? SizeBytes,
    string? ContentType,
    DateTime CreatedAtUtc,
    Guid? RepositoryId = null,
    Guid? ItemId = null);

/// <summary>
/// The ticket-side operations the engine needs. One narrow seam so the step logic is testable without a database;
/// the real implementation (<c>AgentStepEnvironment</c>) wraps the workflow repository, blob storage, mailbox sync and MediatR.
/// </summary>
public interface IAgentStepEnvironment
{
    /// <summary>The tenant is a sandbox workspace (catalog). Unknown is not a sandbox.</summary>
    Task<bool> IsSandboxAsync(Guid tenantId, CancellationToken cancellationToken) => Task.FromResult(false);

    Task<AgentStepContext?> LoadAsync(Guid workflowId, Guid instanceId, string activityId, string? formIdHint, CancellationToken cancellationToken);

    Task<IReadOnlyList<AgentInputFile>> ListFilesAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken);

    /// <summary>The file's bytes when it is at most <paramref name="maxBytes"/>; null when larger or unreadable.</summary>
    Task<byte[]?> TryReadSmallFileAsync(Guid tenantId, string blobPath, long maxBytes, CancellationToken cancellationToken);

    /// <summary>
    /// The bytes of a file kept in connected storage (Google Drive, OneDrive, GCP), which the agents cannot reach by blob path.
    /// Null when the file is in EZOFIS storage, is larger than <paramref name="maxBytes"/> or cannot be read.
    /// </summary>
    Task<byte[]?> TryReadConnectedFileAsync(Guid tenantId, AgentInputFile file, long maxBytes, CancellationToken cancellationToken) =>
        Task.FromResult<byte[]?>(null);

    /// <summary>Values for <c>ticket.subject|body|from|receivedAt</c> and <c>form.&lt;controlJsonId&gt;</c> sources; unknown or empty sources are absent.</summary>
    Task<IReadOnlyDictionary<string, string>> LoadTicketValuesAsync(AgentStepContext context, Guid instanceId, IReadOnlyCollection<string> sources, CancellationToken cancellationToken);

    /// <summary>
    /// The form answers a person filled in on the ticket (label + value, form order), for the form note (<c>inputs.formNote</c>).
    /// A table is one answer with a line per filled row. Empty, file, layout and calculated controls (and cells), and every control an agent step of the workflow writes, are left out.
    /// Empty when the ticket has no form entry.
    /// </summary>
    Task<IReadOnlyList<AgentFormAnswer>> LoadFormAnswersAsync(AgentStepContext context, Guid workflowId, CancellationToken cancellationToken) =>
        Task.FromResult<IReadOnlyList<AgentFormAnswer>>(Array.Empty<AgentFormAnswer>());

    /// <summary>False when the ticket has finished, was cancelled, or is no longer on this node (a late duplicate job must not move it again).</summary>
    Task<bool> IsTicketOnActivityAsync(Guid instanceId, string activityId, CancellationToken cancellationToken);

    Task<MoveToNextStepCommandResult> MoveAsync(MoveToNextStepCommand command, CancellationToken cancellationToken);

    /// <summary>A plain ticket comment (used when the node stops and nothing moves).</summary>
    Task AddCommentAsync(Guid workflowId, Guid instanceId, string comment, Guid createdBy, CancellationToken cancellationToken);

    /// <summary>The "AI Agent" author (the tenant's pilot user), or null to fall back to the job user.</summary>
    Task<Guid?> ResolveCommentAuthorAsync(Guid tenantId, CancellationToken cancellationToken);
}
