using System.Text.Json.Serialization;

namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// One file in a version family: the files in the same repository folder that share a base
/// file name (<c>invoice.pdf</c>, <c>invoice_v2.pdf</c>, …), which is how uploads are versioned
/// (<c>file_version</c> column, see <c>RepositoryItemVersionResolver</c>).
/// </summary>
public sealed record RepositoryItemVersionDto(
    Guid Id,
    Guid RepositoryId,
    string FileName,
    string? FileType,
    long? FileSize,
    int? TotalPages,
    /// <summary>Version number: the stored <c>file_version</c>, else the <c>_vN</c> file-name suffix, else 1.</summary>
    int VersionNumber,
    /// <summary><c>fileVersion</c> when read from the stored column, <c>fileName</c> when taken from the name.</summary>
    string VersionSource,
    DateTime? CreatedAtUtc,
    string? CreatedBy)
{
    /// <summary>Row values used only for the document-security check; never sent to the client.</summary>
    [JsonIgnore]
    public IReadOnlyDictionary<string, string?> SecurityFields { get; init; } =
        new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
}

public sealed record RepositoryItemVersionFamilyDto(
    Guid ItemId,
    string BaseFileName,
    IReadOnlyList<RepositoryItemVersionDto> Versions);

public interface IRepositoryItemVersionService
{
    /// <summary>
    /// All non-deleted versions of the item's file (itself included), oldest first.
    /// Null when the item does not exist.
    /// </summary>
    Task<RepositoryItemVersionFamilyDto?> GetVersionFamilyAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        CancellationToken cancellationToken = default);
}
