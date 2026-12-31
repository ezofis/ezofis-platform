using System.Text.Json;
using Microsoft.Extensions.Logging;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;
using SaaSApp.Workflow.Domain.Entities;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// The Classification step (stage type <c>DOCUMENT_CLASSIFICATION</c>). When a ticket arrives, EZOFIS Decide reads the ticket's newest
/// file (OCR) and / or its form fields and picks one of the step's categories, Other (nothing fits) or Unsure (a person should look).
/// The answer is saved on the ticket in the shape the FTP step reads (<c>classification.documentType</c>) and the ticket moves along
/// the route of that answer. When Decide stays unavailable the ticket takes the Unsure route: no other AI is asked instead.
/// </summary>
public sealed class WorkflowClassificationStepService : IWorkflowClassificationStepService
{
    /// <summary>The agent name on the ticket card (summary row) of a Classification step.</summary>
    public const string SummarySlug = "document_classification";

    private static readonly TimeSpan[] RetryWaits = [TimeSpan.FromSeconds(3), TimeSpan.FromSeconds(15)];

    private readonly IWorkflowRepository _repository;
    private readonly IApAgentJobProgressService _progress;
    private readonly IWorkflowApAgentMoveNextService _agentValidation;
    private readonly IWorkflowJsonStorageService _workflowJson;
    private readonly IDocumentClassifier _classifier;
    private readonly IAgentStepEnvironment _env;
    private readonly IAgentTicketSummaryWriter _summaryWriter;
    private readonly ILogger<WorkflowClassificationStepService> _logger;
    private readonly TimeProvider _time;

    public WorkflowClassificationStepService(
        IWorkflowRepository repository,
        IApAgentJobProgressService progress,
        IWorkflowApAgentMoveNextService agentValidation,
        IWorkflowJsonStorageService workflowJson,
        IDocumentClassifier classifier,
        IAgentStepEnvironment env,
        IAgentTicketSummaryWriter summaryWriter,
        ILogger<WorkflowClassificationStepService> logger,
        TimeProvider? time = null)
    {
        _repository = repository;
        _progress = progress;
        _agentValidation = agentValidation;
        _workflowJson = workflowJson;
        _classifier = classifier;
        _env = env;
        _summaryWriter = summaryWriter;
        _logger = logger;
        _time = time ?? TimeProvider.System;
    }

    public async Task ExecuteAsync(WorkflowClassificationStepJobArgs args, string hangfireJobId, CancellationToken cancellationToken = default)
    {
        var workflow = await _repository.GetByIdWithStepsAsync(args.WorkflowId, cancellationToken)
            ?? throw new InvalidOperationException("Workflow not found.");
        var step = workflow.Steps.FirstOrDefault(s =>
            string.Equals(AgentStepDetector.ActivityIdOf(s), args.ActivityId, StringComparison.OrdinalIgnoreCase));
        if (step == null || !WorkflowClassificationStep.IsClassificationStep(step))
            return;
        if (!await _env.IsTicketOnActivityAsync(args.InstanceId, args.ActivityId, cancellationToken))
        {
            _logger.LogInformation("Classification step {ActivityId}: ticket {InstanceId} is no longer on the step.", args.ActivityId, args.InstanceId);
            return;
        }

        var settings = WorkflowClassificationJson.TryRead(await _workflowJson.GetWorkflowJsonAsync(args.WorkflowId, cancellationToken), args.ActivityId);
        var categories = (settings?.Categories ?? [])
            .Where(c => !string.IsNullOrWhiteSpace(c.Id) && !string.IsNullOrWhiteSpace(c.Label)).ToList();
        var author = await _env.ResolveCommentAuthorAsync(args.TenantId, cancellationToken);
        if (settings == null || categories.Count == 0)
        {
            await StopAsync(args, author, "Classification did not run", "the step has no categories", cancellationToken);
            return;
        }

        await ReportAsync(hangfireJobId, "Classification: reading the ticket", cancellationToken);
        var formId = args.FormId ?? workflow.FormId;
        var filePath = settings.ReadFile == false ? null : await LatestFilePathAsync(args, cancellationToken);
        var fields = settings.ReadForm == true ? await FormFieldsAsync(args, formId, settings.Fields, cancellationToken) : [];
        var result = await ClassifyAsync(args, categories, filePath, fields, cancellationToken);

        var (saved, answer, comment) = BuildAnswer(result);
        saved = AgentStepService.WithFinishedAt(saved, _time.GetUtcNow());
        _logger.LogInformation("Classification step {ActivityId} for {InstanceId}: {Answer} ({Reason}).", args.ActivityId, args.InstanceId, answer, result.Reason);
        await ReportAsync(hangfireJobId, comment, cancellationToken);
        await SaveAsync(args, step, saved, answer, comment, cancellationToken);

        var (action, problem) = PickAction(settings, answer, WorkflowStepActionsHelper.ParseActions(step.ActionsJson));
        if (action == null)
        {
            await StopAsync(args, author, comment, problem!, cancellationToken);
            return;
        }

        var moved = await _env.MoveAsync(
            new MoveToNextStepCommand(
                args.InstanceId,
                args.ActivityId,
                Review: action.ProceedAction,
                Comments: comment,
                ActivityUserId: args.UserId,
                FormId: formId,
                EndWorkflow: false,
                TargetActivityId: action.ToBlockId,
                CommentCreatedBy: author,
                CommentAuthorName: author == null ? null : AgentStepService.AuthorName,
                KeepComment: true),
            cancellationToken);
        if (!moved.Success)
            throw new InvalidOperationException(moved.Message ?? "Move-next after the Classification step failed.");
    }

