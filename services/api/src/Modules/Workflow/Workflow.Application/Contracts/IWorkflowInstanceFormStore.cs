namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>One connected form on a multi-form request, as written.</summary>
/// <param name="FormId">Form id (GUID string or legacy number).</param>
/// <param name="Filled">The requester (or a later stage) filled this form.</param>
/// <param name="ValuesJson">Field values as a JSON object keyed by field jsonId; "{}" when not filled.</param>
public sealed record WorkflowInstanceFormWrite(string FormId, bool Filled, string ValuesJson);

/// <summary>One connected form on a multi-form request, as stored.</summary>
public sealed record WorkflowInstanceFormRow(
    string FormId,
    bool Filled,
    string ValuesJson,
    int SortOrder,
    DateTimeOffset UpdatedAt,
    Guid? UpdatedBy);

/// <summary>
/// Forms of multi-form requests in <c>workflow.instance_forms</c> (tenant database): one row per connected
/// form per request. Requests of one-form workflows have no rows.
/// </summary>
public interface IWorkflowInstanceFormStore
{
    /// <summary>Inserts or updates the given forms of a request. Rows of other forms are left as they are.</summary>
    Task SaveAsync(
        Guid workflowId,
        Guid instanceId,
        IReadOnlyList<WorkflowInstanceFormWrite> forms,
        Guid userId,
        CancellationToken cancellationToken = default);

    /// <summary>All stored forms of a request in tab order; empty for one-form requests.</summary>
    Task<IReadOnlyList<WorkflowInstanceFormRow>> ListAsync(Guid instanceId, CancellationToken cancellationToken = default);
}
