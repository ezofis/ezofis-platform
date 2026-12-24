using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Storage;

namespace SaaSApp.Repository.Infrastructure.Services;

public sealed class RepositoryArchiveFileUploadService : IRepositoryArchiveFileUploadService
{
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IStaticRepositoryProvisioner _provisioner;
    private readonly IRepositoryStorageSeedService _storageSeed;
    private readonly IRepositoryFileStorage _fileStorage;
    private readonly IRepositoryFolderService _folderService;
    private readonly RepositoryWorkflowAttachService _workflowAttach;

    public RepositoryArchiveFileUploadService(
        ITenantConnectionProvider connectionProvider,
        IStaticRepositoryProvisioner provisioner,
        IRepositoryStorageSeedService storageSeed,
        IRepositoryFileStorage fileStorage,
        IRepositoryFolderService folderService,
        RepositoryWorkflowAttachService workflowAttach)
    {
        _connectionProvider = connectionProvider;
        _provisioner = provisioner;
        _storageSeed = storageSeed;
        _fileStorage = fileStorage;
        _folderService = folderService;
        _workflowAttach = workflowAttach;
    }

    public async Task<RepositoryArchiveUploadItemResult> UploadItemAsync(
        Guid repositoryId,
        Guid tenantId,
        RepositoryUploadItemRequest request,
        Guid? userId,
        CancellationToken cancellationToken = default)
    {
        if (request.FileStream == null || !request.FileStream.CanRead)
            throw new ArgumentException("File stream is required.");

        if (string.IsNullOrWhiteSpace(request.FileName))
            throw new ArgumentException("File name is required.");

        request = request with
        {
            FileName = RepositoryFileNameHelper.EnsureExtension(
                request.FileName,
                request.ContentType)
        };

        var repo = await _provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken)
            ?? throw new InvalidOperationException("Repository not found.");

        ValidateWorkflowArgs(request);

        if (request.WorkflowId is Guid wfId && request.InstanceId is Guid instId)
            await _workflowAttach.ValidateInstanceAsync(wfId, instId, cancellationToken);

        var itemId = Guid.NewGuid();
        var storageProviderId = await _storageSeed.ResolveStorageProviderIdAsync(
            tenantId,
            repo.StorageProviderId,
            string.IsNullOrWhiteSpace(request.StorageProviderCode) ? null : request.StorageProviderCode,
            cancellationToken);

        var providers = await _storageSeed.ListProvidersAsync(tenantId, cancellationToken);
        var providerCode = providers.First(p => p.Id == storageProviderId).Code;
        var storage = StorageRef.From(providerCode, storageProviderId);

        var fieldValues = new Dictionary<string, string>(
            RepositoryItemFilterHelper.ParseMetadataJson(request.Metadata),
            StringComparer.OrdinalIgnoreCase);

        if (fieldValues.Count == 0 && !RepositoryMetadataParser.HasNoValues(request.Metadata))
        {
            throw new ArgumentException(
                "metadata was provided but no values were parsed. Send valid JSON in form field 'metadata', e.g. " +
                "{\"Supplier\":\"Acme\",\"PoNumber\":\"PO-1\",\"InvoiceNumber\":\"12335\"}.");
        }

        // Apply before mandatory/folder checks so a ticket reference number can satisfy a naming
        // field (e.g. Expense Request Number) that is not present on the stage row.
        ApplyOriginalFileNameToFilenameField(repo.Fields, fieldValues, request.FileName);
        RepositoryNamingFieldMetadataInjector.ApplyFallbackIfMissing(
            repo.Fields,
            fieldValues,
            request.NamingFieldFallback,
            request.FileName);

        var folderFieldDefs = repo.Fields
            .Where(f => f.IncludeInFolderStructure)
            .OrderBy(f => f.Level)
            .ThenBy(f => f.OrderId ?? int.MaxValue)
            .ToList();

        RepositoryArchiveFileNameResolver.EnsureMandatoryNamingMetadata(
            repo.Fields,
            fieldValues,
            request.AllowIncompleteFolderMetadata);

        Guid? leafFolderId = null;
        IReadOnlyList<string> folderNames;
        string repositoryName;

        if (folderFieldDefs.Count == 0)
        {
            // Repositories without folder-structure fields still archive under the repository root.
            folderNames = Array.Empty<string>();
            repositoryName = repo.Name;
        }
        else
        {
            var folderPath = await _folderService.ResolveOrCreateFolderPathAsync(
                repositoryId,
                tenantId,
                fieldValues,
                userId,
                cancellationToken,
                request.AllowIncompleteFolderMetadata)
                ?? throw new InvalidOperationException("Folder structure could not be resolved.");

            leafFolderId = folderPath.LeafFolderId == Guid.Empty ? null : folderPath.LeafFolderId;
            folderNames = folderPath.FolderNames;
            repositoryName = folderPath.RepositoryName;
        }

        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        // The staged name is the "File name" field when a repository has one (same column), so it can lose or
        // change the extension ("Sample Mail", "Sample Mail.pdf" for Sample Mail.eml). The copied file's own
        // extension wins, then the content type, so an email is never filed as .pdf.
        var originalFileName = RepositoryFilePathHelper.MatchSourceExtension(
            request.FileName, request.ContentType, request.SourceStoragePath);

