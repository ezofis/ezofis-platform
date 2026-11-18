namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// Puts an archived item where the repository's folder structure says it belongs, using its current
/// field values. For flows that archive first and fill fields later (AP agent: archive, send, OCR,
/// then the extracted values fill the form). Uses the same folder resolution, file naming and
/// versioning as a normal archive upload: when the target folder already holds a file with the same
/// name, the item becomes its next version.
/// </summary>
public interface IRepositoryItemRefileService
{
    /// <summary>
    /// Moves the item's file (copy, update the row, then delete the old file) when its folder or file
    /// name no longer matches its fields. Does nothing when it is already in place. Returns null when
    /// the item is not found.
    /// </summary>
    Task<RepositoryItemRefileResult?> RefileAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        Guid? userId,
        CancellationToken cancellationToken = default);
}

public sealed record RepositoryItemRefileResult(
    Guid ItemId,
    bool Moved,
    string FileName,
    string FilePath,
    int FileVersion,
    Guid? FolderId,
    string? PreviousFilePath);
