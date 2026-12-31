using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>The node could not route the ticket (failure policy "stop", or no usable failure route). The ticket stays on the step; a comment says why.</summary>
public sealed class AgentStepStoppedException : InvalidOperationException
{
    public AgentStepStoppedException(string message) : base(message)
    {
    }
}

/// <summary>
/// The generic Agent step pipeline (Phase 2). One run of one node on one ticket:
/// resolve node settings -> build inputs (tenant blob paths, base64 only for small files, fields, upstream steps) -> start an async run with the
/// idempotency key <c>instance:activity:attempt</c> -> poll -> attempt+1 once after a transient failure -> summary row -> mapper -> comment from
/// the template -> route by rule id (outcome -> rule id -> ProceedAction label as <c>Review</c>) via <see cref="MoveToNextStepCommand"/>.
/// Replaces the legacy "first attachment .eml" input: attachments, fields and upstream steps come from the node settings.
/// Does not touch the FTL / AP agent pipelines.
/// </summary>
public sealed class AgentStepService : IAgentStepService
{
    public const string AuthorName = "AI Agent";
    /// <summary>A re-run is waited for at least this long: large documents take longer than the node's usual limit.</summary>
    private const int RerunMinWaitSec = 900;
    private const string AgentLabel = "Agent";
    private static readonly HashSet<string> ReservedInputKeys = new(StringComparer.OrdinalIgnoreCase) { "files", "steps" };

    private readonly IAgentStepEnvironment _env;
    private readonly IAgentRunClient _runs;
    private readonly IApAgentJobProgressService _progress;
    private readonly AgentEngineOptions _options;
    private readonly ILogger<AgentStepService> _logger;
    private readonly IAgentOutputMapper? _mapper;
    private readonly IAgentTicketSummaryWriter? _summaryWriter;
    private readonly IAgentTicketSummaryReader? _summaryReader;
    private readonly IAgentApResultWriter? _apResult;
    private readonly IDataTableService? _tables;
    private readonly TimeProvider _time;

    public AgentStepService(
        IAgentStepEnvironment env,
        IAgentRunClient runs,
        IApAgentJobProgressService progress,
        IOptions<AgentEngineOptions> options,
        ILogger<AgentStepService> logger,
        IAgentOutputMapper? mapper = null,
        IAgentTicketSummaryWriter? summaryWriter = null,
        IAgentTicketSummaryReader? summaryReader = null,
        TimeProvider? time = null,
        IAgentApResultWriter? apResult = null,
        IDataTableService? tables = null)
    {
        _env = env;
        _runs = runs;
        _progress = progress;
        _options = options.Value;
        _logger = logger;
        _mapper = mapper;
        _summaryWriter = summaryWriter;
        _summaryReader = summaryReader;
        _time = time ?? TimeProvider.System;
        _apResult = apResult;
        _tables = tables;
    }

    // ------------------------------------------------------------------ first run (Hangfire job)

    public async Task ExecuteAsync(AgentJobArgs args, string hangfireJobId, CancellationToken cancellationToken = default)
    {
        var ctx = await _env.LoadAsync(args.WorkflowId, args.InstanceId, args.ActivityId, args.FormId, cancellationToken)
            ?? throw new InvalidOperationException($"Agent step {args.ActivityId} was not found on workflow {args.WorkflowId:D}.");
        if (!AgentStepDetector.IsAgentStep(ctx.Step))
            throw new InvalidOperationException($"Step {args.ActivityId} is not an Agent step.");

        // A late duplicate job (same step queued twice) must not run or move the ticket again.
        if (!await _env.IsTicketOnActivityAsync(args.InstanceId, args.ActivityId, cancellationToken))
        {
            _logger.LogInformation("Agent step {ActivityId} on instance {InstanceId}: ticket is no longer on this step; job {JobId} does nothing.",
                args.ActivityId, args.InstanceId, hangfireJobId);
            return;
        }

        await ReportAsync(hangfireJobId, "PROCESSING", $"{AgentLabel} running", 10, cancellationToken);
        var run = await RunAsync(ctx, args.TenantId, args.WorkflowId, args.InstanceId, args.ActivityId, args.Attempt, hangfireJobId, "workflow", args.RunMarker, null, null, cancellationToken);
        await ReportAsync(hangfireJobId, "PROCESSING", $"{AgentLabel} finished, routing the ticket", 80, cancellationToken);

        var finish = await FinishAsync(ctx, args.TenantId, args.UserId, args.WorkflowId, args.InstanceId, args.ActivityId, run.Envelope, isRerun: false, cancellationToken, run.Retried);
        if (finish.StopReason != null)
            throw new AgentStepStoppedException(finish.StopReason);
    }

    // ------------------------------------------------------------------ rerun (user, no job)

