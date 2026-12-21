using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Api.Controllers;

/// <summary>What first-run onboarding needs to know about the current workspace (App or Sandbox).</summary>
[ApiController]
[Route("api/onboarding")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class OnboardingController : ControllerBase
{
    private const int MaxWorkflowsScanned = 1000;

    private readonly IWorkflowRepository _workflows;
    private readonly IWorkflowJsonStorageService _workflowJson;
    private readonly IStaticRepositoryProvisioner _repositories;
    private readonly ITenantContext _tenant;

    public OnboardingController(
        IWorkflowRepository workflows,
        IWorkflowJsonStorageService workflowJson,
        IStaticRepositoryProvisioner repositories,
        ITenantContext tenant)
    {
        _workflows = workflows;
        _workflowJson = workflowJson;
        _repositories = repositories;
        _tenant = tenant;
    }

    /// <summary>
    /// Whether Accounts Payable is already set up in this workspace, so the AP setup and its prompts can be skipped:
    /// a workflow with an AP step (AP Invoice agent or the older AP agent, draft or live), or a DMS folder.
    /// </summary>
    [HttpGet("ap-status")]
    public async Task<IActionResult> ApStatus(CancellationToken cancellationToken)
    {
        if (_tenant.TenantId is not { } tenantId)
            return BadRequest(new { error = "A workspace is required." });

        var workflows = (await _workflows.ListAsync(cancellationToken))
            .Where(w => !w.IsDeleted)
            .Take(MaxWorkflowsScanned);
        foreach (var workflow in workflows)
        {
            var json = await _workflowJson.GetWorkflowJsonAsync(workflow.Id, cancellationToken);
            var reason = ApSetupDetector.ReasonFor(workflow.Id, json);
            if (reason != null)
                return Ok(new { configured = true, reason, workflowId = workflow.Id, workflowName = workflow.Name });
        }

        // The DMS setup's folder carries no marker: any folder that is not a built-in default counts.
        var folders = await _repositories.ListRepositoriesAsync(tenantId, cancellationToken, deleted: false);
        var folder = folders.FirstOrDefault(f => !f.IsDefaultRepository);
        if (folder != null)
            return Ok(new { configured = true, reason = ApSetupDetector.ReasonDmsFolder, folderId = folder.Id, folderName = folder.Name });

        return Ok(new { configured = false, reason = (string?)null });
    }
}
