using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Api.Controllers;

/// <summary>Run again: a new run of the Prompt agent step a request is waiting on, for example after a failed run. Admins only.</summary>
[ApiController]
[Route("api/workflows/{workflowId:guid}/instances/{instanceId:guid}/prompt-agent")]
[Authorize(Policy = AuthorizationPolicies.Admin)]
public sealed class PromptAgentRunsController : ControllerBase
{
    private readonly IWorkflowRepository _repository;
    private readonly IWorkflowPromptAgentStepJobClient _jobs;
    private readonly IApAgentJobProgressService _progress;
    private readonly ITenantProvider _tenantProvider;
    private readonly ICurrentUserProvider _currentUser;

    public PromptAgentRunsController(
        IWorkflowRepository repository,
        IWorkflowPromptAgentStepJobClient jobs,
        IApAgentJobProgressService progress,
        ITenantProvider tenantProvider,
        ICurrentUserProvider currentUser)
    {
        _repository = repository;
        _jobs = jobs;
        _progress = progress;
        _tenantProvider = tenantProvider;
        _currentUser = currentUser;
    }

    /// <summary>Queues the run. The request must still be on a Prompt agent step, with no run going on. The answer then moves it on as usual.</summary>
    [HttpPost("run-again")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> RunAgain(Guid workflowId, Guid instanceId, CancellationToken cancellationToken)
    {
        if (_tenantProvider.GetTenantId() is not { } tenantId || _currentUser.GetUserId() is not { } userId)
            return BadRequest(new { error = "Tenant and authenticated user are required." });

        var instance = await _repository.GetInstanceByIdAsync(instanceId, cancellationToken);
        var workflow = await _repository.GetByIdWithStepsAsync(workflowId, cancellationToken);
        if (instance == null || workflow == null || instance.WorkflowId != workflowId || instance.TenantId != tenantId)
            return NotFound(new { error = "The request was not found." });

        var step = workflow.Steps.FirstOrDefault(s =>
            WorkflowPromptAgentStep.IsPromptAgentStep(s)
            && WorkflowStepTransitionHelper.FindStepInstance(instance, s.Id) is { } si
            && si.Id == instance.CurrentStepInstanceId);
        if (step == null)
            return BadRequest(new { error = "The request is no longer on a Prompt agent step." });
        if (await _progress.GetLatestActiveJobIdForInstanceAsync(instanceId, cancellationToken) != null)
            return BadRequest(new { error = "The Prompt agent is already running for this request." });

        var jobId = await _jobs.EnqueueAsync(
            new WorkflowPromptAgentStepJobArgs(
                tenantId, userId, workflowId, instanceId, AgentStepDetector.ActivityIdOf(step), workflow.FormId),
            cancellationToken);
        return Ok(new { jobId });
    }
}