    public async Task<AgentRerunResult> RerunAsync(AgentRerunRequest request, CancellationToken cancellationToken = default)
    {
        var ctx = await _env.LoadAsync(request.WorkflowId, request.InstanceId, request.ActivityId, null, cancellationToken)
            ?? throw new KeyNotFoundException($"Agent step {request.ActivityId} was not found on workflow {request.WorkflowId:D}.");
        if (!AgentStepDetector.IsAgentStep(ctx.Step))
            throw new InvalidOperationException($"Step {request.ActivityId} is not an Agent step.");

        // Reruns are attempt 2+ by convention; the key carries a unique marker so each click is a new run, never the stored one.
        var keyPrefix = Guid.NewGuid().ToString("N"); // the re-run's unique marker; AgentRunKeys builds a valid key from it (the old instance:activity:rerun-guid:attempt was up to 102 characters and got a 422)
        var run = await RunAsync(ctx, request.TenantId, request.WorkflowId, request.InstanceId, request.ActivityId, 2, null, "rerun", keyPrefix, request.NodeNote, request.ExcludeDocIds, cancellationToken, RerunMinWaitSec);
        var env = run.Envelope;
        await RecordIncludedDocumentsAsync(request, cancellationToken);

        var onNode = await _env.IsTicketOnActivityAsync(request.InstanceId, request.ActivityId, cancellationToken);
        if (request.ConfirmMove && onNode)
        {
            var finish = await FinishAsync(ctx, request.TenantId, request.UserId, request.WorkflowId, request.InstanceId, request.ActivityId, env, isRerun: true, cancellationToken, run.Retried);
            return new AgentRerunResult(env.RunId, run.Attempt, env.Status, env.Outcome, finish.Moved, finish.Mapping, env);
        }

        await UpsertSummaryAsync(ctx, request.WorkflowId, request.InstanceId, request.ActivityId, env, cancellationToken);
        // The AP screens read status, score and insight from the newest AP result row, so a re-run that does not move saves one too.
        await TrySaveApResultAsync(ctx, request.TenantId, request.WorkflowId, request.InstanceId, request.UserId, env, cancellationToken);
        var mapping = new AgentRerunMapping(Array.Empty<string>(), Array.Empty<string>(), Array.Empty<AgentMapWarning>());
        if (env.Status == AgentRunStatuses.Succeeded && env.Output is { } output && ctx.Settings.Form != null && _mapper != null)
        {
            var written = await _mapper.WriteAsync(MapRequest(ctx, request.WorkflowId, request.InstanceId, request.ActivityId, env, output, isRerun: true), cancellationToken);
            mapping = new AgentRerunMapping(written.Written, written.SkippedProtected, written.Warnings);
        }

        return new AgentRerunResult(env.RunId, run.Attempt, env.Status, env.Outcome, Moved: false, mapping, env);
    }

    /// <summary>Records in the ticket history which newly-added documents the user chose to include in this re-run, so there is a trace of who included what. Best-effort: a failure here never fails the re-run.</summary>
    private async Task RecordIncludedDocumentsAsync(AgentRerunRequest request, CancellationToken cancellationToken)
    {
        if (request.NewDocIds is not { Count: > 0 } newIds)
            return;
        var excluded = (request.ExcludeDocIds ?? Array.Empty<string>())
            .Where(id => !string.IsNullOrWhiteSpace(id)).Select(id => id.Trim())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var includedIds = newIds
            .Where(id => !string.IsNullOrWhiteSpace(id)).Select(id => id.Trim())
            .Where(id => !excluded.Contains(id))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (includedIds.Count == 0)
            return;

        try
        {
            var all = await _env.ListFilesAsync(request.WorkflowId, request.InstanceId, cancellationToken);
            var names = all
                .Where(f => includedIds.Contains(f.Id.ToString("D")))
                .Select(f => f.Name)
                .Where(n => !string.IsNullOrWhiteSpace(n))
                .ToList();
            if (names.Count == 0)
                return;
            var comment = $"Re-ran this step and included newly added document(s): {string.Join(", ", names)}.";
            await _env.AddCommentAsync(request.WorkflowId, request.InstanceId, comment, request.UserId, cancellationToken);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Could not record included documents for the re-run of {ActivityId} on {InstanceId}.", request.ActivityId, request.InstanceId);
        }
    }

    // ------------------------------------------------------------------ instance runs (ticket view)

    public async Task<IReadOnlyList<AgentInstanceRun>> ListInstanceRunsAsync(Guid workflowId, Guid instanceId, string? activityId, CancellationToken cancellationToken = default)
    {
        if (_summaryReader == null)
            return Array.Empty<AgentInstanceRun>();
        var rows = await _summaryReader.ListForInstanceAsync(instanceId, cancellationToken);
        var wanted = rows
            .Where(r => r.WorkflowId == workflowId || r.WorkflowId == Guid.Empty)
            .Where(r => string.IsNullOrWhiteSpace(activityId) || string.Equals(r.ActivityId, activityId.Trim(), StringComparison.OrdinalIgnoreCase))
            .ToList();
        var fetched = await Task.WhenAll(wanted.Select(async r =>
        {
            var stored = r.RunId == Guid.Empty ? null : await _runs.GetStoredAsync(r.RunId.ToString("D"), cancellationToken);
            // A row whose run record cannot be fetched is never dropped: the ticket shows it from the row itself (status, outcome, agent) with a note.
            return (Row: r, Env: stored?.Envelope ?? FromSummaryRow(r), Stored: stored);
        }));

        // Attempt is not stored on the summary row (contract 4.5); it comes from the run record, 1 when the record does not say.
        return fetched
            .Select(x => new AgentInstanceRun(x.Row.ActivityId, x.Row.NodeName, x.Stored?.Attempt ?? 1, x.Row.UpdatedAt, x.Env, x.Stored?.AgentVersionId, x.Stored?.Narrative))
            .OrderBy(x => x.CreatedAt)
            .ToList();
    }

