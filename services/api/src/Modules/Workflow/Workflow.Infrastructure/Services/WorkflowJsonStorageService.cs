using Azure.Storage.Blobs;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Configuration;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using System.IO;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>Stores workflow JSON definitions in blob storage or file system.</summary>
public sealed class WorkflowJsonStorageService : IWorkflowJsonStorageService
{
    private readonly ITenantContext _tenantContext;
    private readonly IConfiguration _configuration;
    private readonly ILogger<WorkflowJsonStorageService> _logger;

    public WorkflowJsonStorageService(ITenantContext tenantContext, IConfiguration configuration, ILogger<WorkflowJsonStorageService> logger)
    {
        _tenantContext = tenantContext;
        _configuration = configuration;
        _logger = logger;
    }

    public async Task SaveWorkflowJsonAsync(Guid workflowId, string json, CancellationToken cancellationToken = default)
    {
        // The workflow may have SLA now: the SLA pass checks this tenant again on its next run.
        WorkflowSlaTenantGate.Wake(_tenantContext.TenantId);

        await BackupPublishedAsync(workflowId, json, cancellationToken);

        var filePath = GetLocalFilePath(workflowId);

        if (await TrySaveToBlobAsync(workflowId, json, cancellationToken))
        {
            // Drop stale local copy so GET never returns an older file when blob is configured.
            if (File.Exists(filePath))
            {
                File.Delete(filePath);
                _logger.LogInformation(
                    "Removed stale local workflow JSON for workflow {WorkflowId} after blob save",
                    workflowId);
            }

            return;
        }

        // Fallback for local/dev when blob config is not provided.
        var folderPath = Path.GetDirectoryName(filePath)!;
        Directory.CreateDirectory(folderPath);
        await File.WriteAllTextAsync(filePath, json, cancellationToken);

        _logger.LogInformation("Workflow JSON saved for workflow {WorkflowId} at {FilePath}", workflowId, filePath);
    }

    public async Task<string?> GetWorkflowJsonAsync(Guid workflowId, CancellationToken cancellationToken = default)
    {
        var filePath = GetLocalFilePath(workflowId);
        var fileExists = File.Exists(filePath);
        var blobClient = GetBlobClient(BlobPath(workflowId));

        if (blobClient != null && await blobClient.ExistsAsync(cancellationToken))
        {
            if (fileExists)
            {
                var blobModified = (await blobClient.GetPropertiesAsync(cancellationToken: cancellationToken))
                    .Value.LastModified.UtcDateTime;
                var fileModified = File.GetLastWriteTimeUtc(filePath);

                if (fileModified > blobModified)
                {
                    _logger.LogWarning(
                        "Local workflow JSON is newer than blob for workflow {WorkflowId}; returning local file",
                        workflowId);
                    return await File.ReadAllTextAsync(filePath, cancellationToken);
                }
            }

            var download = await blobClient.DownloadContentAsync(cancellationToken);
            _logger.LogInformation(
                "Workflow JSON loaded from blob for workflow {WorkflowId}: {BlobPath}",
                workflowId,
                blobClient.Uri);
            return download.Value.Content.ToString();
        }

        if (!fileExists)
            return null;

        _logger.LogInformation("Retrieving workflow JSON for workflow {WorkflowId} from {FilePath}", workflowId, filePath);
        return await File.ReadAllTextAsync(filePath, cancellationToken);
    }

    public async Task DeleteWorkflowJsonAsync(Guid workflowId, CancellationToken cancellationToken = default)
    {
        await TryDeleteFromBlobAsync(workflowId, cancellationToken);

        var filePath = GetLocalFilePath(workflowId);
        if (!File.Exists(filePath))
            return;

        File.Delete(filePath);
        _logger.LogInformation("Deleted workflow JSON for workflow {WorkflowId} at {FilePath}", workflowId, filePath);
        await Task.CompletedTask;
    }

    /// <summary>Copies the published definition that is about to be replaced. A failed copy stops the save.</summary>
    private async Task BackupPublishedAsync(Guid workflowId, string newJson, CancellationToken cancellationToken)
    {
        var previous = await GetWorkflowJsonAsync(workflowId, cancellationToken);
        if (!DesignJsonBackup.IsNeeded(previous, newJson))
            return;

        var fileName = DesignJsonBackup.FileName(workflowId.ToString("N"), DateTime.UtcNow);
        var blobClient = GetBlobClient($"Flow Json/{DesignJsonBackup.FolderName}/{fileName}");
        if (blobClient != null)
        {
            using var stream = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(previous!));
            await blobClient.UploadAsync(stream, overwrite: true, cancellationToken);
        }
        else
        {
            var folder = Path.Combine(Path.GetDirectoryName(GetLocalFilePath(workflowId))!, DesignJsonBackup.FolderName);
            Directory.CreateDirectory(folder);
            await File.WriteAllTextAsync(Path.Combine(folder, fileName), previous, cancellationToken);
        }

        _logger.LogInformation("Workflow JSON backup {FileName} kept for workflow {WorkflowId}", fileName, workflowId);
    }

    private string GetLocalFilePath(Guid workflowId)
    {
        var basePath = Path.Combine(AppContext.BaseDirectory, "Flow Json");
        var tenantFolder = _tenantContext.TenantId?.ToString("N") ?? "default";
        return Path.Combine(basePath, tenantFolder, $"{workflowId:N}.json");
    }

    private async Task<bool> TrySaveToBlobAsync(Guid workflowId, string json, CancellationToken cancellationToken)
    {
        var blobClient = GetBlobClient(BlobPath(workflowId));
        if (blobClient == null)
            return false;

        using var stream = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(json));
        await blobClient.UploadAsync(stream, overwrite: true, cancellationToken);
        _logger.LogInformation("Workflow JSON saved to blob for workflow {WorkflowId}: {BlobPath}", workflowId, blobClient.Uri);
        return true;
    }

    private async Task<bool> TryDeleteFromBlobAsync(Guid workflowId, CancellationToken cancellationToken)
    {
        var blobClient = GetBlobClient(BlobPath(workflowId));
        if (blobClient == null)
            return false;

        await blobClient.DeleteIfExistsAsync(cancellationToken: cancellationToken);
        _logger.LogInformation("Workflow JSON deleted from blob for workflow {WorkflowId}: {BlobPath}", workflowId, blobClient.Uri);
        return true;
    }

    private static string BlobPath(Guid workflowId) => $"Flow Json/{workflowId:N}.json";

    private BlobClient? GetBlobClient(string blobPath)
    {
        var connectionString = ResolveBlobConnectionString();
        if (string.IsNullOrWhiteSpace(connectionString))
            return null;

        var tenantId = _tenantContext.TenantId?.ToString("N").ToLowerInvariant() ?? "default";
        var containerPrefix = ResolveBlobContainerPrefix();
        var containerName = $"{containerPrefix}{tenantId}";

        var service = new BlobServiceClient(connectionString);
        var container = service.GetBlobContainerClient(containerName);
        container.CreateIfNotExists();
        return container.GetBlobClient(blobPath);
    }

    private string? ResolveBlobConnectionString() =>
        _configuration["EzofisBlobStorage:ConnectionString"]
        ?? _configuration["WorkflowJsonStorage:Blob:ConnectionString"]
        ?? _configuration["WorkflowJsonStorage:ConnectionString"];

    private string ResolveBlobContainerPrefix() =>
        (_configuration["EzofisBlobStorage:ContainerPrefix"]
         ?? _configuration["WorkflowJsonStorage:Blob:ContainerPrefix"]
         ?? "ezts").ToLowerInvariant();
}