    /// <summary>The action to the block set for this answer. There is no fallback: a ticket never takes another category's route.</summary>
    internal static (WorkflowStepActionDto? Action, string? Problem) PickAction(
        WorkflowClassificationJson.ClassificationSettings settings, string answer, IEnumerable<WorkflowStepActionDto> actions)
    {
        if (settings.TargetFor(answer) is not { } target)
            return (null, "no route is set for this result");
        var action = actions.FirstOrDefault(a =>
            !string.IsNullOrWhiteSpace(a.ProceedAction) && string.Equals(a.ToBlockId, target, StringComparison.OrdinalIgnoreCase));
        return action == null ? (null, "the step set for this result is no longer connected") : (action, null);
    }

    /// <summary>What is saved on the ticket, the route answer (category id, other, unsure) and the ticket comment.</summary>
    internal static (JsonElement Saved, string Answer, string Comment) BuildAnswer(DocumentClassification result)
    {
        var matched = result.Outcome == "matched" && !string.IsNullOrWhiteSpace(result.CategoryId);
        var unsure = !matched && result.Outcome != WorkflowClassificationJson.Other;
        var answer = matched ? result.CategoryId! : unsure ? WorkflowClassificationJson.Unsure : WorkflowClassificationJson.Other;
        var custom = answer.StartsWith("custom:", StringComparison.OrdinalIgnoreCase);
        var documentType = (custom ? result.CategoryLabel ?? answer : answer).Trim().ToUpperInvariant();
        var reason = ReasonText(result.Reason);
        var saved = JsonSerializer.SerializeToElement(new Dictionary<string, object?>
        {
            ["agent"] = WorkflowClassificationStep.StageType,
            ["Classification Status"] = unsure ? "FAILED" : "SUCCEEDED",
            ["classification"] = new Dictionary<string, object?>
            {
                ["documentType"] = documentType,
                ["category"] = answer,
                ["label"] = matched ? result.CategoryLabel : unsure ? "Unsure" : "Other",
                ["reason"] = reason,
                ["scores"] = result.Scores,
            },
            ["ERROR CODE"] = unsure ? reason : null,
        });
        var name = matched ? result.CategoryLabel : unsure ? "Unsure" : "Other";
        return (saved, answer, reason.Length == 0 ? $"Classification: {name}" : $"Classification: {name} ({reason})");
    }

    private static string ReasonText(string reason) => reason switch
    {
        "matched" => string.Empty,
        "no_match" => "no category fits",
        "no_text" => "there is no text to read",
        "near_miss" => "the result is too close to call",
        "tie" => "more than one category fits",
        "no_score" => "not every category could be checked",
        _ => reason,
    };