    public Task<AgentLiveRun?> GetLiveRunAsync(Guid instanceId, string activityId, CancellationToken cancellationToken = default) =>
        _runs.GetLiveAsync(instanceId, activityId, cancellationToken);

    public async Task<JsonElement?> BuildTestInputsAsync(Guid tenantId, Guid workflowId, Guid instanceId, string activityId, AgentNodeSettings? settingsOverride, CancellationToken cancellationToken = default)
    {
        var ctx = await _env.LoadAsync(workflowId, instanceId, activityId, null, cancellationToken);
        if (ctx == null)
            return null;
        if (settingsOverride != null)
            ctx = ctx with { Settings = settingsOverride };
        try
        {
            return await BuildInputsAsync(ctx, tenantId, workflowId, instanceId, null, cancellationToken);
        }
        catch (AgentInputException ex)
        {
            throw new InvalidOperationException(ex.Message, ex);
        }
    }

    // ------------------------------------------------------------------ the run (inputs, start, poll, attempt+1)

    /// <param name="Retried">The errors of the attempts that were run again by themselves (temporary failures), in order.</param>
    internal sealed record RunOutcome(AgentRunEnvelope Envelope, int Attempt, IReadOnlyList<string>? Retried = null);

    private async Task<RunOutcome> RunAsync(
        AgentStepContext ctx,
        Guid tenantId,
        Guid workflowId,
        Guid instanceId,
        string activityId,
        int firstAttempt,
        string? correlationId,
        string sourceKind,
        string? keyPrefix,
        string? nodeNoteOverride,
        IReadOnlyList<string>? excludeDocIds,
        CancellationToken cancellationToken,
        int minWaitSec = 5)
    {
        var settings = ctx.Settings;
        if (string.IsNullOrWhiteSpace(settings.AgentSlug))
            return new RunOutcome(Failed(settings, "bad_config: the node has no agent selected."), firstAttempt);

        JsonElement inputs;
        try
        {
            inputs = await BuildInputsAsync(ctx, tenantId, workflowId, instanceId, excludeDocIds, cancellationToken);
        }
        catch (AgentInputException ex)
        {
            return new RunOutcome(Failed(settings, $"bad_input: {ex.Message}"), firstAttempt);
        }

        var timeout = TimeSpan.FromSeconds(Math.Clamp(settings.TimeoutSec ?? _options.PollTimeoutSec, minWaitSec, 3600));
        var attempt = firstAttempt;
        var retried = new List<string>();
        var transientLimit = _options.TransientRetryEnabled ? _options.TransientMaxAttempts : 1;
        while (true)
        {
            AgentRunEnvelope env;
            try
            {
                var start = await _runs.StartAsync(new AgentRunRequest
                {
                    AgentSlug = settings.AgentSlug,
                    Version = string.Equals(settings.VersionPolicy, AgentVersionPolicies.Pinned, StringComparison.OrdinalIgnoreCase) ? settings.PinnedVersion : null,
                    Inputs = inputs,
                    IdempotencyKey = AgentRunKeys.IdempotencyKey(instanceId, activityId, attempt, keyPrefix),
                    CorrelationId = correlationId,
                    WorkflowId = workflowId,
                    InstanceId = instanceId,
                    ActivityId = activityId,
                    Attempt = attempt,
                    NodeNote = string.IsNullOrWhiteSpace(nodeNoteOverride) ? settings.Inputs?.NodeNote : nodeNoteOverride,
                    Ocr = AgentOcrModes.IsOff(settings.Inputs?.Ocr) ? AgentOcrModes.Off : AgentOcrModes.Auto,
                    ValidatorSeverity = settings.ValidatorOverrides is { Count: > 0 } v ? v : null,
                    RecordSources = settings.RecordSources is { Count: > 0 } rs ? rs : null,
                    SourceKind = sourceKind,
                }, cancellationToken);

                env = await _runs.WaitAsync(start.RunId, timeout, cancellationToken);
                if (!AgentRunStatuses.IsFinished(env.Status))
                    env = env with { Status = AgentRunStatuses.Failed, Outcome = null, Output = null, Error = $"timeout: the agent did not finish within {(int)timeout.TotalSeconds} seconds." };
            }
            catch (AgentRunClientException ex)
            {
                env = Failed(settings, ex.AsRunError());
            }

            if (env.Status == AgentRunStatuses.Failed && AgentFailure.ShouldRetry(settings, attempt, firstAttempt, env.Error, transientLimit))
            {
                var transient = AgentFailure.IsTransient(env.Error);
                _logger.LogWarning("Agent run for instance {InstanceId} activity {ActivityId} failed on attempt {Attempt} ({Error}); starting attempt {Next}.",
                    instanceId, activityId, attempt, env.Error, attempt + 1);
                if (transient)
                {
                    // Give the shortage time to pass (a retry at once meets the same full database), then make sure the step is still ours:
                    // a ticket that moved on or was re-run meanwhile is never run a second time.
                    await Task.Delay(AgentFailure.WaitBeforeRetry(retried.Count + 1, _options.TransientWaitSeconds), _time, cancellationToken);
                    if (sourceKind == "workflow" && !await _env.IsTicketOnActivityAsync(instanceId, activityId, cancellationToken))
                        return new RunOutcome(env, attempt, retried);
                    retried.Add(env.Error ?? string.Empty);
                }

                attempt++;
                continue;
            }

            return new RunOutcome(env, attempt, retried);
        }
    }

