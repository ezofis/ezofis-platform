using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// <see cref="IAgentApResultWriter"/> over the AP agent's own row writer (<see cref="IWorkflowApAgentMoveNextService.SaveAgentValidationAsync"/>),
/// the same call the FTL pipeline uses, so a generic node's AP result row is exactly the row the AP agent writes.
/// </summary>
public sealed class AgentApResultWriter : IAgentApResultWriter
{
    private readonly IWorkflowApAgentMoveNextService _ap;

    public AgentApResultWriter(IWorkflowApAgentMoveNextService ap) => _ap = ap;

    public Task SaveAsync(AgentApResultRow row, CancellationToken cancellationToken = default) =>
        _ap.SaveAgentValidationAsync(
            row.WorkflowId,
            row.InstanceId,
            row.Step,
            row.UserId,
            new MoveToNextStepApAgentPayload(
                TransactionId: null,
                InstanceId: row.InstanceId,
                AiAgentResponseJson: row.ResponseJson,
                AiAgentHtml: null,
                RepositoryItemId: null,
                RepositoryId: row.RepositoryId,
                FormId: row.FormId,
                FormEntryId: row.FormEntryId),
            legacyTransactionId: null,
            cancellationToken);
}
