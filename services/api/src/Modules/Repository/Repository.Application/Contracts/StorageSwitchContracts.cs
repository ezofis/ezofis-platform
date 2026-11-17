namespace SaaSApp.Repository.Application.Contracts;

/// <summary>Where a folder should move to: the same shape the folder wizard sends for its storage.</summary>
public sealed record StorageSwitchTarget(
    string? StorageProviderCode,
    Guid? StorageConnectorId,
    Guid? StorageProviderId);

/// <summary>What a storage switch of a folder would involve, shown before the user chooses.</summary>
public sealed record StorageSwitchPreview(
    Guid RepositoryId,
    string CurrentProviderCode,
    string TargetProviderCode,
    // The folder already uses the target storage and every file is there: nothing to do.
    bool NothingToDo,
    // Files (all versions) stored somewhere other than the target.
    int FileCount,
    // Drafts (uploaded, not exported) stored somewhere other than the target.
    int DraftCount,
    long TotalBytes,
    // Rough time to move the files: about 3 s per file, 4 at a time, plus size at about 20 MB/s.
    int EstimatedSeconds,
    StorageSwitchStatus? ActiveSwitch);

/// <summary>
/// Starts a switch. <c>Mode</c> "move" copies every file to the new storage and then switches the folder (old copies
/// stay); "replace" switches the folder now and deletes the old files from the old storage and from the folder.
/// </summary>
public sealed record StartStorageSwitchRequest(
    string? StorageProviderCode,
    Guid? StorageConnectorId,
    Guid? StorageProviderId,
    string Mode,
    // "replace" only: the number of files the user confirmed deleting; must match the preview.
    int? ConfirmDeleteCount);

public sealed record StorageSwitchFailure(Guid ItemId, string FileName, string Error);

public sealed record StorageSwitchStatus(
    Guid Id,
    Guid RepositoryId,
    string Mode,
    // Queued | Running | Completed | CompletedWithErrors | Failed
    string Status,
    string? FromProviderCode,
    string ToProviderCode,
    int TotalFiles,
    int DoneFiles,
    int FailedFiles,
    long TotalBytes,
    long DoneBytes,
    string? LastError,
    DateTime CreatedAtUtc,
    DateTime? StartedAtUtc,
    DateTime? CompletedAtUtc,
    IReadOnlyList<StorageSwitchFailure> Failures);

public static class StorageSwitchModes
{
    public const string Move = "move";
    public const string Replace = "replace";
}

/// <summary>Moves a folder that has files to another storage, in the background (Hangfire).</summary>
public interface IRepositoryStorageSwitchService
{
    Task<StorageSwitchPreview?> PreviewAsync(Guid repositoryId, Guid tenantId, StorageSwitchTarget target, Guid? userId, CancellationToken cancellationToken = default);

    Task<StorageSwitchStatus?> StartAsync(Guid repositoryId, Guid tenantId, StartStorageSwitchRequest request, Guid? userId, CancellationToken cancellationToken = default);

    // The folder's most recent switch, or null when it never had one.
    Task<StorageSwitchStatus?> GetLatestAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken = default);

    // Runs a queued switch to the end (called by the background job).
    Task RunAsync(Guid switchId, Guid tenantId, Guid? userId, CancellationToken cancellationToken = default);
}