    /// <summary>The run as far as the summary row knows it, for a row whose run record is not available (never started, or no longer readable).</summary>
    internal static AgentRunEnvelope FromSummaryRow(AgentTicketSummaryRow r)
    {
        var noRecord = r.RunId == Guid.Empty;
        // A Prompt agent or Classification step has no run record by design: its summary row is the whole result.
        if (noRecord && (string.Equals(r.AgentSlug, WorkflowPromptAgentStepService.SummarySlug, StringComparison.OrdinalIgnoreCase)
            || string.Equals(r.AgentSlug, WorkflowClassificationStepService.SummarySlug, StringComparison.OrdinalIgnoreCase)))
        {
            var failed = string.Equals(r.Status, AgentRunStatuses.Failed, StringComparison.OrdinalIgnoreCase);
            return new AgentRunEnvelope
            {
                RunId = string.Empty,
                Agent = r.AgentSlug,
                AgentVersion = r.AgentVersion,
                Status = r.Status,
                Outcome = r.Outcome,
                Insight = r.Insight,
                Summary = r.Insight,
                Error = failed ? r.Insight : null,
            };
        }

        const string Note = "The run record is not available, so only the summary is shown.";
        return new AgentRunEnvelope
        {
            RunId = noRecord ? string.Empty : r.RunId.ToString("D"),
            Agent = r.AgentSlug,
            AgentVersion = r.AgentVersion,
            Status = r.Status,
            Outcome = r.Outcome,
            Insight = r.Insight,
            Error = string.Equals(r.Status, AgentRunStatuses.Failed, StringComparison.OrdinalIgnoreCase)
                ? (noRecord ? "run_not_started: the agent could not be started or its result could not be read. Re-run the node to try again." : "run_record_unavailable: " + Note)
                : null,
            Warnings = new List<AgentRunWarning> { new() { Level = "warn", Msg = Note, Path = string.Empty } },
        };
    }

    private static AgentRunEnvelope Failed(AgentNodeSettings settings, string error) => new()
    {
        RunId = Guid.Empty.ToString("D"),
        Agent = settings.AgentSlug,
        Status = AgentRunStatuses.Failed,
        Error = error,
    };

    // ------------------------------------------------------------------ routing, mapping, comment, move

    internal sealed record FinishResult(bool Moved, string? StopReason, AgentRerunMapping Mapping);

