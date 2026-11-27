namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// What starts by itself when a document is added to a repository (design N-11): today the published workflows whose
/// "Initiate using" is this repository. The MCP server reads it before an upload or a new entry to tell the person that
/// a request will start.
/// </summary>
public interface IRepositoryAutomationService
{
    /// <summary>Automations per repository id; every requested id is in the answer (empty list when none).</summary>
    Task<IReadOnlyDictionary<Guid, IReadOnlyList<RepositoryAutomationDto>>> ListAsync(
        IReadOnlyCollection<Guid> repositoryIds,
        CancellationToken cancellationToken = default);
}

/// <param name="Kind"><see cref="RepositoryAutomationKinds"/>.</param>
/// <param name="WorkflowId">The workflow that starts.</param>
/// <param name="Name">The workflow's name.</param>
public sealed record RepositoryAutomationDto(string Kind, Guid WorkflowId, string Name);

public static class RepositoryAutomationKinds
{
    /// <summary>A published workflow starts a request for each new document.</summary>
    public const string Workflow = "workflow";
}
