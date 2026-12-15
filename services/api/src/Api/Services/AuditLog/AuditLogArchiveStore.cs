using Azure;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Microsoft.Extensions.Options;
using SaaSApp.BlobStorage;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>Audit &amp; Logs archive settings (section <c>AuditLogDatabase:Archive</c>).</summary>
public sealed class AuditLogArchiveOptions
{
    public const string SectionName = "AuditLogDatabase:Archive";

    /// <summary>
    /// Blob container for the monthly Parquet files, in the <c>EzofisBlobStorage</c> account. Create it once with
    /// version-level immutability turned on, so each file can carry its own lock period.
    /// </summary>
    public string Container { get; set; } = "audit-archive";

    /// <summary>
    /// <c>Unlocked</c> (default): nobody can change or delete a file during its lock period, but the policy itself can be
    /// removed, so deleting a customer can also delete its archive. <c>Locked</c>: not even that (the files stay until the
    /// lock period ends; deleting a customer then leaves its archive). <c>None</c>: no lock.
    /// </summary>
    public string LockMode { get; set; } = "Unlocked";

    /// <summary>When the nightly job runs (cron, UTC).</summary>
    public string NightlyCron { get; set; } = "0 2 * * *";
}

/// <summary>Where archived log months are kept. Paths look like <c>log_ezofis_acme/events/app/2025-12.parquet</c>.</summary>
public interface IAuditLogArchiveStore
{
    bool IsConfigured { get; }

    Task<bool> ExistsAsync(string path, CancellationToken ct);

    /// <summary>Uploads <paramref name="localFile"/> in the cool tier, locked until <paramref name="lockUntil"/> (if any). Never overwrites.</summary>
    Task UploadAsync(string path, string localFile, DateTimeOffset? lockUntil, CancellationToken ct);

    Task DownloadAsync(string path, string localFile, CancellationToken ct);

    /// <summary>Deletes every file under <paramref name="prefix"/>. Returns how many were deleted; files still locked are left.</summary>
    Task<(int Deleted, int Kept)> DeleteFolderAsync(string prefix, CancellationToken ct);
}

public sealed class BlobAuditLogArchiveStore : IAuditLogArchiveStore
{
    private readonly BlobContainerClient? _container;
    private readonly AuditLogArchiveOptions _options;
    private readonly ILogger<BlobAuditLogArchiveStore> _logger;
    private bool _created;

    public BlobAuditLogArchiveStore(IOptions<EzofisBlobStorageOptions> blob, IOptions<AuditLogArchiveOptions> options,
        ILogger<BlobAuditLogArchiveStore> logger)
    {
        _options = options.Value;
        _logger = logger;
        if (blob.Value.IsConfigured)
        {
            var clientOptions = new BlobClientOptions();
            clientOptions.Retry.NetworkTimeout = TimeSpan.FromMinutes(10);
            _container = new BlobServiceClient(blob.Value.ConnectionString!, clientOptions).GetBlobContainerClient(_options.Container);
        }
    }

    public bool IsConfigured => _container is not null;

    private BlobContainerClient Container =>
        _container ?? throw new InvalidOperationException("EzofisBlobStorage:ConnectionString is not set; log archives can't be written.");

    private async Task EnsureContainerAsync(CancellationToken ct)
    {
        if (_created)
            return;
        await Container.CreateIfNotExistsAsync(PublicAccessType.None, cancellationToken: ct);
        _created = true;
    }

    public async Task<bool> ExistsAsync(string path, CancellationToken ct)
    {
        await EnsureContainerAsync(ct);
        return (await Container.GetBlobClient(path).ExistsAsync(ct)).Value;
    }

    public async Task UploadAsync(string path, string localFile, DateTimeOffset? lockUntil, CancellationToken ct)
    {
        await EnsureContainerAsync(ct);
        var blob = Container.GetBlobClient(path);
        var upload = new BlobUploadOptions
        {
            AccessTier = AccessTier.Cool,
            HttpHeaders = new BlobHttpHeaders { ContentType = "application/vnd.apache.parquet" },
            Conditions = new BlobRequestConditions { IfNoneMatch = ETag.All }, // never overwrite
        };
        await using (var file = File.OpenRead(localFile))
            await blob.UploadAsync(file, upload, ct);

        if (lockUntil is not { } until || until <= DateTimeOffset.UtcNow || Mode == BlobImmutabilityPolicyMode.Mutable)
            return;
        try
        {
            await blob.SetImmutabilityPolicyAsync(new BlobImmutabilityPolicy { ExpiresOn = until, PolicyMode = Mode }, cancellationToken: ct);
        }
        catch (RequestFailedException ex)
        {
            // The container was not created with version-level immutability: the file is archived but not locked.
            _logger.LogWarning("Log archive {Path} is stored but not locked ({Error}). Turn on version-level immutability for the {Container} container.",
                path, ex.ErrorCode ?? ex.Message, _options.Container);
        }
    }

    public async Task DownloadAsync(string path, string localFile, CancellationToken ct)
    {
        await EnsureContainerAsync(ct);
        await Container.GetBlobClient(path).DownloadToAsync(localFile, ct);
    }

    public async Task<(int Deleted, int Kept)> DeleteFolderAsync(string prefix, CancellationToken ct)
    {
        if (!(await Container.ExistsAsync(ct)).Value)
            return (0, 0);
        int deleted = 0, kept = 0;
        await foreach (var item in Container.GetBlobsAsync(BlobTraits.ImmutabilityPolicy, BlobStates.Version, prefix, ct))
        {
            var blob = Container.GetBlobClient(item.Name);
            if (item.VersionId is not null)
                blob = blob.WithVersion(item.VersionId);
            try
            {
                if (item.Properties.ImmutabilityPolicy?.PolicyMode == BlobImmutabilityPolicyMode.Unlocked)
                    await blob.DeleteImmutabilityPolicyAsync(ct);
                await blob.DeleteIfExistsAsync(cancellationToken: ct);
                deleted++;
            }
            catch (RequestFailedException ex)
            {
                kept++;
                _logger.LogWarning("Log archive {Path} was not deleted ({Error}).", item.Name, ex.ErrorCode ?? ex.Message);
            }
        }
        return (deleted, kept);
    }

    private BlobImmutabilityPolicyMode Mode => _options.LockMode?.Trim().ToLowerInvariant() switch
    {
        "locked" => BlobImmutabilityPolicyMode.Locked,
        "none" or "off" or "" or null => BlobImmutabilityPolicyMode.Mutable,
        _ => BlobImmutabilityPolicyMode.Unlocked,
    };
}
