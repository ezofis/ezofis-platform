using SaaSApp.Workflow.Application.Workflows.AgentUse;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// Tells whether a workflow already does Accounts Payable, whatever made it (the AP setup, the workflow editor, MCP,
/// AI Chat, or a Sandbox push): an Agent step that runs the AP Invoice agent (shared or the workflow's own copy), or
/// the older AP AGENT step.
/// </summary>
public static class ApSetupDetector
{
    public const string ApInvoiceAgentSlug = "ap-invoice";

    public const string ReasonApInvoiceAgent = "apInvoiceAgent";
    public const string ReasonApAgent = "apAgent";
    public const string ReasonDmsFolder = "dmsFolder";

    /// <summary>The reason this workflow counts as an AP setup, or null when it has no AP step.</summary>
    public static string? ReasonFor(Guid workflowId, string? workflowJson)
    {
        if (string.IsNullOrWhiteSpace(workflowJson))
            return null;
        if (AgentUseBuilder.WhereUsed(workflowId, string.Empty, false, workflowJson, ApInvoiceAgentSlug).Count > 0)
            return ReasonApInvoiceAgent;
        return WorkflowApAgentJson.HasApAgentBlock(workflowJson) ? ReasonApAgent : null;
    }
}
