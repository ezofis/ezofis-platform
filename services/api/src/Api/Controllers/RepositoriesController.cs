using SaaSApp.Api.Swagger;
using System.Security.Claims;
using System.Text.Json;
using MediatR;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Middleware;
using SaaSApp.Api.Services;
using SaaSApp.Api.Options;
using SaaSApp.Billing.Application.Contracts;
using SaaSApp.Billing.Application.Credits.Commands.UpdateCredit;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure;
using SaaSApp.Repository.Infrastructure.Options;
using SaaSApp.Repository.Infrastructure.Services;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

/// <summary>STATIC document repositories (GUID, repository schema, paged items).</summary>
[ApiController]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
[TypeFilter(typeof(SaaSApp.Api.Services.Mcp.McpDocumentTimelineFilter))]
public sealed class RepositoriesController : ControllerBase
{
    private readonly ITenantProvider _tenantProvider;
    private readonly IStaticRepositoryProvisioner _provisioner;
    private readonly IRepositoryBrowseService _browse;
    private readonly IRepositoryItemQueryService _items;
    private readonly IRepositoryRelatedDocumentsService _relatedDocuments;
    private readonly IRepositoryFileUploadService _fileUpload;
    private readonly IRepositoryArchiveFileUploadService _archiveUpload;
    private readonly IRepositoryStorageSeedService _storageSeed;
    private readonly IRepositoryItemActivityService _itemActivity;
    private readonly IRepositoryItemShareService _itemShares;
    private readonly IEzofisAuthService _authService;
    private readonly IRepositorySecurityService _security;
    private readonly ITenantConnectionStringResolver _connectionResolver;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IRepositoryAiSummaryService _aiSummary;
    private readonly IRepositoryTrashService _trash;
    private readonly IMediator _mediator;
    private readonly ILogger<RepositoriesController> _logger;
    private readonly TenantPilotUserOptions _pilotUserOptions;
    private readonly bool _allowPilotEmailBypass;
    private readonly IRepositoryAutomationService? _automations;

    public RepositoriesController(
        ITenantProvider tenantProvider,
        IStaticRepositoryProvisioner provisioner,
        IRepositoryBrowseService browse,
        IRepositoryItemQueryService items,
        IRepositoryRelatedDocumentsService relatedDocuments,
        IRepositoryFileUploadService fileUpload,
        IRepositoryArchiveFileUploadService archiveUpload,
        IRepositoryStorageSeedService storageSeed,
        IRepositoryItemActivityService itemActivity,
        IRepositoryItemShareService itemShares,
        IEzofisAuthService authService,
        IRepositorySecurityService security,
        ITenantConnectionStringResolver connectionResolver,
        ITenantConnectionProvider connectionProvider,
        IRepositoryAiSummaryService aiSummary,
        IRepositoryTrashService trash,
        IMediator mediator,
        ILogger<RepositoriesController> logger,
        IOptions<TenantPilotUserOptions> pilotUserOptions,
        IOptions<ServiceAuthOptions>? serviceAuth = null,
        IRepositoryAutomationService? automations = null)
    {
        _tenantProvider = tenantProvider;
        _provisioner = provisioner;
        _browse = browse;
        _items = items;
        _relatedDocuments = relatedDocuments;
        _fileUpload = fileUpload;
        _archiveUpload = archiveUpload;
        _storageSeed = storageSeed;
        _itemActivity = itemActivity;
        _itemShares = itemShares;
        _authService = authService;
        _security = security;
        _connectionResolver = connectionResolver;
        _connectionProvider = connectionProvider;
        _aiSummary = aiSummary;
        _trash = trash;
        _mediator = mediator;
        _logger = logger;
        _pilotUserOptions = pilotUserOptions.Value;
        _allowPilotEmailBypass = serviceAuth?.Value.AllowPilotEmailBypass ?? true;
        _automations = automations;
    }

