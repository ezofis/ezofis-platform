using System.Text.Json;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Runs a stopped MJB_US request again from the agent step it is waiting at (Classification, OCR or FTP). The file
/// and mail details come from what the request was started with, so the email is not needed again.
/// </summary>
public sealed class MjbUsAgentRetryService : IMjbUsAgentRetryService
{
    private readonly ITenantContext _tenantContext;
    private readonly IWorkflowRepository _repository;
    private readonly IMjbUsAgentJobClient _jobs;

    public MjbUsAgentRetryService(ITenantContext tenantContext, IWorkflowRepository repository, IMjbUsAgentJobClient jobs)
    {
        _tenantContext = tenantContext;
        _repository = repository;
        _jobs = jobs;
    }

    public async Task<string> RetryAsync(
        Guid workflowId,
        Guid instanceId,
        Guid? actorUserId,
        CancellationToken cancellationToken = default)
    {
        var tenantId = _tenantContext.TenantId
            ?? throw new InvalidOperationException("Tenant is required.");
        if (!MjbUsAgent.IsThisWorkflow(workflowId, tenantId))
            throw new InvalidOperationException("Retry is only available for the MJB_US workflow.");

        var instance = await _repository.GetInstanceByIdAsync(instanceId, cancellationToken);
        if (instance == null || instance.WorkflowId != workflowId)
            throw new InvalidOperationException("The request was not found.");
        var workflow = await _repository.GetByIdWithStepsAsync(workflowId, cancellationToken)
            ?? throw new InvalidOperationException("Workflow not found.");

        var open = instance.StepInstances
            .Where(s => s.Status is StepInstanceStatus.InProgress or StepInstanceStatus.WaitingForApproval)
            .OrderByDescending(s => s.Order)
            .FirstOrDefault();
        var step = open == null ? null : workflow.Steps.FirstOrDefault(s => s.Id == open.WorkflowStepId);
        var kind = step == null ? null : MjbUsAgent.Kind(step);
        if (step == null || kind is not (MjbUsAgent.Classification or MjbUsAgent.Ocr or MjbUsAgent.Ftp))
            throw new InvalidOperationException("This request is not waiting at an agent step, so there is nothing to retry.");

        var context = ReadContext(instance.Context);
        var blobPath = context.GetValueOrDefault("blobPath");
        if (string.IsNullOrWhiteSpace(blobPath))
            throw new InvalidOperationException("The request's file was not found, so it cannot be retried.");

        var args = new MjbUsAgentJobArgs(
            tenantId,
            actorUserId is { } user && user != Guid.Empty ? user : EmailIngestActorResolver.SystemUserId,
            workflowId,
            instanceId,
            MjbUsAgent.ActivityIdOf(step),
            blobPath,
            context.GetValueOrDefault("attachmentFileName") ?? Path.GetFileName(blobPath),
            context.GetValueOrDefault("from"),
            context.GetValueOrDefault("subject"),
            context.GetValueOrDefault("receivedAtUtc"),
            context.GetValueOrDefault("messageId"),
            RepositoryId: null,
            workflow.FormId ?? MjbUsAgent.FormId.ToString("D"));
        var label = kind switch
        {
            MjbUsAgent.Ocr => MjbUsAgent.OcrLabel,
            MjbUsAgent.Ftp => MjbUsAgent.FtpLabel,
            _ => MjbUsAgent.ClassificationLabel,
        };
        return await _jobs.ScheduleAsync(args, TimeSpan.Zero, $"{label} retry queued", cancellationToken);
    }

    /// <summary>The string values the request was started with (see <c>MjbUsMailWorkflowStarter</c>).</summary>
    private static Dictionary<string, string?> ReadContext(string? json)
    {
        var values = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(json))
            return values;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
                return values;
            foreach (var property in doc.RootElement.EnumerateObject())
            {
                if (property.Value.ValueKind == JsonValueKind.String)
                    values[property.Name] = property.Value.GetString();
            }
        }
        catch (JsonException)
        {
            // An unreadable context just means no file path; the caller reports it.
        }

        return values;
    }
}
