using System.Security.Claims;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Options;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services;

/// <summary>Deleting a workflow archives its own agent copies (edit scope, contracts/agent-builder/workflow-copy-api.md). The agents are archived, never deleted.</summary>
public interface IAgentWorkflowCopyArchiver
{
    /// <summary>Best effort: a failure is logged and never stops the workflow delete.</summary>
    Task ArchiveForWorkflowAsync(Guid workflowId, CancellationToken cancellationToken);
}

/// <inheritdoc />
public sealed class AgentWorkflowCopyArchiver : IAgentWorkflowCopyArchiver
{
    private readonly IHttpContextAccessor _http;
    private readonly IAgentBuilderAuthorizer _authorizer;
    private readonly IAgentBuilderClient _client;
    private readonly IOptions<AgentBuilderOptions> _options;
    private readonly ILogger<AgentWorkflowCopyArchiver> _logger;

    public AgentWorkflowCopyArchiver(
        IHttpContextAccessor http,
        IAgentBuilderAuthorizer authorizer,
        IAgentBuilderClient client,
        IOptions<AgentBuilderOptions> options,
        ILogger<AgentWorkflowCopyArchiver> logger)
    {
        _http = http;
        _authorizer = authorizer;
        _client = client;
        _options = options;
        _logger = logger;
    }

    public async Task ArchiveForWorkflowAsync(Guid workflowId, CancellationToken cancellationToken)
    {
        var user = _http.HttpContext?.User;
        var userId = user == null ? null : AgentBuilderAuthorizer.UserId(user);
        var tenant = user == null ? null : Guid.TryParse(user.FindFirstValue("tid"), out var t) ? t : (Guid?)null;
        var opts = _options.Value;
        if (userId == null || tenant == null || !opts.Enabled || !opts.IsTenantAllowed(tenant.Value))
            return;
        try
        {
            var perms = await _authorizer.GetPermissionsAsync(cancellationToken);
            var caller = new AgentBuilderCaller(
                tenant.Value, userId.Value.ToString("D"), perms.IsStaff, AgentActions.All.Where(perms.Has).ToList(),
                _http.HttpContext?.TraceIdentifier, perms.IsTenantAdmin);
            var body = new JsonObject { ["workflow_id"] = workflowId.ToString("D") }.ToJsonString();
            var reply = await _client.SendAsync(caller, HttpMethod.Post, "workflow-copies/archive-for-workflow", body, cancellationToken);
            _logger.LogInformation(
                "Agent Builder write: userId={UserId} tenant={TenantId} route=copies.archive-for-workflow workflow={WorkflowId} status={Status}",
                caller.UserId, caller.TenantId, workflowId, reply.Status);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Agent Builder: the copies of workflow {WorkflowId} could not be archived", workflowId);
        }
    }
}