    /// <summary>Asks Decide; when it stays unavailable the result is Unsure, so a person decides.</summary>
    private async Task<DocumentClassification> ClassifyAsync(
        WorkflowClassificationStepJobArgs args,
        IReadOnlyList<WorkflowClassificationJson.Category> categories,
        string? filePath,
        IReadOnlyList<KeyValuePair<string, string>> fields,
        CancellationToken cancellationToken)
    {
        if (filePath == null && fields.Count == 0)
            return new DocumentClassification(WorkflowClassificationJson.Unsure, null, null, "no_text", null);
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                return await _classifier.ClassifyAsync(args.TenantId, categories, filePath, fields, cancellationToken);
            }
            catch (DocumentClassifierUnavailableException ex)
            {
                _logger.LogWarning("Classification for {InstanceId}, attempt {Attempt}: {Error}.", args.InstanceId, attempt + 1, ex.Message);
                if (!ex.CanRetry || attempt >= RetryWaits.Length)
                    return new DocumentClassification(WorkflowClassificationJson.Unsure, null, null, ex.Message, null);
                await Task.Delay(RetryWaits[attempt], _time, cancellationToken);
            }
        }
    }

    /// <summary>The newest file of the ticket that is a document: the original email (.eml) is checked on the mail step already.</summary>
    private async Task<string?> LatestFilePathAsync(WorkflowClassificationStepJobArgs args, CancellationToken cancellationToken)
    {
        var files = await _env.ListFilesAsync(args.WorkflowId, args.InstanceId, cancellationToken);
        return files
            .Where(f => !string.IsNullOrWhiteSpace(f.BlobPath)
                && !f.Name.EndsWith(".eml", StringComparison.OrdinalIgnoreCase) && !f.BlobPath.EndsWith(".eml", StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(f => f.CreatedAtUtc)
            .Select(f => f.BlobPath)
            .FirstOrDefault();
    }

    private async Task<IReadOnlyList<KeyValuePair<string, string>>> FormFieldsAsync(
        WorkflowClassificationStepJobArgs args, string? formId, IReadOnlyList<string>? chosen, CancellationToken cancellationToken)
    {
        var context = await _env.LoadAsync(args.WorkflowId, args.InstanceId, args.ActivityId, formId, cancellationToken);
        return context == null ? [] : ChosenFields(await _env.LoadFormAnswersAsync(context, args.WorkflowId, cancellationToken), chosen);
    }

    /// <summary>The chosen fields that are filled in; every filled field when none is chosen.</summary>
    internal static IReadOnlyList<KeyValuePair<string, string>> ChosenFields(IEnumerable<AgentFormAnswer> answers, IReadOnlyList<string>? chosen)
    {
        var labels = (chosen ?? []).Where(l => !string.IsNullOrWhiteSpace(l)).Select(l => l.Trim()).ToHashSet(StringComparer.OrdinalIgnoreCase);
        return answers.Where(a => labels.Count == 0 || labels.Contains(a.Label.Trim()))
            .Select(a => KeyValuePair.Create(a.Label.Trim(), a.Value))
            .ToList();
    }

    private async Task SaveAsync(
        WorkflowClassificationStepJobArgs args, WorkflowStep step, JsonElement saved, string answer, string comment, CancellationToken cancellationToken)
    {
        try
        {
            await _agentValidation.SaveAgentValidationAsync(
                args.WorkflowId, args.InstanceId, step, args.UserId,
                new MoveToNextStepApAgentPayload(
                    TransactionId: null, InstanceId: args.InstanceId, AiAgentResponseJson: saved.GetRawText(), AiAgentHtml: null,
                    RepositoryItemId: null, RepositoryId: null, FormId: args.FormId, FormEntryId: null),
                legacyTransactionId: null, cancellationToken);

            var now = _time.GetUtcNow();
            var insight = comment.Length > 120 ? comment[..117] + "..." : comment;
            var label = saved.GetProperty("classification").GetProperty("label").GetString() ?? answer;
            await _summaryWriter.UpsertAsync(new AgentTicketSummaryRow(
                args.InstanceId, args.ActivityId, args.WorkflowId, step.Name, SummarySlug, 1, Guid.Empty,
                answer == WorkflowClassificationJson.Unsure ? AgentRunStatuses.Failed : AgentRunStatuses.Succeeded,
                label, insight, null, null, null, null, null, null, now, now), cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // The ticket still moves by the answer; its comment says what was found.
            _logger.LogWarning(ex, "Classification: the answer for {InstanceId} could not be saved.", args.InstanceId);
        }
    }

    /// <summary>The ticket cannot move on: says why on the ticket, then fails the job.</summary>
    private async Task StopAsync(
        WorkflowClassificationStepJobArgs args, Guid? author, string comment, string reason, CancellationToken cancellationToken)
    {
        await _env.AddCommentAsync(
            args.WorkflowId, args.InstanceId, $"{comment}\nThe ticket stays on this step: {reason}.", author ?? args.UserId, cancellationToken);
        throw new InvalidOperationException($"{comment}: {reason}.");
    }

    private async Task ReportAsync(string jobId, string message, CancellationToken cancellationToken)
    {
        try
        {
            await _progress.UpdateProgressAsync(jobId, new ApAgentJobProgressUpdate("PROCESSING", message), cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogDebug(ex, "Classification progress update failed for job {JobId}.", jobId);
        }
    }
}
