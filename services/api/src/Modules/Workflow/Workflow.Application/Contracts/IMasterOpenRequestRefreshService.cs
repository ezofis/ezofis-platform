namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// After a master form entry changes: open requests (not completed) whose form has fields filled from
/// that master, with "Update open requests when the master changes" on, get the master's new values.
/// Completed requests are never changed; new requests already read the master live.
/// </summary>
public interface IMasterOpenRequestRefreshService
{
    Task<MasterOpenRequestRefreshResult> RefreshAsync(string masterFormId, CancellationToken cancellationToken = default);
}

public sealed record MasterOpenRequestRefreshResult(int UpdatedRequests, int UpdatedFields);
