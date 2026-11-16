using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Signed, expiring links to one repository file, for Python agents reading documents in cloud folders
/// (GCP / OneDrive / Google Drive). The token names tenant, folder and item and is checked before anything is read;
/// the file is streamed through the repository storage with HTTP Range support.
/// </summary>
[ApiController]
[AllowAnonymous]
[Route("api/storage/signed")]
public sealed class StorageSignedController : ControllerBase
{
    private readonly IRepositoryAgentFileLinks _links;
    private readonly ITenantConnectionStringResolver _tenants;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IRepositoryItemQueryService _items;

    public StorageSignedController(
        IRepositoryAgentFileLinks links,
        ITenantConnectionStringResolver tenants,
        ITenantConnectionProvider connectionProvider,
        IRepositoryItemQueryService items)
    {
        _links = links;
        _tenants = tenants;
        _connectionProvider = connectionProvider;
        _items = items;
    }

    [HttpGet("{token}")]
    public async Task<IActionResult> Get(string token, CancellationToken cancellationToken)
    {
        if (!_links.TryReadToken(token, out var file) || file == null)
            return NotFound();

        var connectionString = await _tenants.GetConnectionStringAsync(file.TenantId, cancellationToken);
        if (string.IsNullOrWhiteSpace(connectionString))
            return NotFound();
        _connectionProvider.SetConnectionString(connectionString);

        try
        {
            var content = await _items.OpenItemFileAsync(file.RepositoryId, file.TenantId, file.ItemId, cancellationToken);
            if (content == null)
                return NotFound();

            Response.Headers.CacheControl = "no-store";
            return new FileStreamResult(content.Stream, content.ContentType)
            {
                FileDownloadName = content.FileName,
                EnableRangeProcessing = true
            };
        }
        catch (FileNotFoundException)
        {
            return NotFound();
        }
        catch (StorageAuthExpiredException ex)
        {
            return Conflict(new { error = ex.Message, code = "storage_reauth" });
        }
    }
}