    /// <summary>Seed default storage providers (EZOFIS, GCP, ONEDRIVE) for current tenant.</summary>
    [HttpPost("/api/repositories/storage-providers/seed")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> SeedStorageProviders(CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        await _storageSeed.EnsureDefaultProvidersAsync(tenantId, GetUserId(), cancellationToken);
        var providers = await _storageSeed.ListProvidersAsync(tenantId, cancellationToken);
        return Ok(new { message = "Storage providers seeded.", providers });
    }

    /// <summary>List storage providers and their GUIDs for create-repository body.</summary>
    [HttpGet("/api/repositories/storage-providers")]
    public async Task<IActionResult> ListStorageProviders(CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var providers = await _storageSeed.ListProvidersAsync(tenantId, cancellationToken);
        return Ok(providers);
    }

    /// <summary>
    /// EZOFIS's own Google service account for GCP buckets: the email customers grant Storage Object Admin on their
    /// bucket, so they connect with a bucket name instead of a key file. <c>available</c> false when not set up here.
    /// </summary>
    [HttpGet("/api/repositories/storage-providers/gcp-account")]
    public IActionResult GetGcpPlatformAccount()
    {
        var account = HttpContext.RequestServices.GetRequiredService<IGcpPlatformAccountInfo>();
        return Ok(new { available = account.IsConfigured, email = account.IsConfigured ? account.Email : null });
    }

    /// <summary>
    /// Checks a cloud connector before a folder uses it: writes, reads back and deletes a small check file in
    /// that account (GCP bucket, OneDrive, Google Drive). 200 with <c>succeeded</c> false and the reason on failure.
    /// </summary>
    [HttpPost("/api/repositories/storage-providers/test")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> TestStorageConnection(
        [FromBody] StorageConnectionTestRequest body,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(body.StorageProviderCode) || body.StorageConnectorId is not Guid connectorId)
            return BadRequest(new { error = "storageProviderCode and storageConnectorId are required." });

        var tester = HttpContext.RequestServices.GetRequiredService<IRepositoryStorageConnectionTester>();
        var result = await tester.TestAsync(RequireTenantId(), body.StorageProviderCode, connectorId, cancellationToken);
        return Ok(result);
    }

    /// <summary>
    /// Before changing the storage of a folder that has files: how many files (all versions) and drafts are not on
    /// the chosen storage yet, their size and a rough move time. Also returns a switch already in progress.
    /// </summary>
    [HttpPost("/api/repositories/{id:guid}/storage/switch-preview")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> PreviewStorageSwitch(Guid id, [FromBody] StorageSwitchTarget body, CancellationToken cancellationToken)
    {
        var service = HttpContext.RequestServices.GetRequiredService<IRepositoryStorageSwitchService>();
        try
        {
            var preview = await service.PreviewAsync(id, RequireTenantId(), body, GetUserId(), cancellationToken);
            return preview == null ? NotFound(new { error = "Folder not found." }) : Ok(preview);
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Starts switching a folder's storage in the background. <c>mode</c> "move" copies every file to the new storage
    /// and then switches the folder; "replace" switches now and deletes the old files (needs <c>confirmDeleteCount</c>).
    /// </summary>
    [HttpPost("/api/repositories/{id:guid}/storage/switch")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> StartStorageSwitch(Guid id, [FromBody] StartStorageSwitchRequest body, CancellationToken cancellationToken)
    {
        var service = HttpContext.RequestServices.GetRequiredService<IRepositoryStorageSwitchService>();
        try
        {
            var started = await service.StartAsync(id, RequireTenantId(), body, GetUserId(), cancellationToken);
            return started == null ? NotFound(new { error = "Folder not found." }) : Ok(started);
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>The folder's latest storage switch and its progress; 204 when it never had one.</summary>
    [HttpGet("/api/repositories/{id:guid}/storage/switch")]
    public async Task<IActionResult> GetStorageSwitch(Guid id, CancellationToken cancellationToken)
    {
        var service = HttpContext.RequestServices.GetRequiredService<IRepositoryStorageSwitchService>();
        var latest = await service.GetLatestAsync(id, RequireTenantId(), cancellationToken);
        return latest == null ? NoContent() : Ok(latest);
    }

    [HttpPost("/api/repositories")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Create([FromBody] CreateRepositoryRequest body, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(body.Name))
            return BadRequest(new { error = "name is required." });

        var tenantId = RequireTenantId();
        try
        {
            var result = await _provisioner.CreateRepositoryAsync(body, tenantId, GetUserId(), cancellationToken);
            return CreatedAtAction(nameof(GetById), new { id = result.RepositoryId }, result);
        }
        // Two folders cannot share a name (folders in Trash do not count).
        catch (Npgsql.PostgresException ex) when (ex is
            { SqlState: Npgsql.PostgresErrorCodes.UniqueViolation, ConstraintName: "UX_Repositories_TenantId_Name" })
        {
            return Conflict(new { error = $"A folder named \"{body.Name.Trim()}\" already exists. Choose another name." });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [PublicApi]
    [HttpGet("/api/repositories")]
    public async Task<IActionResult> List(CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var userId = GetUserId();
        var list = await _provisioner.ListRepositoriesAsync(tenantId, cancellationToken, userId, deleted: false);

        // Admin-created repositories are hidden from non-admins by the list above, unless
        // this user was explicitly given access (folder/document security or a share).
        var grantedHidden = new List<RepositorySummaryDto>();
        if (userId is Guid requesterId)
        {
            var visibleIds = list.Select(r => r.Id).ToHashSet();
            var all = await _provisioner.ListRepositoriesAsync(tenantId, cancellationToken, deleted: false);
            foreach (var repo in all.Where(r => !visibleIds.Contains(r.Id)))
            {
                if (await _security.HasExplicitAccessAsync(repo.Id, tenantId, requesterId, cancellationToken))
                    grantedHidden.Add(repo);
            }
        }

        if (IsCurrentUserAdmin())
            return Ok(await WithAutomationsAsync(MergeRepositoryLists(list, grantedHidden), cancellationToken));

        if (userId is null)
            return Ok(Array.Empty<RepositorySummaryDto>());

        var allowedIds = await _security.FilterAccessibleRepositoryIdsAsync(
            list.Select(r => r.Id).ToList(),
            tenantId,
            userId.Value,
            isAdmin: false,
            cancellationToken);
        var allowed = allowedIds.ToHashSet();
        return Ok(await WithAutomationsAsync(MergeRepositoryLists(list.Where(r => allowed.Contains(r.Id)), grantedHidden), cancellationToken));
    }

    /// <summary>N-11: what starts when a document is added, per repository (empty when nothing does).</summary>
    private async Task<IReadOnlyDictionary<Guid, IReadOnlyList<RepositoryAutomationDto>?>> AutomationsAsync(
        IReadOnlyCollection<Guid> repositoryIds, CancellationToken cancellationToken)
    {
        if (_automations is not null)
        {
            try
            {
                return (await _automations.ListAsync(repositoryIds, cancellationToken))
                    .ToDictionary(kv => kv.Key, kv => (IReadOnlyList<RepositoryAutomationDto>?)kv.Value);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // The list must still load.
                _logger.LogWarning(ex, "Repository automations could not be read");
            }
        }
        // Unknown (null), not "none": startsWorkflow is then null and the MCP server asks before adding a document.
        return repositoryIds.Distinct().ToDictionary(id => id, _ => (IReadOnlyList<RepositoryAutomationDto>?)null);
    }

    private async Task<List<RepositorySummaryDto>> WithAutomationsAsync(List<RepositorySummaryDto> list, CancellationToken cancellationToken)
    {
        if (list.Count == 0)
            return list;
        var automations = await AutomationsAsync(list.Select(r => r.Id).ToList(), cancellationToken);
        return list.Select(r => r with { Automations = automations[r.Id] }).ToList();
    }

    [PublicApi]
    [HttpGet("/api/repositories/{id:guid}")]
    public async Task<IActionResult> GetById(
        Guid id,
        [FromQuery] string? shareToken,
        [FromQuery] string? sharedtoken,
        CancellationToken cancellationToken)
    {
        if (await EnsureShareContextAsync(cancellationToken) is { } shareError)
            return shareError;

        var (repoId, _, tenantId) = ResolveItemAccess(id, Guid.Empty);
        if (await EnsureRepositoryAccessAsync(repoId, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } denied)
            return denied;

        var repo = await _provisioner.GetRepositoryAsync(repoId, tenantId, cancellationToken);
        if (repo == null)
            return NotFound();
        var automations = await AutomationsAsync([repo.Id], cancellationToken);
        return Ok(repo with { Automations = automations[repo.Id] });
    }

    /// <summary>Get folder security policies for a repository (Admin configures; TenantUser may read own effective policies).</summary>
    [HttpGet("/api/repositories/{id:guid}/security/folder")]
    public async Task<IActionResult> GetFolderSecurity(
        Guid id,
        [FromQuery] Guid? folderId,
        CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        try
        {
            var result = await _security.GetFolderSecurityAsync(id, tenantId, folderId, cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>Replace folder security policies (Users + Permissions wizard). Admin only.</summary>
    [HttpPut("/api/repositories/{id:guid}/security/folder")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> SaveFolderSecurity(
        Guid id,
        [FromBody] RepositoryFolderSecurityUpsertRequest request,
        CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        try
        {
            var result = await _security.SaveFolderSecurityAsync(id, tenantId, request, GetUserId(), cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>Get document security rules (metadata grant/hide).</summary>
    [HttpGet("/api/repositories/{id:guid}/security/documents")]
    public async Task<IActionResult> GetDocumentSecurity(Guid id, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        try
        {
            var result = await _security.GetDocumentSecurityAsync(id, tenantId, cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>Replace document security rules. Admin only.</summary>
    [HttpPut("/api/repositories/{id:guid}/security/documents")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> SaveDocumentSecurity(
        Guid id,
        [FromBody] RepositoryDocumentSecurityUpsertRequest request,
        CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        try
        {
            var result = await _security.SaveDocumentSecurityAsync(id, tenantId, request, GetUserId(), cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>Creates missing per-repo tables (e.g. stage table) for an existing repository.</summary>
    [HttpPost("/api/repositories/{id:guid}/provision-tables")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> ProvisionTables(Guid id, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        try
        {
            await _provisioner.EnsureRepositoryTablesAsync(id, tenantId, cancellationToken);
            var repo = await _provisioner.GetRepositoryAsync(id, tenantId, cancellationToken);
            return Ok(new
            {
                message = "Repository tables verified.",
                itemsTableName = repo?.ItemsTableName,
                stageTableName = repo?.StageTableName
            });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Update repository name, storage, and/or field definitions (same field shape as create).</summary>
    [HttpPut("/api/repositories/{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Update(Guid id, [FromBody] UpdateRepositoryRequest request, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        try
        {
            var repo = await _provisioner.UpdateRepositoryAsync(id, tenantId, request, GetUserId(), cancellationToken);
            return repo == null ? NotFound() : Ok(repo);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Delete a folder: moves it to Trash (<c>IsDeleted = true</c>). Restore or delete it for good from Trash.</summary>
    [HttpDelete("/api/repositories/{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> MoveToTrash(Guid id, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var moved = await _trash.MoveToTrashAsync(id, tenantId, GetUserId(), cancellationToken);
        return moved ? Ok(new { id, isDeleted = true }) : NotFound(new { error = "Folder not found." });
    }

    /// <summary>Folders in Trash (same shape as the folder list).</summary>
    [HttpGet("/api/repositories/trash")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> ListTrash(CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var list = await _provisioner.ListRepositoriesAsync(tenantId, cancellationToken, GetUserId(), deleted: true);
        return Ok(list);
    }

    /// <summary>Bring a folder back from Trash.</summary>
    [HttpPost("/api/repositories/{id:guid}/restore")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> RestoreFromTrash(Guid id, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var restored = await _trash.RestoreAsync(id, tenantId, GetUserId(), cancellationToken);
        return restored ? Ok(new { id, isDeleted = false }) : NotFound(new { error = "Folder is not in Trash." });
    }

    /// <summary>
    /// Delete a folder in Trash for good: its stored files, rows, items/stage/history tables and the folder itself.
    /// 409 with the failed files when some stored files could not be deleted (the folder then stays in Trash).
    /// </summary>
    [HttpDelete("/api/repositories/{id:guid}/permanent")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> DeletePermanently(
        Guid id,
        [FromQuery(Name = "dry_run")] bool dryRun,
        CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        if (dryRun)
        {
            // N-16: the numbers for "This cannot be undone" confirmations; deletes nothing.
            var preview = await _trash.PreviewPurgeAsync(id, tenantId, cancellationToken);
            return preview is null
                ? NotFound(new { error = "Folder is not in Trash." })
                : Ok(new
                {
                    dryRun = true,
                    id = preview.RepositoryId,
                    name = preview.Name,
                    documents = preview.Documents,
                    storedFiles = preview.StoredFiles,
                    firstIds = preview.FirstDocuments.Select(d => d.Id),
                    firstNames = preview.FirstDocuments.Select(d => d.Name ?? d.Id.ToString()),
                    firstDocuments = preview.FirstDocuments,
                    blocked = preview.Blocked,
                });
        }
        try
        {
            var result = await _trash.PurgeAsync(id, tenantId, cancellationToken);
            if (!result.Found)
                return NotFound(new { error = "Folder is not in Trash." });
            if (!result.Purged)
                return Conflict(new
                {
                    error = $"{result.FailedFiles.Count} stored file(s) could not be deleted. The folder is still in Trash; try again.",
                    filesDeleted = result.FilesDeleted,
                    failedFiles = result.FailedFiles,
                });
            return Ok(new { id, deleted = true, filesDeleted = result.FilesDeleted });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Folder fields and browse paths for this repository (driven by RepositoryFields).
    /// The last IncludeInFolderStructure level (archive file name) is omitted — it is not a folder;
    /// clicking the level before last lists files.
    /// </summary>
    [HttpGet("/api/repositories/{id:guid}/browse/structure")]
    public async Task<IActionResult> BrowseStructure(Guid id, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } denied)
            return denied;
        return await Browse(async () => await _browse.GetBrowseStructureAsync(id, tenantId, cancellationToken));
    }

    /// <summary>Next tree level. parentFilters JSON keys from GET .../browse/structure (not fixed field names).</summary>
    [HttpGet("/api/repositories/{id:guid}/browse/children")]
    public async Task<IActionResult> BrowseChildren(
        Guid id,
        [FromQuery] BrowseFolderQuery query,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } denied)
            return denied;
        var filters = ParseParentFilters(query.ParentFilters);
        var userId = GetUserId();
        var isAdmin = IsCurrentUserAdmin();
        return await Browse(async () =>
            await _browse.GetBrowseChildrenAsync(
                id, tenantId, query.PathId, filters, query.Page, query.PageSize, query.Search,
                userId, isAdmin, cancellationToken));
    }

    /// <summary>Group items by any folder field name; parentFilters JSON for drill-down context.</summary>
    [HttpGet("/api/repositories/{id:guid}/browse/groups/{fieldName}")]
    public async Task<IActionResult> BrowseGroups(
        Guid id,
        string fieldName,
        [FromQuery] BrowseFolderQuery query,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } denied)
            return denied;
        var filters = ParseParentFilters(query.ParentFilters);
        var userId = GetUserId();
        var isAdmin = IsCurrentUserAdmin();
        return await Browse(async () =>
            await _browse.GetBrowseGroupsAsync(
                id, tenantId, fieldName, filters, query.Page, query.PageSize, query.Search,
                userId, isAdmin, cancellationToken));
    }

    /// <summary>Allowed filter keys for GET .../items (per repository fields + standard columns).</summary>
    [PublicApi]
    [HttpGet("/api/repositories/{id:guid}/items/filter-fields")]
    public async Task<IActionResult> GetItemFilterFields(Guid id, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } denied)
            return denied;
        try
        {
            var schema = await _items.GetItemListFilterSchemaAsync(id, tenantId, cancellationToken);
            return Ok(schema);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Bottom file list (paged). Prefer <c>POST .../items/query</c> for multi-value filters
    /// (JSON arrays in GET query strings are often corrupted by spaces/encoding).
    /// </summary>
    [PublicApi]
    [HttpGet("/api/repositories/{id:guid}/items")]
    public async Task<IActionResult> ListItems(Guid id, [FromQuery] RepositoryItemListQuery query, CancellationToken cancellationToken)
    {
        if (await EnsureShareContextAsync(cancellationToken) is { } shareError)
            return shareError;

        var (repoId, tenantId) = ResolveRepositoryAccess(id);
        if (await EnsureRepositoryAccessAsync(repoId, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } denied)
            return denied;
        try
        {
            var normalized = ApplyShareFiltersToQuery(NormalizeItemListQuery(query));
            var result = await _items.ListItemsAsync(repoId, tenantId, normalized, cancellationToken);
            result = await ApplyItemListSecurityAsync(repoId, tenantId, result, cancellationToken);
            return Ok(result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Same as GET items, but filters are in the JSON body (recommended for multi-select).
    /// Sample body:
    /// <code>
    /// {
    ///   "filters": { "Supplier": ["CHAMPION INDUSTRIAL SUPPLY", "Gerrie Logistics Services Ltd"] },
    ///   "page": 1,
    ///   "pageSize": 50
    /// }
    /// </code>
    /// </summary>
    [PublicApi]
    [HttpPost("/api/repositories/{id:guid}/items/query")]
    public async Task<IActionResult> QueryItems(
        Guid id,
        [FromBody] RepositoryItemQueryRequest request,
        CancellationToken cancellationToken)
    {
        if (await EnsureShareContextAsync(cancellationToken) is { } shareError)
            return shareError;

        var (repoId, tenantId) = ResolveRepositoryAccess(id);
        if (await EnsureRepositoryAccessAsync(repoId, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } denied)
            return denied;
        try
        {
            var query = ApplyShareFiltersToQuery(ToItemListQuery(request));
            var result = await _items.ListItemsAsync(repoId, tenantId, query, cancellationToken);
            result = await ApplyItemListSecurityAsync(repoId, tenantId, result, cancellationToken);
            return Ok(result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    [PublicApi]
    [HttpGet("/api/repositories/{id:guid}/items/facets/{fieldName}")]
    public async Task<IActionResult> Facets(
        Guid id,
        string fieldName,
        [FromQuery] string? scopeFilters = null,
        [FromQuery] int limit = 100,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } denied)
            return denied;
        try
        {
            var facets = await _items.GetFacetsAsync(id, tenantId, fieldName, scopeFilters, limit, cancellationToken);
            return Ok(facets);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    [PublicApi]
    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}")]
    public async Task<IActionResult> GetItem(
        Guid id,
        Guid itemId,
        [FromQuery] string? shareToken,
        [FromQuery] string? sharedtoken,
        CancellationToken cancellationToken)
    {
        if (await EnsureShareContextAsync(cancellationToken) is { } shareError)
            return shareError;

        var (repoId, resolvedItemId, tenantId) = ResolveItemAccess(id, itemId);
        try
        {
            var item = await _items.GetItemAsync(repoId, tenantId, resolvedItemId, cancellationToken);
            if (item == null)
                return NotFound();
            if (await EnsureItemAccessAsync(repoId, tenantId, RepositorySecurityFieldMap.FromDetail(item), RepositorySecurityPermissions.View, cancellationToken) is { } denied)
                return denied;
            return Ok(item);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Related documents across all tenant repositories for the open file.
    /// FE sends only repositoryId + itemId. Backend matches folder-structure fields
    /// (<c>IncludeInFolderStructure</c>): with 3 levels, any 2 matching fields is enough.
    /// </summary>
    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/related")]
    [ProducesResponseType(typeof(RepositoryRelatedDocumentsResultDto), StatusCodes.Status200OK)]
    public async Task<IActionResult> GetRelatedDocuments(
        Guid id,
        Guid itemId,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 50,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } deniedRepo)
            return deniedRepo;

        try
        {
            var source = await _items.GetItemAsync(id, tenantId, itemId, cancellationToken);
            if (source == null)
                return NotFound();
            if (await EnsureItemAccessAsync(id, tenantId, RepositorySecurityFieldMap.FromDetail(source), RepositorySecurityPermissions.View, cancellationToken) is { } deniedItem)
                return deniedItem;

            var result = await _relatedDocuments.GetRelatedAsync(id, tenantId, itemId, page, pageSize, cancellationToken);
            if (result == null)
                return NotFound();

            result = await ApplyRelatedDocumentsSecurityAsync(tenantId, result, cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Exact related documents (match candidates). Does not persist.
    /// No field → all repository fields with values. With field(s) → only those.
    /// Optional <c>value</c> overrides the source value when a single field is specified.
    /// Score = matchedFields / totalFields × 100; only rows with score ≥ 50 are returned.
    /// </summary>
    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/related-exact")]
    [ProducesResponseType(typeof(RepositoryRelatedDocumentsResultDto), StatusCodes.Status200OK)]
    public async Task<IActionResult> GetRelatedDocumentsExact(
        Guid id,
        Guid itemId,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 50,
        [FromQuery] string? field = null,
        [FromQuery] string? fields = null,
        [FromQuery] string? value = null,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } deniedRepo)
            return deniedRepo;

        try
        {
            var source = await _items.GetItemAsync(id, tenantId, itemId, cancellationToken);
            if (source == null)
                return NotFound();
            if (await EnsureItemAccessAsync(id, tenantId, RepositorySecurityFieldMap.FromDetail(source), RepositorySecurityPermissions.View, cancellationToken) is { } deniedItem)
                return deniedItem;

            var fieldList = ParseRelatedExactFields(field, fields);
            var result = await _relatedDocuments.GetRelatedExactAsync(
                id,
                tenantId,
                itemId,
                page,
                pageSize,
                fieldList,
                value,
                cancellationToken);
            if (result == null)
                return NotFound();

            result = await ApplyRelatedDocumentsSecurityAsync(tenantId, result, cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Saved related documents for this source item (latest replace-on-save set).
    /// Call when opening an item to show previously linked related docs.
    /// </summary>
    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/related-saved")]
    [ProducesResponseType(typeof(RepositorySavedRelatedDocumentsResultDto), StatusCodes.Status200OK)]
    public async Task<IActionResult> GetSavedRelatedDocuments(
        Guid id,
        Guid itemId,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } deniedRepo)
            return deniedRepo;

        try
        {
            var source = await _items.GetItemAsync(id, tenantId, itemId, cancellationToken);
            if (source == null)
                return NotFound();
            if (await EnsureItemAccessAsync(id, tenantId, RepositorySecurityFieldMap.FromDetail(source), RepositorySecurityPermissions.View, cancellationToken) is { } deniedItem)
                return deniedItem;

            var result = await _relatedDocuments.GetSavedRelatedAsync(id, tenantId, itemId, cancellationToken);
            if (result == null)
                return NotFound();

            result = await ApplySavedRelatedDocumentsSecurityAsync(tenantId, result, cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Replace saved related documents for this source item with the selected matches.
    /// Previous links for this ItemId + RepositoryId are removed; only the new set remains.
    /// </summary>
    [HttpPut("/api/repositories/{id:guid}/items/{itemId:guid}/related-saved")]
    [ProducesResponseType(typeof(RepositorySavedRelatedDocumentsResultDto), StatusCodes.Status200OK)]
    public async Task<IActionResult> SaveRelatedDocuments(
        Guid id,
        Guid itemId,
        [FromBody] SaveRepositoryRelatedDocumentsRequest request,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } deniedRepo)
            return deniedRepo;

        try
        {
            var source = await _items.GetItemAsync(id, tenantId, itemId, cancellationToken);
            if (source == null)
                return NotFound();
            if (await EnsureItemAccessAsync(id, tenantId, RepositorySecurityFieldMap.FromDetail(source), RepositorySecurityPermissions.View, cancellationToken) is { } deniedItem)
                return deniedItem;

            var result = await _relatedDocuments.SaveRelatedAsync(
                id,
                tenantId,
                itemId,
                request,
                GetUserId(),
                cancellationToken);
            if (result == null)
                return NotFound();

            result = await ApplySavedRelatedDocumentsSecurityAsync(tenantId, result, cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    private static IReadOnlyList<string>? ParseRelatedExactFields(string? field, string? fields)
    {
        var list = new List<string>();
        void Add(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw))
                return;
            foreach (var part in raw.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                if (!string.IsNullOrWhiteSpace(part))
                    list.Add(part);
            }
        }

        Add(field);
        Add(fields);
        return list.Count == 0 ? null : list.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    /// <summary>
    /// Return the cached AI summary, or generate and cache it via agents <c>/chat</c>
    /// (<c>intent=summary</c>). Uses item <c>ocr_text</c> when present; otherwise sends blob <c>filepath</c>.
    /// </summary>
    [HttpPost("/api/repositories/{repositoryId:guid}/items/{itemId:guid}/ai-summary")]
    public async Task<IActionResult> GetAiSummary(
        Guid repositoryId,
        Guid itemId,
        CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        try
        {
            var summary = await _aiSummary.GetOrGenerateAsync(
                repositoryId,
                tenantId,
                itemId,
                cancellationToken);

            var creditConsumed = false;
            if (summary.WasGenerated)
            {
                try
                {
                    var creditResult = await _mediator.Send(
                        new UpdateCreditCommand(
                            tenantId,
                            GetUserId(),
                            new CreditUpdateRequest(
                                "Document Summary",
                                "DocumentSummary",
                                ActivityCreditTypes.RepositoryItem(repositoryId, itemId),
                                0,
                                $"AI summary for item {itemId}",
                                // 1 credit per 2,000 tokens the summary agent used.
                                ActivityCreditTypes.CreditsForTokens(summary.Usage),
                                InputTokens: summary.Usage?.InputTokens,
                                OutputTokens: summary.Usage?.OutputTokens,
                                TotalTokens: summary.Usage?.Tokens)),
                        cancellationToken);
                    creditConsumed = creditResult.Status == CreditUpdateStatus.Success;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    _logger.LogWarning(
                        ex,
                        "AI summary was saved for item {ItemId}, but Document Summary credit could not be consumed",
                        itemId);
                }
            }

            return Ok(new { output = summary.Output, creditConsumed });
        }
        catch (KeyNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return StatusCode(
                StatusCodes.Status502BadGateway,
                new { error = "AI summary service timed out." });
        }
        catch (HttpRequestException ex)
        {
            return StatusCode(
                StatusCodes.Status502BadGateway,
                new { error = ex.Message });
        }
    }

    /// <summary>Structured document workspace (panels + line items) for filename click detail view.</summary>
    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/workspace")]
    public async Task<IActionResult> GetItemWorkspace(
        Guid id,
        Guid itemId,
        [FromQuery] string? shareToken,
        [FromQuery] string? sharedtoken,
        CancellationToken cancellationToken)
    {
        if (await EnsureShareContextAsync(cancellationToken) is { } shareError)
            return shareError;

        var (repoId, resolvedItemId, tenantId) = ResolveItemAccess(id, itemId);
        try
        {
            var workspace = await _items.GetItemWorkspaceAsync(repoId, tenantId, resolvedItemId, cancellationToken);
            if (workspace == null)
                return NotFound();
            if (await EnsureItemAccessAsync(repoId, tenantId, RepositorySecurityFieldMap.FromWorkspace(workspace), RepositorySecurityPermissions.View, cancellationToken) is { } denied)
                return denied;
            return Ok(workspace);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Invite a person to a repository file — same shareToken flow as workflow share.
    /// Returns <c>shareUrl</c> (emailed) with <c>shareToken</c>, <c>email</c>, <c>isnew</c>.
    /// Guest: preview → set-password / social-login / login, then open file with shareToken.
    /// <c>action</c>: 0 = Can View, 1 = Can Edit (upload).
    /// </summary>
    [HttpPost("/api/repositories/{id:guid}/items/{itemId:guid}/share")]
    [ProducesResponseType(typeof(CreateRepositoryItemShareResult), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> ShareItem(
        Guid id,
        Guid itemId,
        [FromBody] CreateRepositoryItemShareRequest request,
        [FromServices] SaaSApp.Api.Services.Licensing.LicenseApplyService licenses,
        CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var userId = GetUserId();
        if (userId == null || userId == Guid.Empty)
            return Unauthorized(new { error = "User id is required." });

        if (request.AddToUserList
            && await SaaSApp.Api.Services.Licensing.ShareUserLimit.CheckAsync(licenses, tenantId, cancellationToken) is { } limitError)
        {
            return BadRequest(new { error = limitError, code = "user_limit_reached" });
        }

        try
        {
            var result = await _itemShares.CreateShareAsync(
                tenantId, id, itemId, userId.Value, request, cancellationToken);
            return CreatedAtAction(nameof(GetItem), new { id, itemId }, result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Share a live filtered view of this repository with an external user.
    /// Recipient can open only this folder and only documents matching <c>filters</c>
    /// (same JSON as items list). New matching files appear automatically.
    /// Example: <c>{"filters":"{\"Supplier\":\"APC-T001\"}"}</c> or body filters object.
    /// </summary>
    [HttpPost("/api/repositories/{id:guid}/share-filter")]
    [ProducesResponseType(typeof(CreateRepositoryItemShareResult), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> ShareFilter(
        Guid id,
        [FromBody] CreateRepositoryFilterShareRequest request,
        CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var userId = GetUserId();
        if (userId == null || userId == Guid.Empty)
            return Unauthorized(new { error = "User id is required." });

        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } denied)
            return denied;

        try
        {
            var result = await _itemShares.CreateFilterShareAsync(
                tenantId, id, userId.Value, request, cancellationToken);
            return StatusCode(StatusCodes.Status201Created, result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>Files shared with the logged-in user (their email). Returns share tokens to reopen without the email link.</summary>
    [HttpGet("/api/repositories/shared-with-me")]
    [ProducesResponseType(typeof(IReadOnlyList<SharedWithMeItemDto>), StatusCodes.Status200OK)]
    public async Task<IActionResult> ListSharedWithMe(CancellationToken cancellationToken)
    {
        var email = GetUserEmail();
        if (string.IsNullOrWhiteSpace(email))
            return Unauthorized(new { error = "Logged-in user email is required to list shared files." });

        var shares = await _itemShares.ListSharesForRecipientAsync(email, cancellationToken);
        return Ok(shares);
    }

    /// <summary>Anonymous share link preview (before login).</summary>
    [HttpGet("/api/repositories/share/{shareToken}/preview")]
    [AllowAnonymous]
    [ProducesResponseType(typeof(RepositoryItemSharePreviewDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetSharePreview(string shareToken, CancellationToken cancellationToken)
    {
        var preview = await _itemShares.GetPreviewAsync(shareToken, cancellationToken);
        return preview == null ? NotFound(new { error = "Share link not found or expired." }) : Ok(preview);
    }

    /// <summary>Send an OTP only when the email is the address this share was sent to.</summary>
    [HttpPost("/api/repositories/share/{shareToken}/otp")]
    [AllowAnonymous]
    public async Task<IActionResult> RequestShareOtp(
        string shareToken,
        [FromBody] RequestSignInviteOtpDto request,
        CancellationToken cancellationToken)
    {
        try
        {
            await _itemShares.RequestShareOtpAsync(shareToken, request.Email, cancellationToken);
            return Ok(new { sent = true });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message, sent = false });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Verify the share OTP and return a login access token for repository APIs.</summary>
    [HttpPost("/api/repositories/share/{shareToken}/otp/verify")]
    [AllowAnonymous]
    [ProducesResponseType(typeof(LoginSuccess), StatusCodes.Status200OK)]
    public async Task<IActionResult> VerifyShareOtp(
        string shareToken,
        [FromBody] VerifySignInviteOtpDto request,
        CancellationToken cancellationToken)
    {
        try
        {
            var session = await _authService.CompleteShareInviteOtpAsync(
                shareToken, request.Email, request.Otp, cancellationToken);
            return Ok(session);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Unauthorized(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Revoke an active share (sharer only).</summary>
    [HttpDelete("/api/repositories/share/{shareId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> RevokeShare(Guid shareId, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var userId = GetUserId();
        if (userId == null || userId == Guid.Empty)
            return Unauthorized();

        var revoked = await _itemShares.RevokeShareAsync(shareId, tenantId, userId.Value, cancellationToken);
        return revoked ? NoContent() : NotFound(new { error = "Share not found or already revoked." });
    }

    /// <summary>People this file is shared with (active shares, one row per person).</summary>
    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/shares")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    [ProducesResponseType(typeof(IReadOnlyList<RepositoryItemShareListItemDto>), StatusCodes.Status200OK)]
    public async Task<IActionResult> ListItemShares(Guid id, Guid itemId, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var userId = GetUserId();
        if (userId == null || userId == Guid.Empty)
            return Unauthorized();

        var shares = await _itemShares.ListSharesForItemAsync(tenantId, id, itemId, userId.Value, cancellationToken);
        return Ok(shares);
    }

    /// <summary>
    /// Change a file share (person who shared it only): <c>action</c> 1 = can edit, 0 = view only, and/or
    /// <c>expiresAtUtc</c>. Workflow request shares are changed through the workflow request instead.
    /// </summary>
    [HttpPatch("/api/repositories/share/{shareId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    [ProducesResponseType(typeof(RepositoryItemShareListItemDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> UpdateShare(
        Guid shareId,
        [FromBody] UpdateRepositoryItemShareRequest request,
        CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var userId = GetUserId();
        if (userId == null || userId == Guid.Empty)
            return Unauthorized();

        var existing = await _itemShares.GetManageableShareAsync(shareId, tenantId, userId.Value, cancellationToken);
        if (existing == null)
            return NotFound(new { error = "Share not found or already revoked." });
        if (existing.WorkflowInstanceId != null)
            return BadRequest(new { error = "This share belongs to a workflow request. Change it from the request." });

        try
        {
            var updated = await _itemShares.UpdateShareAsync(shareId, tenantId, userId.Value, request, cancellationToken);
            return updated == null
                ? NotFound(new { error = "Share not found or already revoked." })
                : Ok(updated);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/timeline")]
    public async Task<IActionResult> GetItemTimeline(
        Guid id,
        Guid itemId,
        [FromQuery] string? shareToken,
        [FromQuery] string? sharedtoken,
        CancellationToken cancellationToken)
    {
        if (await EnsureShareContextAsync(cancellationToken) is { } shareError)
            return shareError;

        var (repoId, resolvedItemId, tenantId) = ResolveItemAccess(id, itemId);
        var timeline = await _itemActivity.GetTimelineAsync(repoId, tenantId, resolvedItemId, cancellationToken);
        return timeline == null ? NotFound() : Ok(timeline);
    }

    /// <summary>
    /// Version family of this file: every non-deleted file in the same folder with the same base
    /// name (<c>invoice.pdf</c>, <c>invoice_v2.pdf</c>, …), oldest first, limited to the ones the
    /// caller may view. 403 when the caller may not view the opened file itself.
    /// </summary>
    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/versions")]
    public async Task<IActionResult> GetItemVersions(
        Guid id,
        Guid itemId,
        [FromQuery] string? shareToken,
        [FromQuery] string? sharedtoken,
        CancellationToken cancellationToken)
    {
        if (await EnsureShareContextAsync(cancellationToken) is { } shareError)
            return shareError;

        var (repoId, resolvedItemId, tenantId) = ResolveItemAccess(id, itemId);
        var versionService = HttpContext.RequestServices.GetRequiredService<IRepositoryItemVersionService>();
        try
        {
            var family = await versionService.GetVersionFamilyAsync(repoId, tenantId, resolvedItemId, cancellationToken);
            if (family == null)
                return NotFound();

            var opened = family.Versions.FirstOrDefault(v => v.Id == resolvedItemId);
            if (opened != null
                && await EnsureItemAccessAsync(repoId, tenantId, opened.SecurityFields, RepositorySecurityPermissions.View, cancellationToken) is { } denied)
            {
                return denied;
            }

            // A file share covers only the shared file, not its other versions.
            if (RepositoryShareContext.TryGet(HttpContext, out var share) && share is { IsFilterShare: false })
                return Ok(family with { Versions = family.Versions.Where(v => v.Id == resolvedItemId).ToList() });

            if (IsCurrentUserAdmin() || RepositoryShareContext.TryGet(HttpContext, out _))
                return Ok(family);

            var userId = GetUserId();
            if (userId is null)
                return Unauthorized(new { error = "User id is required." });

            var visible = await _security.FilterAccessibleItemsAsync(
                repoId,
                tenantId,
                userId.Value,
                isAdmin: false,
                family.Versions,
                v => v.SecurityFields,
                RepositorySecurityPermissions.View,
                cancellationToken);
            return Ok(family with { Versions = visible });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Ticket raised for this file (if any): reference, current stage, assignee, and full history
    /// (Request initiated / Approved / Forwarded / …). Separate from workspace.
    /// </summary>
    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/ticket")]
    public async Task<IActionResult> GetItemTicket(
        Guid id,
        Guid itemId,
        [FromQuery] string? shareToken,
        [FromQuery] string? sharedtoken,
        CancellationToken cancellationToken)
    {
        if (await EnsureShareContextAsync(cancellationToken) is { } shareError)
            return shareError;

        var (repoId, resolvedItemId, tenantId) = ResolveItemAccess(id, itemId);
        var ticket = await _itemActivity.GetTicketAsync(repoId, tenantId, resolvedItemId, cancellationToken);
        return ticket == null ? NotFound() : Ok(ticket);
    }

    [HttpPost("/api/repositories/{id:guid}/items/{itemId:guid}/timeline")]
    public async Task<IActionResult> AddItemTimelineEvent(
        Guid id,
        Guid itemId,
        [FromBody] AddRepositoryItemTimelineEventRequest request,
        CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        try
        {
            var evt = await _itemActivity.AddTimelineEventAsync(id, tenantId, itemId, request, GetUserId(), cancellationToken);
            return evt == null ? NotFound() : Ok(evt);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/comments")]
    public async Task<IActionResult> GetItemComments(
        Guid id,
        Guid itemId,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 50,
        [FromQuery] string? shareToken = null,
        [FromQuery] string? sharedtoken = null,
        CancellationToken cancellationToken = default)
    {
        if (await EnsureShareContextAsync(cancellationToken) is { } shareError)
            return shareError;

        var (repoId, resolvedItemId, tenantId) = ResolveItemAccess(id, itemId);
        var comments = await _itemActivity.GetCommentsAsync(repoId, tenantId, resolvedItemId, page, pageSize, cancellationToken);
        return comments == null ? NotFound() : Ok(comments);
    }

    [HttpPost("/api/repositories/{id:guid}/items/{itemId:guid}/comments")]
    public async Task<IActionResult> AddItemComment(
        Guid id,
        Guid itemId,
        [FromBody] AddRepositoryItemCommentRequest request,
        CancellationToken cancellationToken)
    {
        var userId = GetUserId();
        if (userId == null)
            return Unauthorized(new { error = "User id is required to post a comment." });

        var tenantId = RequireTenantId();
        try
        {
            var result = await _itemActivity.AddCommentAsync(id, tenantId, itemId, request, userId.Value, cancellationToken);
            if (result == null)
                return NotFound();

            return Created($"/api/repositories/{id:D}/items/{itemId:D}/comments/{result.CommentId:D}", result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [HttpPost("/api/repositories/{id:guid}/items")]
    public async Task<IActionResult> CreateItem(Guid id, [FromBody] CreateRepositoryItemRequest request, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.Upload, cancellationToken) is { } denied)
            return denied;
        var itemId = await _items.CreateItemAsync(id, tenantId, request, GetUserId(), cancellationToken);
        return CreatedAtAction(nameof(GetItem), new { id, itemId }, new { itemId });
    }

    /// <summary>
    /// Soft-delete a repository file by item id (<c>is_deleted = true</c>).
    /// The row and blob stay so timeline, shares, and sign history still resolve. Lists omit the item.
    /// </summary>
    [HttpDelete("/api/repositories/{id:guid}/items/{itemId:guid}")]
    public async Task<IActionResult> DeleteItem(
        Guid id,
        Guid itemId,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        try
        {
            var item = await _items.GetItemAsync(id, tenantId, itemId, cancellationToken);
            if (item == null)
                return NotFound();

            if (await EnsureItemAccessAsync(id, tenantId, RepositorySecurityFieldMap.FromDetail(item), RepositorySecurityPermissions.Delete, cancellationToken) is { } denied)
                return denied;

            var deleted = await _items.SoftDeleteItemAsync(id, tenantId, itemId, GetUserId(), cancellationToken);
            if (!deleted)
                return NotFound();

            return Ok(new { itemId, isDeleted = true });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Metadata edit history (newest first): one entry per save with each changed field's old and new value.
    /// The same edits also appear on GET .../timeline as <c>eventType = "metadata"</c>.
    /// </summary>
    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/metadata/history")]
    public async Task<IActionResult> GetItemMetadataHistory(
        Guid id,
        Guid itemId,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.View, cancellationToken) is { } denied)
            return denied;
        try
        {
            var history = await _itemActivity.GetMetadataHistoryAsync(id, tenantId, itemId, cancellationToken);
            return history == null ? NotFound() : Ok(history);
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Update metadata on an existing item (after upload). Body = JSON object, same keys as upload metadata.
    /// Fields whose value changed are saved to metadata history (old → new) and returned in <c>changes</c>.
    /// </summary>
    [HttpPatch("/api/repositories/{id:guid}/items/{itemId:guid}/metadata")]
    public async Task<IActionResult> UpdateItemMetadata(
        Guid id,
        Guid itemId,
        [FromBody] JsonElement body,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.EditMetadata, cancellationToken) is { } denied)
            return denied;
        try
        {
            var metadata = ParseMetadataBody(body);
            if (metadata.Count == 0)
                return BadRequest(new { error = "metadata JSON object with at least one field is required." });

            var result = await _items.UpdateItemMetadataAsync(
                id, tenantId, itemId, metadata, GetUserId(), cancellationToken, recordHistory: true);
            if (result == null)
                return NotFound();

            var item = await _items.GetItemAsync(id, tenantId, itemId, cancellationToken);
            return Ok(new
            {
                result.ItemId,
                result.UpdatedFieldCount,
                changeId = result.ChangeId,
                changes = result.Changes ?? Array.Empty<RepositoryItemMetadataChangeDto>(),
                item
            });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Upload a file into the repository's folder structure (multipart). The folders come from the repository fields
    /// marked as folder levels, filled from the metadata JSON you send (required for the mandatory levels).
    /// </summary>
    // Storage layout (not in the public description): ezts{tenantId}/archive/{repositoryName}/{folder fields}/{file}.ext;
    // folder levels are fields with IncludeInFolderStructure, the file name comes from the highest metadata level above them.
    [PublicApi]
    [SaaSApp.Api.Filters.RequiresCredits]
    [HttpPost("/api/repositories/{id:guid}/items/upload-archive")]
    [SaaSApp.Api.Services.AuditLog.AuditDocumentUpload]
    [DisableRequestSizeLimit]
    [RequestFormLimits(MultipartBodyLengthLimit = 104_857_600)]
    public async Task<IActionResult> UploadItemArchive(
        Guid id,
        IFormFile? file,
        [FromForm] Guid? workflowId,
        [FromForm] int? processId,
        [FromForm] Guid? instanceId,
        [FromForm] int? transactionId,
        [FromForm] string? storageProviderCode,
        [FromForm] string? metadata,
        CancellationToken cancellationToken = default)
    {
        if (file == null || file.Length == 0)
            return BadRequest(new { error = "file is required." });

        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.Upload, cancellationToken) is { } denied)
            return denied;
        try
        {
            var mergedMetadata = RepositoryFormMetadataCollector.ToMetadataJson(
                RepositoryFormMetadataCollector.Collect(metadata, EnumerateExtraFormFields()));

            await using var stream = file.OpenReadStream();
            var request = new RepositoryUploadItemRequest(
                stream,
                file.FileName,
                file.ContentType,
                workflowId,
                processId,
                instanceId,
                transactionId,
                storageProviderCode,
                file.Length,
                mergedMetadata);

            var result = await _archiveUpload.UploadItemAsync(id, tenantId, request, GetUserId(), cancellationToken);
            return CreatedAtAction(nameof(GetItem), new { id, itemId = result.ItemId }, result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (NotSupportedException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Upload a file into the repository (multipart, flat path). Optionally link to workflow via workflowId + processId and/or instanceId.</summary>
    [PublicApi]
    [SaaSApp.Api.Filters.RequiresCredits]
    [HttpPost("/api/repositories/{id:guid}/items/upload")]
    [SaaSApp.Api.Services.AuditLog.AuditDocumentUpload]
    [DisableRequestSizeLimit]
    [RequestFormLimits(MultipartBodyLengthLimit = 104_857_600)]
    public async Task<IActionResult> UploadItem(
        Guid id,
        IFormFile? file,
        [FromForm] Guid? workflowId,
        [FromForm] int? processId,
        [FromForm] Guid? instanceId,
        [FromForm] int? transactionId,
        [FromForm] string? storageProviderCode,
        [FromForm] string? metadata,
        CancellationToken cancellationToken = default)
    {
        if (file == null || file.Length == 0)
            return BadRequest(new { error = "file is required." });

        var tenantId = RequireTenantId();
        if (await EnsureRepositoryAccessAsync(id, tenantId, RepositorySecurityPermissions.Upload, cancellationToken) is { } denied)
            return denied;
        try
        {
            var mergedMetadata = RepositoryFormMetadataCollector.ToMetadataJson(
                RepositoryFormMetadataCollector.Collect(metadata, EnumerateExtraFormFields()));

            await using var stream = file.OpenReadStream();
            var request = new RepositoryUploadItemRequest(
                stream,
                file.FileName,
                file.ContentType,
                workflowId,
                processId,
                instanceId,
                transactionId,
                storageProviderCode,
                file.Length,
                mergedMetadata);

            var result = await _fileUpload.UploadItemAsync(id, tenantId, request, GetUserId(), cancellationToken);
            return CreatedAtAction(nameof(GetItem), new { id, itemId = result.ItemId }, result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (NotSupportedException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Download or inline-view the item file from storage (EZOFIS blob or local fallback).</summary>
    [PublicApi]
    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/file")]
    public async Task<IActionResult> GetItemFile(
        Guid id,
        Guid itemId,
        [FromQuery] string disposition = "inline",
        [FromQuery] string? shareToken = null,
        [FromQuery] string? sharedtoken = null,
        [FromQuery] bool retained = false,
        [FromQuery] Guid? workflowId = null,
        [FromQuery] Guid? instanceId = null,
        CancellationToken cancellationToken = default)
    {
        if (await EnsureShareContextAsync(cancellationToken) is { } shareError)
            return shareError;

        var (repoId, resolvedItemId, tenantId) = ResolveItemAccess(id, itemId);
        var includeRetained = await AllowRetainedAsync(retained);
        var inline = string.Equals(disposition, "inline", StringComparison.OrdinalIgnoreCase);
        // The cache key is per user, so a file opened through a request stays cached for that user only.
        var cache = HttpContext.RequestServices.GetRequiredService<IMemoryCache>();
        var cacheKey = ItemFileCacheKey(repoId, resolvedItemId, tenantId);

        // A large PDF is read page by page: many Range requests for the same file. The first
        // one checks access in the database; the next ones, for a short while, go straight to storage.
        if (cacheKey != null
            && Request.Headers.ContainsKey("Range")
            && cache.TryGetValue(cacheKey, out CachedItemFile? known)
            && known != null)
        {
            var storage = HttpContext.RequestServices.GetRequiredService<IRepositoryFileStorage>();
            if (known.Length is { } total
                && TryParseSingleRange(Request.Headers.Range.ToString(), total, out var start, out var count))
            {
                // One storage request for exactly these bytes (no separate properties call).
                var bytes = await storage.ReadRangeAsync(
                    tenantId, known.FilePath, known.Storage, start, count, cancellationToken);
                Response.StatusCode = StatusCodes.Status206PartialContent;
                Response.ContentType = known.ContentType;
                Response.Headers.AcceptRanges = "bytes";
                Response.Headers.ContentRange = $"bytes {start}-{start + bytes.Length - 1}/{total}";
                Response.ContentLength = bytes.Length;
                await Response.Body.WriteAsync(bytes, cancellationToken);
                return new EmptyResult();
            }

            var cachedStream = await storage.OpenReadAsync(tenantId, known.FilePath, known.Storage, cancellationToken);
            return new FileStreamResult(cachedStream, known.ContentType)
            {
                FileDownloadName = inline ? null : known.FileName,
                EnableRangeProcessing = true
            };
        }

        try
        {
            var item = await _items.GetItemAsync(repoId, tenantId, resolvedItemId, cancellationToken, includeRetained);
            if (item == null)
                return NotFound();
            var itemFields = RepositorySecurityFieldMap.FromDetail(item);
            if (await EnsureItemAccessAsync(
                    repoId,
                    tenantId,
                    itemFields,
                    RepositorySecurityPermissions.Download,
                    cancellationToken) is { } denied
                && !await CanOpenAsRequestAttachmentAsync(
                    repoId, tenantId, resolvedItemId, itemFields, workflowId, instanceId, cancellationToken))
                return denied;

            var content = await _items.OpenItemFileAsync(repoId, tenantId, resolvedItemId, cancellationToken, includeRetained);
            if (content == null)
                return NotFound();

            // PII folders: users without the PII Redaction grant get a server-redacted copy.
            if (await TryServePiiRedactedFileAsync(repoId, tenantId, item, content, disposition, cancellationToken)
                is { } redacted)
                return redacted;

            if (cacheKey != null && !string.IsNullOrWhiteSpace(item.FilePath))
            {
                cache.Set(
                    cacheKey,
                    new CachedItemFile(
                        item.FilePath,
                        StorageRef.From(item.StorageProviderCode, item.StorageProviderId),
                        content.ContentType,
                        content.FileName,
                        content.Stream.CanSeek ? content.Stream.Length : null),
                    ItemFileCacheTtl);
            }

            return new FileStreamResult(content.Stream, content.ContentType)
            {
                FileDownloadName = inline ? null : content.FileName,
                EnableRangeProcessing = true
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Repository security said no; the file may still open when it was asked for from a workflow
    /// request the user can open and is attached to that request (see <see cref="WorkflowAttachmentFileAccess"/>).
    /// Not for share links, and a document security Hide rule still wins. PII redaction is applied
    /// afterwards as for any other reader.
    /// </summary>
    private async Task<bool> CanOpenAsRequestAttachmentAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        IReadOnlyDictionary<string, string?> itemFields,
        Guid? workflowId,
        Guid? instanceId,
        CancellationToken cancellationToken)
    {
        if (workflowId is not { } wfId || instanceId is not { } instId)
            return false;
        if (RepositoryShareContext.TryGet(HttpContext, out var share) && share != null)
            return false;
        if (GetUserId() is not { } userId)
            return false;

        try
        {
            if (await _security.IsItemHiddenAsync(repositoryId, tenantId, userId, isAdmin: false, itemFields, cancellationToken))
                return false;

            var services = HttpContext.RequestServices;
            var tables = services.GetRequiredService<IDynamicTableRepository>();
            return await WorkflowAttachmentFileAccess.CanOpenAsync(
                services.GetRequiredService<IWorkflowSecurityService>(),
                ct => tables.GetAttachmentsAsync(wfId, instId, ct),
                userId,
                wfId,
                instId,
                repositoryId,
                itemId,
                cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // An unknown workflow or a missing attachments table is a "no", never a 500.
            _logger.LogWarning(ex, "Request attachment access check failed for item {ItemId} on instance {InstanceId}.", itemId, instId);
            return false;
        }
    }

    private static readonly TimeSpan ItemFileCacheTtl = TimeSpan.FromMinutes(2);

    /// <summary>Where an item's file is, once the caller was allowed to read it unredacted.</summary>
    private sealed record CachedItemFile(
        string FilePath, StorageRef Storage, string ContentType, string FileName, long? Length);

    /// <summary>Largest range answered with one direct storage read; bigger ones use the streamed path.</summary>
    private const int MaxDirectRangeBytes = 8 * 1024 * 1024;

    /// <summary>Parses one <c>bytes=a-b</c> (or <c>bytes=a-</c>) range inside the file.</summary>
    private static bool TryParseSingleRange(string header, long total, out long start, out int count)
    {
        start = 0;
        count = 0;
        if (string.IsNullOrWhiteSpace(header) || !header.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase)
            || header.Contains(','))
            return false;
        var parts = header[6..].Split('-', 2);
        if (parts.Length != 2 || !long.TryParse(parts[0], out start) || start < 0 || start >= total)
            return false;
        var end = total - 1;
        if (parts[1].Length > 0 && (!long.TryParse(parts[1], out end) || end < start))
            return false;
        end = Math.Min(end, total - 1);
        var length = end - start + 1;
        if (length > MaxDirectRangeBytes)
            return false;
        count = (int)length;
        return true;
    }

    /// <summary>
    /// Per signed-in user and file version (the <c>v</c> query value). Share links are not cached:
    /// their access is checked on every request.
    /// </summary>
    private string? ItemFileCacheKey(Guid repositoryId, Guid itemId, Guid tenantId)
    {
        if (RepositoryShareContext.TryGet(HttpContext, out var share) && share != null)
            return null;
        if (GetUserId() is not { } userId)
            return null;
        var version = Request.Query["v"].ToString();
        return $"repo-item-file:{tenantId:N}:{repositoryId:N}:{itemId:N}:{userId:N}:{version}";
    }

    /// <summary>Same order as ListRepositoriesAsync: active first, then by name.</summary>
    private static List<RepositorySummaryDto> MergeRepositoryLists(
        IEnumerable<RepositorySummaryDto> visible,
        IReadOnlyList<RepositorySummaryDto> granted) =>
        granted.Count == 0
            ? visible.ToList()
            : visible.Concat(granted)
                .OrderBy(r => !string.Equals(r.Status, "Active", StringComparison.OrdinalIgnoreCase))
                .ThenBy(r => r.Name, StringComparer.Ordinal)
                .ToList();

    private static IReadOnlyDictionary<string, string> ParseMetadataBody(JsonElement body)
    {
        if (body.ValueKind == JsonValueKind.Object && body.TryGetProperty("metadata", out var nested)
            && nested.ValueKind == JsonValueKind.Object)
        {
            return RepositoryMetadataParser.Parse(nested.GetRawText());
        }

        if (body.ValueKind == JsonValueKind.Object)
            return RepositoryMetadataParser.Parse(body.GetRawText());

        throw new ArgumentException("Request body must be a JSON object, e.g. {\"Supplier\":\"Acme\",\"InvoiceNumber\":\"INV-1\"}.");
    }

    private static RepositoryItemListQuery NormalizeItemListQuery(RepositoryItemListQuery query)
    {
        if (string.IsNullOrWhiteSpace(query.Filters))
            return query;

        var filters = query.Filters.Trim();
        // Query-string clients sometimes send still-encoded JSON.
        if (filters.Contains('%', StringComparison.Ordinal))
        {
            try
            {
                filters = Uri.UnescapeDataString(filters);
            }
            catch (UriFormatException)
            {
                // keep original
            }
        }

        return new RepositoryItemListQuery
        {
            Filters = filters,
            Search = query.Search,
            DateFrom = query.DateFrom,
            DateTo = query.DateTo,
            SortBy = query.SortBy,
            SortOrder = query.SortOrder,
            Page = query.Page,
            PageSize = query.PageSize,
            SkipTotal = query.SkipTotal,
            Cursor = query.Cursor
        };
    }

    private static RepositoryItemListQuery ToItemListQuery(RepositoryItemQueryRequest request)
    {
        string? filtersJson = null;
        if (request.Filters is { } filters && filters.ValueKind == JsonValueKind.Object)
            filtersJson = filters.GetRawText();
        else if (!string.IsNullOrWhiteSpace(request.FiltersJson))
            filtersJson = request.FiltersJson;

        return new RepositoryItemListQuery
        {
            Filters = filtersJson,
            Search = request.Search,
            DateFrom = request.DateFrom,
            DateTo = request.DateTo,
            SortBy = request.SortBy ?? "documentDate",
            SortOrder = request.SortOrder ?? "desc",
            Page = request.Page <= 0 ? 1 : request.Page,
            PageSize = request.PageSize <= 0 ? 50 : request.PageSize,
            SkipTotal = request.SkipTotal,
            Cursor = request.Cursor
        };
    }

    private static IReadOnlyDictionary<string, string> ParseParentFilters(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        try
        {
            var dict = JsonSerializer.Deserialize<Dictionary<string, string>>(json);
            if (dict == null)
                return new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

            return dict
                .Where(kv => !string.IsNullOrWhiteSpace(kv.Key) && !string.IsNullOrWhiteSpace(kv.Value))
                .ToDictionary(kv => kv.Key.Trim(), kv => kv.Value.Trim(), StringComparer.OrdinalIgnoreCase);
        }
        catch (JsonException ex)
        {
            throw new ArgumentException(
                $"parentFilters must be a JSON object, e.g. {{\"Supplier\":\"Acme Supplies\"}}. {ex.Message}");
        }
    }

    private IEnumerable<KeyValuePair<string, string?>> EnumerateExtraFormFields()
    {
        if (!Request.HasFormContentType)
            yield break;

        foreach (var key in Request.Form.Keys)
        {
            if (string.IsNullOrWhiteSpace(key))
                continue;

            yield return new KeyValuePair<string, string?>(key, Request.Form[key].ToString());
        }
    }

    private async Task<IActionResult> Browse<T>(Func<Task<T>> task)
    {
        try
        {
            return Ok(await task());
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Returns the server-redacted file when the folder has PII redaction on and the caller has no
    /// explicit PII Redaction grant (share-link viewers included). Null = serve the
    /// original as before: redaction off, explicit grant, an Admin, or the tenant pilot
    /// service account (AI extraction). Never falls back to the original: a file type that cannot be redacted gets
    /// 403 and a failed redaction gets 503.
    /// </summary>
    /// <summary>
    /// Archived and binned documents are hidden everywhere. An admin may still open one from the retention screens
    /// (<c>?retained=true</c>) to check it before unarchiving, restoring or deleting it; never through a share link.
    /// </summary>
    private async Task<bool> AllowRetainedAsync(bool retained)
    {
        if (!retained || (RepositoryShareContext.TryGet(HttpContext, out var share) && share != null))
            return false;
        var authorization = HttpContext.RequestServices.GetRequiredService<IAuthorizationService>();
        return (await authorization.AuthorizeAsync(User, AuthorizationPolicies.Admin)).Succeeded;
    }

    private async Task<IActionResult?> TryServePiiRedactedFileAsync(
        Guid repositoryId,
        Guid tenantId,
        RepositoryItemDetailDto item,
        RepositoryItemFileContent content,
        string disposition,
        CancellationToken cancellationToken)
    {
        var repo = await _provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken);
        if (repo is not { PiiRedactionEnabled: true })
            return LogPiiOriginal(item.Id, "PII redaction is off for this folder");

        var isShareViewer = RepositoryShareContext.TryGet(HttpContext, out var share) && share != null;
        var userId = GetUserId();
        if (!isShareViewer && userId is { } uid)
        {
            if (IsTenantPilotServiceUser())
                return LogPiiOriginal(item.Id, "caller is the tenant pilot service account");
            if (IsAdminUser())
                return LogPiiOriginal(item.Id, "caller is an Admin");
            if (await _security.HasExplicitPermissionAsync(
                    repositoryId, tenantId, uid, RepositorySecurityPermissions.PiiRedaction, cancellationToken))
                return LogPiiOriginal(item.Id, "caller has the PII Redaction grant");
        }

        var redactor = HttpContext.RequestServices.GetRequiredService<IPiiRedactedFileService>();
        if (!redactor.CanRedact(content.FileName ?? item.FileName, content.ContentType))
        {
            // Fail closed: a file type we cannot redact is never sent unredacted.
            await content.Stream.DisposeAsync();
            return StatusCode(StatusCodes.Status403Forbidden, new
            {
                error = "This file type cannot be redacted, so it can only be opened by users with the PII Redaction permission."
            });
        }

        // Values to hide: this document's metadata for the folder's selected PII fields.
        var selected = new HashSet<Guid>(repo.PiiRedactionFieldIds ?? Array.Empty<Guid>());
        var values = repo.Fields
            .Where(field => selected.Contains(field.Id))
            .Select(field =>
                item.Fields.TryGetValue(field.SqlColumnName, out var bySql) && bySql != null ? bySql
                : item.Fields.TryGetValue(field.Name, out var byName) ? byName
                : null)
            .Select(value => value?.ToString()?.Trim())
            .Where(value => !string.IsNullOrEmpty(value))
            .Select(value => value!)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        var piiFields = HttpContext.RequestServices.GetRequiredService<IRepositoryPiiFieldService>();
        var labels = (await piiFields.GetRedactionLabelsAsync(repositoryId, tenantId, cancellationToken)
                      ?? Array.Empty<PiiRedactionLabelDto>())
            .Select(label => label.DisplayName)
            .ToList();

        byte[] original;
        await using (var stream = content.Stream)
        await using (var buffer = new MemoryStream())
        {
            await stream.CopyToAsync(buffer, cancellationToken);
            original = buffer.ToArray();
        }

        try
        {
            var fileName = content.FileName ?? item.FileName ?? "document";
            var redacted = await redactor.RedactAsync(
                original, fileName, content.ContentType, values, labels, cancellationToken);
            Response.Headers["X-Pii-Redacted"] = "true";
            Response.Headers.CacheControl = "no-store";
            var inline = string.Equals(disposition, "inline", StringComparison.OrdinalIgnoreCase);
            // Same file name as the original (PDF stays PDF, JPEG stays JPEG).
            return File(redacted.Content, redacted.ContentType, inline ? null : fileName);
        }
        catch (PiiRedactionUnavailableException ex)
        {
            _logger.LogWarning(ex, "PII redaction failed for item {ItemId} in repository {RepositoryId}.", item.Id, repositoryId);
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = ex.Message });
        }
    }

    /// <summary>Records why a PII folder file went out unredacted (no document values logged).</summary>
    private IActionResult? LogPiiOriginal(Guid itemId, string reason)
    {
        _logger.LogInformation("PII: original file served for item {ItemId}: {Reason}", itemId, reason);
        return null;
    }

    /// <summary>The caller holds the admin role (Admin; TenantAdmin on a token issued before the merge): they see PII folders' original files.</summary>
    private bool IsAdminUser() =>
        User.Claims.Any(c => (c.Type == "role" || c.Type == ClaimTypes.Role)
                             && SaaSApp.Users.Domain.Entities.User.IsAdminRole(c.Value));

    /// <summary>The tenant pilot account the AP / OCR agents sign in with.</summary>
    private bool IsTenantPilotServiceUser()
    {
        var email = GetUserEmail();
        var pilotEmail = _pilotUserOptions.Email?.Trim();
        if (string.IsNullOrWhiteSpace(pilotEmail))
            pilotEmail = "pilot@ezofis.com";
        return !string.IsNullOrWhiteSpace(email)
               && string.Equals(email.Trim(), pilotEmail, StringComparison.OrdinalIgnoreCase);
    }

    private Guid RequireTenantId() =>
        _tenantProvider.GetTenantId() ?? throw new InvalidOperationException("Tenant context is required (X-Tenant-Id).");

    /// <summary>Applies share context from optional shareToken / sharedtoken query or X-Share-Token header.</summary>
    private async Task<IActionResult?> EnsureShareContextAsync(CancellationToken cancellationToken) =>
        await RepositoryShareContextApplicator.TryApplyAsync(
            HttpContext,
            _itemShares,
            _connectionResolver,
            _connectionProvider,
            cancellationToken);

    private (Guid RepositoryId, Guid ItemId, Guid TenantId) ResolveItemAccess(Guid repositoryId, Guid itemId)
    {
        if (RepositoryShareContext.TryGet(HttpContext, out var share) && share != null)
        {
            var resolvedItemId = share.IsFilterShare
                ? itemId
                : share.SourceItemId ?? itemId;
            return (share.SourceRepositoryId, resolvedItemId, share.SourceTenantId);
        }

        return (repositoryId, itemId, RequireTenantId());
    }

    private (Guid RepositoryId, Guid TenantId) ResolveRepositoryAccess(Guid repositoryId)
    {
        if (RepositoryShareContext.TryGet(HttpContext, out var share) && share != null)
            return (share.SourceRepositoryId, share.SourceTenantId);

        return (repositoryId, RequireTenantId());
    }

    private RepositoryItemListQuery ApplyShareFiltersToQuery(RepositoryItemListQuery query)
    {
        if (!RepositoryShareContext.TryGet(HttpContext, out var share)
            || share == null
            || !share.IsFilterShare
            || string.IsNullOrWhiteSpace(share.FiltersJson))
        {
            return query;
        }

        // Filter share is locked to the invited filters (live matching set).
        return new RepositoryItemListQuery
        {
            Filters = share.FiltersJson,
            Search = query.Search,
            DateFrom = query.DateFrom,
            DateTo = query.DateTo,
            SortBy = query.SortBy,
            SortOrder = query.SortOrder,
            Page = query.Page,
            PageSize = query.PageSize,
            SkipTotal = query.SkipTotal,
            Cursor = query.Cursor
        };
    }

    private bool IsCurrentUserAdmin()
    {
        if (User.Claims.Any(c =>
            (c.Type == ClaimTypes.Role || c.Type == "role") &&
            (string.Equals(c.Value, "Admin", StringComparison.OrdinalIgnoreCase) ||
             string.Equals(c.Value, "Administrator", StringComparison.OrdinalIgnoreCase))))
            return true;

        // The platform's AI service (service token, svc=agents) is unrestricted inside its tenant.
        if (User.HasClaim("svc", "agents"))
            return true;

        // Transitional: matching the pilot email still grants access until ServiceAuth:AllowPilotEmailBypass is false.
        return SaaSApp.SharedKernel.Security.PilotUserBypass.Applies(
            GetUserEmail(),
            SaaSApp.SharedKernel.Security.PilotUserBypass.ResolvePilotEmail(_pilotUserOptions.Email),
            _allowPilotEmailBypass);
    }

    /// <summary>Share-token viewers skip ACL. Admin and tenant pilot skip. TenantUser must pass permission.</summary>
    private async Task<IActionResult?> EnsureRepositoryAccessAsync(
        Guid repositoryId,
        Guid tenantId,
        string permission,
        CancellationToken cancellationToken)
    {
        if (RepositoryShareContext.TryGet(HttpContext, out var share) && share != null)
            return null;
        if (IsCurrentUserAdmin())
            return null;

        var userId = GetUserId();
        if (userId is null)
            return Unauthorized(new { error = "User id is required." });

        var allowed = await _security.CanAccessRepositoryAsync(
            repositoryId, tenantId, userId.Value, isAdmin: false, permission, cancellationToken);
        return allowed
            ? null
            : StatusCode(StatusCodes.Status403Forbidden, new { error = "You do not have access to this repository." });
    }

    private async Task<IActionResult?> EnsureItemAccessAsync(
        Guid repositoryId,
        Guid tenantId,
        IReadOnlyDictionary<string, string?> fields,
        string permission,
        CancellationToken cancellationToken)
    {
        if (RepositoryShareContext.TryGet(HttpContext, out var share) && share != null)
        {
            if (share.IsFilterShare)
            {
                if (!ItemMatchesShareFilters(fields, share.FiltersJson))
                    return StatusCode(StatusCodes.Status403Forbidden, new { error = "You do not have access to this document." });
                return null;
            }

            // Item and dashboard shares: allowed within shared repository (item share resolves to SourceItemId).
            return null;
        }
        if (IsCurrentUserAdmin())
            return null;

        var userId = GetUserId();
        if (userId is null)
            return Unauthorized(new { error = "User id is required." });

        var allowed = await _security.CanAccessItemAsync(
            repositoryId, tenantId, userId.Value, isAdmin: false, fields, permission, cancellationToken);
        return allowed
            ? null
            : StatusCode(StatusCodes.Status403Forbidden, new { error = "You do not have access to this document." });
    }

    private async Task<RepositoryRelatedDocumentsResultDto> ApplyRelatedDocumentsSecurityAsync(
        Guid tenantId,
        RepositoryRelatedDocumentsResultDto result,
        CancellationToken cancellationToken)
    {
        if (IsCurrentUserAdmin() || result.Data.Count == 0)
            return result;

        var userId = GetUserId();
        if (userId is null)
            return result with { Data = Array.Empty<RepositoryRelatedDocumentDto>(), TotalCount = 0 };

        var allowed = new List<RepositoryRelatedDocumentDto>();
        foreach (var group in result.Data.GroupBy(x => x.RepositoryId))
        {
            var filtered = await _security.FilterAccessibleItemsAsync(
                group.Key,
                tenantId,
                userId.Value,
                isAdmin: false,
                group.ToList(),
                FromRelatedDocument,
                RepositorySecurityPermissions.View,
                cancellationToken);
            allowed.AddRange(filtered);
        }

        return result with
        {
            Data = allowed
                .OrderByDescending(x => x.MatchScore)
                .ThenByDescending(x => x.CreatedAtUtc)
                .ToList(),
            TotalCount = allowed.Count
        };
    }

    private async Task<RepositorySavedRelatedDocumentsResultDto> ApplySavedRelatedDocumentsSecurityAsync(
        Guid tenantId,
        RepositorySavedRelatedDocumentsResultDto result,
        CancellationToken cancellationToken)
    {
        if (IsCurrentUserAdmin() || result.Data.Count == 0)
            return result;

        var userId = GetUserId();
        if (userId is null)
            return result with { Data = Array.Empty<RepositorySavedRelatedDocumentDto>(), TotalCount = 0 };

        var allowed = new List<RepositorySavedRelatedDocumentDto>();
        foreach (var group in result.Data.GroupBy(x => x.RelatedRepositoryId))
        {
            var filtered = await _security.FilterAccessibleItemsAsync(
                group.Key,
                tenantId,
                userId.Value,
                isAdmin: false,
                group.ToList(),
                FromSavedRelatedDocument,
                RepositorySecurityPermissions.View,
                cancellationToken);
            allowed.AddRange(filtered);
        }

        return result with
        {
            Data = allowed
                .OrderByDescending(x => x.CreatedAtUtc)
                .ToList(),
            TotalCount = allowed.Count
        };
    }

    private static IReadOnlyDictionary<string, string?> FromRelatedDocument(RepositoryRelatedDocumentDto item) =>
        new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase)
        {
            ["ItemId"] = item.Id.ToString("D"),
            ["Id"] = item.Id.ToString("D"),
            ["FileName"] = item.FileName,
            ["FileType"] = item.FileType,
            ["DocumentType"] = item.DocumentType,
            ["Supplier"] = item.Supplier,
            ["PoNumber"] = item.PoNumber,
            ["PONumber"] = item.PoNumber,
            ["InvoiceNumber"] = item.InvoiceNumber,
            ["InvoiceNo"] = item.InvoiceNumber
        };

    private static IReadOnlyDictionary<string, string?> FromSavedRelatedDocument(RepositorySavedRelatedDocumentDto item) =>
        new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase)
        {
            ["ItemId"] = item.RelatedItemId.ToString("D"),
            ["Id"] = item.RelatedItemId.ToString("D"),
            ["FileName"] = item.FileName,
            ["FileType"] = item.FileType,
            ["DocumentType"] = item.DocumentType,
            ["Supplier"] = item.Supplier,
            ["PoNumber"] = item.PoNumber,
            ["PONumber"] = item.PoNumber,
            ["InvoiceNumber"] = item.InvoiceNumber,
            ["InvoiceNo"] = item.InvoiceNumber
        };

    private async Task<PagedResult<RepositoryItemListDto>> ApplyItemListSecurityAsync(
        Guid repositoryId,
        Guid tenantId,
        PagedResult<RepositoryItemListDto> result,
        CancellationToken cancellationToken)
    {
        if (RepositoryShareContext.TryGet(HttpContext, out var share) && share != null)
        {
            if (share.IsDashboardShare)
            {
                // Dashboard share: guest may browse all documents in the shared repository.
                return result;
            }

            if (share.IsFilterShare)
            {
                // Live filter share: keep documents that match invited filters (new files included).
                var matched = result.Data
                    .Where(i => ItemMatchesShareFilters(RepositorySecurityFieldMap.FromListItem(i), share.FiltersJson))
                    .ToList();
                return result with
                {
                    Data = matched,
                    TotalCount = result.TotalSkipped ? result.TotalCount : matched.Count
                };
            }

            var sharedOnly = result.Data.Where(i => i.Id == share.SourceItemId).ToList();
            return result with { Data = sharedOnly, TotalCount = sharedOnly.Count };
        }

        if (IsCurrentUserAdmin())
            return result;

        var userId = GetUserId();
        if (userId is null)
            return result with { Data = Array.Empty<RepositoryItemListDto>(), TotalCount = 0 };

        var filtered = await _security.FilterAccessibleItemsAsync(
            repositoryId,
            tenantId,
            userId.Value,
            isAdmin: false,
            result.Data,
            RepositorySecurityFieldMap.FromListItem,
            RepositorySecurityPermissions.View,
            cancellationToken);

        return result with
        {
            Data = filtered,
            TotalCount = result.TotalSkipped ? result.TotalCount : filtered.Count
        };
    }

    private static bool ItemMatchesShareFilters(
        IReadOnlyDictionary<string, string?> fields,
        string? filtersJson)
    {
        if (string.IsNullOrWhiteSpace(filtersJson))
            return false;

        IReadOnlyDictionary<string, IReadOnlyList<string>> filters;
        try
        {
            filters = RepositoryItemFilterHelper.ParseItemFilters(filtersJson);
        }
        catch (ArgumentException)
        {
            return false;
        }

        if (filters.Count == 0)
            return false;

        foreach (var (field, values) in filters)
        {
            if (values.Count == 0)
                continue;

            fields.TryGetValue(field, out var actual);
            if (actual is null)
            {
                foreach (var kv in fields)
                {
                    if (string.Equals(kv.Key, field, StringComparison.OrdinalIgnoreCase))
                    {
                        actual = kv.Value;
                        break;
                    }
                }
            }

            var left = actual?.Trim() ?? string.Empty;
            if (!values.Any(v => string.Equals(left, v?.Trim(), StringComparison.OrdinalIgnoreCase)))
                return false;
        }

        return true;
    }

    private Guid? GetUserId()
    {
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub") ?? User.FindFirstValue("oid");
        return Guid.TryParse(raw, out var id) ? id : null;
    }

    private string? GetUserEmail() =>
        User.FindFirstValue("email")
        ?? User.FindFirstValue(ClaimTypes.Email)
        ?? User.FindFirstValue("http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress");
}

/// <summary>POST body for <c>/api/repositories/{id}/items/query</c> (multi-value filters safe).</summary>
public sealed class RepositoryItemQueryRequest
{
    /// <summary>JSON object, e.g. <c>{ "Supplier": ["A", "B"], "Status": "Verifier" }</c>.</summary>
    public JsonElement? Filters { get; init; }

    /// <summary>Optional alternate to <see cref="Filters"/> when sending filters as a JSON string.</summary>
    public string? FiltersJson { get; init; }

    public string? Search { get; init; }
    public DateTime? DateFrom { get; init; }
    public DateTime? DateTo { get; init; }
    public string? SortBy { get; init; }
    public string? SortOrder { get; init; }
    public int Page { get; init; } = 1;
    public int PageSize { get; init; } = 50;
    public bool SkipTotal { get; init; }
    public string? Cursor { get; init; }
}
