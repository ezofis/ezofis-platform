namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// What <c>POST /api/retention/approvals/bulk</c> would do, changing nothing (design N-16, <c>?dry_run=true</c>): how many
/// of the ids are pending, how many approvals would hide, bin or delete documents for good, and the first ones by id.
/// Approving a delete still re-checks legal hold and exemption per document at decision time (it is then cancelled).
/// </summary>
public sealed record RetentionBulkPreviewDto(
    bool DryRun,
    string Decision,
    int Requested,
    int Pending,
    int NotPending,
    IReadOnlyDictionary<string, int> ByAction,
    int PermanentDeletes,
    IReadOnlyList<Guid> FirstIds,
    IReadOnlyList<string> FirstNames,
    IReadOnlyList<RetentionBulkPreviewItem> FirstItems,
    IReadOnlyList<Guid> NotPendingIds);

public sealed record RetentionBulkPreviewItem(
    Guid ApprovalId,
    Guid RepositoryId,
    string? RepositoryName,
    Guid ItemId,
    string? ItemName,
    string Action);

public static class RetentionBulkPreview
{
    public const int First = 10;

    /// <param name="ids">The ids the call names (distinct, in order).</param>
    /// <param name="decision"><c>approve</c> or <c>reject</c>.</param>
    /// <param name="pending">The pending approvals of the organization.</param>
    public static RetentionBulkPreviewDto Build(IReadOnlyList<Guid> ids, string decision, IEnumerable<RetentionApprovalDto> pending)
    {
        var byId = pending.GroupBy(p => p.Id).ToDictionary(g => g.Key, g => g.First());
        var found = ids.Where(byId.ContainsKey).Select(id => byId[id]).ToList();
        var notPending = ids.Where(id => !byId.ContainsKey(id)).ToList();
        var approve = decision == "approve";
        // Rejecting never hides or deletes: the documents stay and become exempt.
        var byAction = found
            .GroupBy(a => approve ? a.Action : "keep", StringComparer.Ordinal)
            .OrderBy(g => g.Key, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.Count(), StringComparer.Ordinal);
        var deletes = approve ? found.Count(a => a.Action == RetentionActions.PermanentDelete) : 0;
        // Deletes first, so the confirmation names the documents that cannot come back.
        var first = found
            .OrderBy(a => approve && a.Action == RetentionActions.PermanentDelete ? 0 : 1)
            .Take(First)
            .Select(a => new RetentionBulkPreviewItem(a.Id, a.RepositoryId, a.RepositoryName, a.ItemId, a.ItemName, a.Action))
            .ToList();
        return new RetentionBulkPreviewDto(
            true, decision, ids.Count, found.Count, notPending.Count, byAction, deletes,
            first.Select(f => f.ApprovalId).ToList(),
            first.Select(f => string.IsNullOrWhiteSpace(f.RepositoryName) ? f.ItemName ?? f.ItemId.ToString() : $"{f.ItemName ?? f.ItemId.ToString()} ({f.RepositoryName})").ToList(),
            first,
            notPending.Take(First).ToList());
    }
}