    private async Task<FinishResult> FinishAsync(
        AgentStepContext ctx,
        Guid tenantId,
        Guid userId,
        Guid workflowId,
        Guid instanceId,
        string activityId,
        AgentRunEnvelope env,
        bool isRerun,
        CancellationToken cancellationToken,
        IReadOnlyList<string>? retried = null)
    {
        // Order (integration notes): summary row, mapper, comment, move. Review/failed runs write no form values, but still get a summary row.
        await UpsertSummaryAsync(ctx, workflowId, instanceId, activityId, env, cancellationToken);
        await TrySaveApResultAsync(ctx, tenantId, workflowId, instanceId, userId, env, cancellationToken);

        var decision = AgentOutcomeRouter.Resolve(ctx.Settings, ctx.Step, ctx.AllSteps, env);
        AgentMapResult? map = null;
        if (decision.Decision == AgentDecision.Route && env.Status == AgentRunStatuses.Succeeded
            && env.Output is { } output && ctx.Settings.Form != null && _mapper != null)
        {
            try
            {
                map = await _mapper.BuildAsync(MapRequest(ctx, workflowId, instanceId, activityId, env, output, isRerun), cancellationToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogError(ex, "Agent output mapping failed for instance {InstanceId} activity {ActivityId}.", instanceId, activityId);
                decision = AgentOutcomeRouter.FailurePolicyRoute(
                    ctx.Settings, ctx.Step, ctx.AllSteps, WorkflowStepActionsHelper.ParseActions(ctx.Step.ActionsJson),
                    $"The result could not be written to the form ({ex.Message}).");
            }
        }

        // A value the form cannot hold (select option not on the list) is a human's call: send the ticket to review, not along the agent's route.
        if (decision.Decision == AgentDecision.Route && !decision.ViaFailurePolicy && map is { Warnings.Count: > 0 }
            && map.Warnings.FirstOrDefault(w => AgentMapCodes.CodeOf(w) == AgentMapCodes.InvalidOption) is { } invalid)
        {
            var review = AgentOutcomeRouter.FailurePolicyRoute(
                ctx.Settings, ctx.Step, ctx.AllSteps, WorkflowStepActionsHelper.ParseActions(ctx.Step.ActionsJson),
                $"The agent's value for {invalid.Path} is not an option of the form field.");
            if (review.Decision == AgentDecision.Route)
                decision = review;
        }

        var comment = BuildComment(ctx.Settings, env, decision, map, AgentFailure.RetryNote(retried ?? Array.Empty<string>(), _options.TransientMaxAttempts));
        var author = await _env.ResolveCommentAuthorAsync(tenantId, cancellationToken);
        var mapping = new AgentRerunMapping(
            map?.FormDataFields.Keys.ToList() ?? new List<string>(),
            map?.SkippedProtected ?? Array.Empty<string>(),
            map?.Warnings ?? Array.Empty<AgentMapWarning>());

        if (decision.Decision == AgentDecision.Stop)
        {
            await _env.AddCommentAsync(workflowId, instanceId, comment + "\nThe ticket stays on this step.", author ?? userId, cancellationToken);
            return new FinishResult(false, decision.Reason, mapping);
        }

        // Last look before moving: a duplicate job that raced this one must not move the ticket a second time.
        if (!await _env.IsTicketOnActivityAsync(instanceId, activityId, cancellationToken))
        {
            _logger.LogInformation("Agent step {ActivityId}: instance {InstanceId} already left this step; not moving it again.", activityId, instanceId);
            return new FinishResult(false, null, mapping);
        }

        // Table rows are saved only for a run that passed and routes as the agent decided.
        if (env.Status == AgentRunStatuses.Succeeded && !decision.ViaFailurePolicy)
            comment += await ApplyTableChangesAsync(tenantId, ctx.Settings, env, cancellationToken);

        var moved = await _env.MoveAsync(
            new MoveToNextStepCommand(
                instanceId,
                activityId,
                Review: decision.Review,
                Comments: comment,
                ActivityUserId: userId,
                CommentCreatedBy: author,
                CommentAuthorName: AuthorName,
                FormId: ctx.FormId,
                FormEntryId: ctx.FormEntryId,
                FormDataFields: map?.FormDataFields,
                FormLineItemsJson: map?.FormLineItemsJson,
                // The whole ticket form (earlier steps' values + this node's), so the mailbox snapshot of the move keeps them.
                SubmittedFormDataJson: map?.MailboxFormDataJson,
                TargetActivityId: decision.TargetActivityId,
                // The AP result comment (e.g. "ap-invoice: MATCHED. ...") looks like a v5 rule echo and would be dropped; keep it.
                KeepComment: ctx.Settings.ApResult is { Enabled: true }),
            cancellationToken);
        if (!moved.Success)
            throw new InvalidOperationException(moved.Message ?? "Agent move-next failed.");

        _logger.LogInformation("Agent step {ActivityId} moved instance {InstanceId} with review {Review} to {Next} (rule {RuleId}).",
            activityId, instanceId, decision.Review, moved.NextStepName, decision.RuleId);
        return new FinishResult(true, null, mapping);
    }

    /// <summary>Saves the rows the run asked to add or update; the returned lines go on the ticket's comment. Never stops the move.</summary>
    private async Task<string> ApplyTableChangesAsync(Guid tenantId, AgentNodeSettings settings, AgentRunEnvelope env, CancellationToken cancellationToken)
    {
        if (_tables is null || env.TableChanges is not { Count: > 0 } changes)
            return string.Empty;
        try
        {
            var mayAddTo = await SandboxMastersAsync(tenantId, settings, cancellationToken);
            var results = await _tables.ApplyAgentChangesAsync(tenantId, env.Agent, env.RunId, changes, mayAddTo, cancellationToken);
            return string.Concat(results.Select(r => r.Applied
                ? $"\nTable {r.TableName}: {(r.Action == "add" ? "added" : "updated")} {r.KeyValue}."
                : $"\nTable {r.TableName}: {r.KeyValue} was not saved. {r.Reason}"));
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogError(ex, "Agent run {RunId}: table changes could not be saved.", env.RunId);
            return "\nThe table changes could not be saved.";
        }
    }

    /// <summary>
    /// In a sandbox, the tables this step reads as its masters: the agent may add an entry it did not find (a missing PO) without being allowed
    /// as a writer. Nothing in any other workspace.
    /// </summary>
    private async Task<IReadOnlySet<Guid>?> SandboxMastersAsync(Guid tenantId, AgentNodeSettings settings, CancellationToken cancellationToken)
    {
        var masters = new HashSet<Guid>();
        foreach (var source in settings.RecordSources?.Values ?? Enumerable.Empty<string>())
            if (SlaDataTable.TryParse(source, out var tableId))
                masters.Add(tableId);
        return masters.Count > 0 && await _env.IsSandboxAsync(tenantId, cancellationToken) ? masters : null;
    }

    /// <summary>
    /// Node setting <c>apResult</c> on: the AP-shaped part of a succeeded run's output becomes the ticket's AP result row, so the AP screens
    /// show it; with <c>apResult.fileDocument</c> the ticket's document is also filed with it (metadata + folder), as the AP agent does.
    /// Best effort, like the summary row: a missing path or a failed write is logged and never changes the route or stops the move.
    /// </summary>
    private async Task TrySaveApResultAsync(AgentStepContext ctx, Guid tenantId, Guid workflowId, Guid instanceId, Guid userId, AgentRunEnvelope env, CancellationToken cancellationToken)
    {
        if (_apResult == null || ctx.Settings.ApResult is not { Enabled: true } setting
            || env.Status != AgentRunStatuses.Succeeded || env.Output is not { } output)
            return;
        var response = SelectPath(output, setting.Path);
        if (response is not { ValueKind: JsonValueKind.Object } value)
        {
            _logger.LogWarning("Agent step {ActivityId}: apResult path {Path} is not an object in the run output; no AP result row for instance {InstanceId}.",
                ctx.Step.ActivityId, setting.Path, instanceId);
            return;
        }

        var row = new AgentApResultRow(
            workflowId, instanceId, ctx.Step, userId, value.GetRawText(),
            Guid.TryParse(ctx.RepositoryId, out var repositoryId) ? repositoryId : null, ctx.FormId, ctx.FormEntryId, tenantId);
        try
        {
            await _apResult.SaveAsync(row, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Agent step {ActivityId}: the AP result row could not be saved for instance {InstanceId}.", ctx.Step.ActivityId, instanceId);
        }

        if (!setting.FileDocument)
            return;
        try
        {
            if (!await _apResult.FileDocumentAsync(row, cancellationToken))
                _logger.LogInformation("Agent step {ActivityId}: instance {InstanceId} has no archived document to file.", ctx.Step.ActivityId, instanceId);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Agent step {ActivityId}: the document could not be filed for instance {InstanceId}.", ctx.Step.ActivityId, instanceId);
        }
    }

    /// <summary>The value at a dotted path (<c>a.b</c>) of an object; the whole value for an empty path; null when a part is missing.</summary>
    internal static JsonElement? SelectPath(JsonElement root, string? path)
    {
        var current = root;
        foreach (var part in (path ?? string.Empty).Split('.', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (current.ValueKind != JsonValueKind.Object || !current.TryGetProperty(part, out var next))
                return null;
            current = next;
        }

        return current;
    }

    private AgentMapRequest MapRequest(AgentStepContext ctx, Guid workflowId, Guid instanceId, string activityId, AgentRunEnvelope env, JsonElement output, bool isRerun) => new()
    {
        WorkflowId = workflowId,
        InstanceId = instanceId,
        ActivityId = activityId,
        Settings = ctx.Settings,
        Output = WithFinishedAt(output, _time.GetUtcNow()),
        RunId = env.RunId,
        IsRerun = isRerun,
    };

    /// <summary>
    /// The agent's answer plus <c>finished_at</c> (UTC, <c>yyyy-MM-ddTHH:mm:ssZ</c>): the time the step finished, which the
    /// output mapping offers as "Agent · Finished at" (for example for a "Classification Completed" field). An answer
    /// that already has <c>finished_at</c>, or is not an object, is left as it is.
    /// </summary>
    internal static JsonElement WithFinishedAt(JsonElement output, DateTimeOffset now)
    {
        if (output.ValueKind != JsonValueKind.Object || output.TryGetProperty("finished_at", out _))
            return output;
        var node = JsonNode.Parse(output.GetRawText())!.AsObject();
        node["finished_at"] = now.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ssZ", System.Globalization.CultureInfo.InvariantCulture);
        return JsonSerializer.SerializeToElement(node);
    }

    /// <summary>
    /// Node setting <c>apResult</c> on and no comment template of its own: a succeeded run's comment is the AP result's <c>reason</c>
    /// ("The overall matching score is 100%. ..."), the text the old AP Agent wrote. Null otherwise (the usual template).
    /// </summary>
    internal static string? ApResultReason(AgentNodeSettings settings, AgentRunEnvelope env)
    {
        if (settings.ApResult is not { Enabled: true } apResult || env.Status != AgentRunStatuses.Succeeded || env.Output is not { } output
            || !string.IsNullOrWhiteSpace(settings.Display?.CommentTemplate))
            return null;
        if (SelectPath(output, apResult.Path) is not { ValueKind: JsonValueKind.Object } row
            || !row.TryGetProperty("reason", out var reason) || reason.ValueKind != JsonValueKind.String)
            return null;
        var text = reason.GetString()?.Trim();
        return string.IsNullOrEmpty(text) ? null : text;
    }

    /// <summary>The ticket comment for a finished run. Pure (unit tested).</summary>
    internal static string BuildComment(AgentNodeSettings settings, AgentRunEnvelope env, AgentRouteDecision decision, AgentMapResult? map, string? retryNote = null)
    {
        string text;
        if (env.Status == AgentRunStatuses.Failed)
            text = $"{AgentLabel} ({env.Agent}) could not finish: {env.Error ?? "unknown error"}.";
        else
            text = ApResultReason(settings, env) ?? AgentCommentTemplate.Render(settings, env);

        if (env.Status == AgentRunStatuses.Review)
            text = AgentCommentTemplate.WithReviewErrors(text, env);

        if (decision.ViaFailurePolicy && !string.IsNullOrWhiteSpace(decision.Reason) && env.Status != AgentRunStatuses.Failed)
            text += "\n" + decision.Reason;
        else if (decision.ViaFailurePolicy && decision.Decision == AgentDecision.Route)
            text += "\nSent to review.";

        if (!string.IsNullOrWhiteSpace(retryNote))
            text += "\n" + retryNote;

        if (map is { Warnings.Count: > 0 })
        {
            var sb = new StringBuilder(text).Append("\nForm notes:");
            foreach (var w in map.Warnings.Take(10))
                sb.Append("\n- ").Append(w.Path).Append(": ").Append(w.Message);
            text = sb.ToString();
        }

        return text;
    }

    private async Task UpsertSummaryAsync(AgentStepContext ctx, Guid workflowId, Guid instanceId, string activityId, AgentRunEnvelope env, CancellationToken cancellationToken)
    {
        if (_summaryWriter == null)
            return;
        try
        {
            // A failure that never produced a run record (empty run id: the agents were unreachable, bad input...) must not replace a row that
            // points at a real run: the ticket would lose its last good result. The caller still gets the error (rerun response, job log).
            if (!Guid.TryParse(env.RunId, out var envRunId) || envRunId == Guid.Empty)
            {
                var existing = _summaryReader == null ? null : await _summaryReader.GetAsync(instanceId, activityId, cancellationToken);
                if (existing != null && existing.RunId != Guid.Empty)
                {
                    _logger.LogWarning(
                        "Agent run for instance {InstanceId} activity {ActivityId} failed without a run record ({Error}); the previous summary row (run {RunId}) is kept.",
                        instanceId, activityId, env.Error, existing.RunId);
                    return;
                }
            }

            await _summaryWriter.UpsertAsync(
                AgentSummaryRowBuilder.Build(workflowId, instanceId, activityId, ctx.NodeName, ctx.Settings, env, _time.GetUtcNow()),
                cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // The projection is a convenience for lists; a failure must not strand the ticket.
            _logger.LogError(ex, "Agent summary row could not be written for instance {InstanceId} activity {ActivityId}.", instanceId, activityId);
        }
    }

    private async Task ReportAsync(string? jobId, string stage, string message, int percent, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(jobId))
            return;
        try
        {
            await _progress.UpdateProgressAsync(jobId, new ApAgentJobProgressUpdate(stage, message, percent), cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Agent job progress could not be updated for {JobId}.", jobId);
        }
    }

    // ------------------------------------------------------------------ inputs

    private sealed class AgentInputException : Exception
    {
        public AgentInputException(string message) : base(message)
        {
        }
    }

    private async Task<JsonElement> BuildInputsAsync(AgentStepContext ctx, Guid tenantId, Guid workflowId, Guid instanceId, IReadOnlyList<string>? excludeDocIds, CancellationToken cancellationToken)
    {
        var node = ctx.Settings.Inputs;
        var inputs = new JsonObject();

        // Attachments: the tenant blob path (the agents read it); base64 only for small files, within a total budget.
        var all = await _env.ListFilesAsync(workflowId, instanceId, cancellationToken);
        var excluded = excludeDocIds is { Count: > 0 }
            ? excludeDocIds.Where(id => !string.IsNullOrWhiteSpace(id)).Select(id => id.Trim()).ToHashSet(StringComparer.OrdinalIgnoreCase)
            : null;
        var files = new JsonArray();
        long inlineUsed = 0;
        long connectedUsed = 0;
        foreach (var file in SelectFiles(all, node?.Attachments))
        {
            // Documents the user unticked in the re-run dialog are left out of this run's inputs.
            if (excluded != null && excluded.Contains(file.Id.ToString("D")))
                continue;
            // The agents refuse a whole run for ONE blob_path they cannot take (# ? control characters, empty segments), so such a file
            // goes inline when it is small and is otherwise left out with a warning, never sent as a path.
            var path = NormalizeBlobPath(file.BlobPath);
            var entry = new JsonObject { ["name"] = file.Name };

            // A file in connected storage (Google Drive, OneDrive, GCP) is not in the tenant container: send its bytes.
            var allowed = Math.Min(_options.ConnectedFileBytes, _options.ConnectedBudgetBytes - connectedUsed);
            if (await _env.TryReadConnectedFileAsync(tenantId, file, allowed, cancellationToken) is { Length: > 0 } connected)
            {
                connectedUsed += connected.Length;
                entry["content_b64"] = Convert.ToBase64String(connected);
                files.Add(entry);
                continue;
            }

            var small = file.SizeBytes is { } size && size <= _options.SmallFileBytes && inlineUsed + size <= _options.InlineBudgetBytes;
            var bytes = small ? await _env.TryReadSmallFileAsync(tenantId, path ?? file.BlobPath, _options.SmallFileBytes, cancellationToken) : null;
            if (bytes is { Length: > 0 })
            {
                inlineUsed += bytes.Length;
                entry["content_b64"] = Convert.ToBase64String(bytes);
            }
            else if (path != null)
            {
                entry["blob_path"] = path;
            }
            else
            {
                _logger.LogWarning("Attachment {FileId} has a blob path the agents cannot take and is too large to send inline; it is not sent.", file.Id);
                continue;
            }

            files.Add(entry);
        }

        if (await BuildFormNoteAsync(ctx, workflowId, instanceId, all, cancellationToken) is { } note)
            files.Add(note);

        inputs["files"] = files;

        // Fields: inputs.<key> = ticket.* / form.<controlJsonId> value.
        if (node?.Fields is { Count: > 0 } fields)
        {
            var values = await _env.LoadTicketValuesAsync(ctx, instanceId, fields.Values.ToList(), cancellationToken);
            foreach (var (key, source) in fields)
            {
                if (string.IsNullOrWhiteSpace(key) || ReservedInputKeys.Contains(key))
                    continue;
                inputs[key] = values.TryGetValue(source, out var value) ? value : string.Empty;
            }
        }

        // Upstream agent steps: the stored run of that node. A missing one is a failure of THIS node, never a silent empty.
        if (node?.Steps is { Count: > 0 } steps)
        {
            var stepInputs = new JsonObject();
            foreach (var (key, upstreamActivityId) in steps)
            {
                if (string.IsNullOrWhiteSpace(key))
                    continue;
                var row = _summaryReader == null ? null : await _summaryReader.GetAsync(instanceId, upstreamActivityId, cancellationToken);
                var run = row == null || row.RunId == Guid.Empty ? null : await _runs.GetAsync(row.RunId.ToString("D"), cancellationToken);
                if (run == null)
                    throw new AgentInputException($"the upstream agent step '{upstreamActivityId}' has no stored run for input '{key}'.");
                stepInputs[key] = new JsonObject
                {
                    ["status"] = run.Status,
                    ["outcome"] = run.Outcome,
                    ["output"] = run.Output is { } o ? JsonNode.Parse(o.GetRawText()) : null,
                };
            }

            inputs["steps"] = stepInputs;
        }

        using var doc = JsonDocument.Parse(inputs.ToJsonString());
        return doc.RootElement.Clone();
    }

    /// <summary>
    /// The form note (<see cref="AgentFormNote"/>): for a ticket with no email, its filled form answers as an inline <c>Form.md</c> input
    /// file. Null unless the node turned it on (off by default), when the ticket has an email, or when nothing was filled in. A failure
    /// to read the form leaves the note out (logged) and never stops the run: the agent still gets the attachments.
    /// </summary>
    private async Task<JsonObject?> BuildFormNoteAsync(AgentStepContext ctx, Guid workflowId, Guid instanceId, IReadOnlyList<AgentInputFile> files, CancellationToken cancellationToken)
    {
        if (!AgentFormNoteModes.IsOn(ctx.Settings.Inputs?.FormNote) || AgentFormNote.HasEmail(files))
            return null;
        try
        {
            var answers = await _env.LoadFormAnswersAsync(ctx, workflowId, cancellationToken);
            if (answers.Count == 0)
                return null;
            var bytes = System.Text.Encoding.UTF8.GetBytes(AgentFormNote.Build(answers));
            return new JsonObject { ["name"] = AgentFormNote.FileName, ["content_b64"] = Convert.ToBase64String(bytes) };
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Form note for instance {InstanceId} could not be built; the agent runs without it.", instanceId);
            return null;
        }
    }

    /// <summary><c>attachments</c> = "all" (or absent) or an array of attachment ids / file names. Oldest first (the original upload leads).</summary>
    internal static IReadOnlyList<AgentInputFile> SelectFiles(IReadOnlyList<AgentInputFile> all, JsonElement? selector)
    {
        var ordered = all.OrderBy(f => f.CreatedAtUtc).ToList();
        if (selector is not { } s || s.ValueKind != JsonValueKind.Array)
            return ordered;

        var wanted = s.EnumerateArray()
            .Where(e => e.ValueKind == JsonValueKind.String)
            .Select(e => e.GetString()!.Trim())
            .Where(v => v.Length > 0)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        return ordered.Where(f => wanted.Contains(f.Id.ToString("D")) || wanted.Contains(f.Name)).ToList();
    }

    /// <summary>Container-relative path as the agents accept it (no leading slash, no "..", no scheme). Null when unusable.</summary>
    internal static string? NormalizeBlobPath(string? path)
    {
        if (string.IsNullOrWhiteSpace(path))
            return null;
        var p = path.Trim().Replace('\\', '/').TrimStart('/');
        // Same rules as the agents' validate_blob_path (files.py): no URL, query/fragment or control characters, no empty, '.' or '..' segments.
        if (p.Length == 0 || p.Length > 1024 || p.Contains("://", StringComparison.Ordinal) || p.Any(c => c is '?' or '#' || char.IsControl(c))
            || p.Split('/').Any(seg => seg is "" or "." or ".."))
            return null;
        return p;
    }
}