        var archiveBaseFileName = request.KeepOriginalFileName
            ? RepositoryArchiveFileNameResolver.OriginalBaseFileName(originalFileName)
            : RepositoryArchiveFileNameResolver.ResolveArchiveBaseFileName(
                repo.Fields,
                fieldValues,
                originalFileName);

        // Same folder + same name as a file already there: the folder's version strategy decides the name
        // (name_v2, name_yyyyMMdd_HHmmss, or the same name with the earlier file trashed).
        var versionStrategy = repo.VersionStrategy;
        var baseFileName = RepositoryVersionStrategy.FamilyBaseName(archiveBaseFileName, versionStrategy);
        var (fileVersion, existingVersionIds) = await RepositoryItemVersionResolver.ResolveVersionAsync(
            connection,
            repo.ItemsTableName,
            tenantId,
            repositoryId,
            leafFolderId,
            baseFileName,
            versionStrategy,
            cancellationToken);

        var versionedFileName = RepositoryVersionStrategy.BuildFileName(
            baseFileName, fileVersion, versionStrategy, DateTime.UtcNow);

        var storageRelativePath = RepositoryVersionStrategy.BuildArchivePath(
            repositoryName,
            folderNames,
            archiveBaseFileName,
            versionedFileName,
            fileVersion,
            versionStrategy);

        var copyInsideStorage = !string.IsNullOrWhiteSpace(request.SourceStoragePath)
            && string.Equals(request.SourceStorageProviderCode, providerCode, StringComparison.OrdinalIgnoreCase);

        var relativePath = copyInsideStorage
            ? await _fileStorage.CopyAsync(
                tenantId,
                request.SourceStoragePath!,
                storageRelativePath,
                storage,
                cancellationToken)
            : await _fileStorage.SaveAsync(
                tenantId,
                repositoryId,
                itemId,
                request.FileName,
                request.FileStream,
                storage,
                storageRelativePath,
                cancellationToken);

        var fileSize = request.FileSize is > 0 and <= int.MaxValue
            ? (int?)request.FileSize
            : request.FileStream.CanSeek && request.FileStream.Length <= int.MaxValue
                ? (int)request.FileStream.Length
                : null;

        var createRequest = new CreateRepositoryItemRequest(
            storageProviderId,
            relativePath,
            RepositoryFilePathHelper.EnsureFileNameHasExtension(versionedFileName, request.ContentType, relativePath),
            request.ContentType,
            fileSize,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            leafFolderId,
            request.InstanceId,
            fieldValues,
            fileVersion);

        await RepositoryItemInsertHelper.InsertItemAsync(
            connection, repo, tenantId, repositoryId, itemId, storageProviderId, createRequest, userId, cancellationToken);

        if (RepositoryVersionStrategy.IsReplace(versionStrategy))
        {
            await RepositoryItemVersionResolver.TrashReplacedItemsAsync(
                connection, repo.ItemsTableName, tenantId, repositoryId, existingVersionIds, userId, cancellationToken);
        }

        var workflowAttached = false;
        if (request.WorkflowId is Guid workflowId && request.InstanceId is Guid workflowInstanceId)
        {
            await _workflowAttach.AttachAsync(
                workflowId,
                workflowInstanceId,
                request.TransactionId,
                repositoryId,
                itemId,
                createRequest.FileName!,
                relativePath,
                fileSize,
                request.ContentType,
                userId,
                stepInstanceId: null,
                cancellationToken);
            workflowAttached = true;
        }

        return new RepositoryArchiveUploadItemResult(
            itemId,
            createRequest.FileName!,
            relativePath,
            providerCode,
            fileVersion,
            leafFolderId ?? Guid.Empty,
            folderNames,
            repositoryName,
            workflowAttached,
            request.WorkflowId,
            request.ProcessId,
            request.InstanceId);
    }

    private static void ApplyOriginalFileNameToFilenameField(
        IReadOnlyList<RepositoryFieldDto> fields,
        Dictionary<string, string> fieldValues,
        string? originalFileName)
    {
        if (string.IsNullOrWhiteSpace(originalFileName))
            return;

        var folderFields = RepositoryFolderStructureHelper.OrderFolderFields(
            fields.Where(f => f.IncludeInFolderStructure));
        var namingField = RepositoryArchiveFileNameResolver.ResolveNamingField(allFields: fields, folderFields);
        if (namingField == null || !RepositoryArchiveFileNameResolver.IsOriginalFileNameField(namingField))
            return;

        var fileName = Path.GetFileName(originalFileName.Trim());
        if (string.IsNullOrWhiteSpace(fileName))
            return;

        if (!string.IsNullOrWhiteSpace(namingField.SqlColumnName))
            fieldValues[namingField.SqlColumnName.Trim()] = fileName;
        else
            fieldValues[namingField.Name.Trim()] = fileName;
    }

    private static void ValidateWorkflowArgs(RepositoryUploadItemRequest request)
    {
        var hasWorkflow = request.WorkflowId.HasValue;
        var hasInstance = request.InstanceId.HasValue;

        if (!hasWorkflow && !hasInstance)
            return;

        if (!hasWorkflow)
            throw new ArgumentException("workflowId is required when linking to a workflow.");

        if (!hasInstance)
            throw new ArgumentException("instanceId is required when workflowId is provided (use the WorkflowInstances.Id GUID, not legacy process id).");
    }
}
