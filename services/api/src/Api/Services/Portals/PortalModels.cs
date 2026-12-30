using System.Text.Json.Nodes;

namespace SaaSApp.Api.Services.Portals;

/// <summary>One portal as stored (catalog <c>portal.portals</c>).</summary>
public sealed record PortalRow(
    Guid PortalId,
    Guid TenantId,
    Guid OwnerUserId,
    long Number,
    string Slug,
    string State,
    string Record,
    string Pages,
    int Version)
{
    public const string Draft = "draft";
    public const string Published = "published";

    public bool IsPublished => State == Published;
    public string ETag => $"{PortalId:N}-{Version}";
}

public sealed class PortalException(int status, string code, string message, JsonArray? issues = null) : Exception(message)
{
    public int Status { get; } = status;
    public string Code { get; } = code;
    public JsonArray? Issues { get; } = issues;

    public static PortalException NotFound(string what = "Portal") => new(404, "not_found", $"{what} not found.");
    public static PortalException Invalid(string message) => new(400, "invalid", message);
}

public sealed record PortalWorkflowInfo(string Name, bool Published, bool AllowsPortalUsers);

/// <summary>What validation needs to know about a workflow of the organization.</summary>
public interface IPortalWorkflowLookup
{
    Task<PortalWorkflowInfo?> GetAsync(string workflowId, CancellationToken cancellationToken);
}

public interface IPortalStore
{
    /// <summary>
    /// Copies the organization's old portal JSON into the new tables once. <paramref name="forWrite"/> also marks an
    /// organization that has nothing to copy, so that what is written back for rollback is never read in again.
    /// </summary>
    Task EnsureMigratedAsync(Guid tenantId, bool forWrite, CancellationToken cancellationToken);

    /// <summary>Not deleted, newest number first.</summary>
    Task<IReadOnlyList<PortalRow>> ListAsync(Guid tenantId, Guid? ownerUserId, CancellationToken cancellationToken);

    /// <summary>Who has had this number, deleted portals included. One entry means the number is enough to find it.</summary>
    Task<IReadOnlyList<Guid>> OwnersOfNumberAsync(Guid tenantId, long number, CancellationToken cancellationToken);

    /// <summary>Numbers that more than one owner has had; their links still have to name the owner.</summary>
    Task<IReadOnlySet<long>> SharedNumbersAsync(Guid tenantId, CancellationToken cancellationToken);

    Task<PortalRow?> GetAsync(Guid tenantId, Guid portalId, CancellationToken cancellationToken);

    /// <summary>A portal that is not deleted, in any organization: the key in a public link is all a visitor has.</summary>
    Task<PortalRow?> FindByKeyAsync(Guid portalId, CancellationToken cancellationToken);

    /// <summary>Inserts with the next free number of the organization. Throws <c>slug_taken</c>.</summary>
    Task<PortalRow> InsertAsync(PortalRow row, Func<long, string> recordFor, CancellationToken cancellationToken);

    /// <summary>False when the stored version is no longer <c>row.Version</c>. The version goes up by one.</summary>
    Task<bool> UpdateAsync(PortalRow row, bool delete, CancellationToken cancellationToken);
}
