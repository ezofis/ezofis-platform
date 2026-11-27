using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Services.Files;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Upload sessions and download links, so files never pass through a coding assistant's model (MCP design 7.4, 8, 9.4).
/// <list type="number">
/// <item><c>POST /api/files/uploads</c> declares the file (name, exact size, SHA-256, purpose) and answers a signed URL.</item>
/// <item>The person's shell sends the bytes to that URL with <c>curl -T</c>: <c>PUT /api/files/u/{token}</c>, no key needed.</item>
/// <item><c>POST /api/files/uploads/{id}/finish</c> files them into the target with the web app's own upload service.</item>
/// </list>
/// <c>POST /api/files/download-links</c> answers a signed, 15-minute link (<c>GET /api/files/d/{token}</c>) after the same
/// access checks as the web app's file routes. The routes are built into the MCP route list (toolset <c>core</c>), so they work
/// whichever toolsets an organization allows; the web app's own routes are unchanged.
/// </summary>
[ApiController]
[Route("api/files")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class FilesController : ControllerBase
{
    private readonly UploadSessionService _uploads;
    private readonly DownloadLinkService _downloads;
    private readonly ITenantProvider _tenantProvider;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly ITenantConnectionStringResolver _connectionResolver;
    private readonly IOptionsMonitor<FilesOptions> _options;
    private readonly IConfiguration _configuration;

    public FilesController(
        UploadSessionService uploads,
        DownloadLinkService downloads,
        ITenantProvider tenantProvider,
        ITenantConnectionProvider connectionProvider,
        ITenantConnectionStringResolver connectionResolver,
        IOptionsMonitor<FilesOptions> options,
        IConfiguration configuration)
    {
        _uploads = uploads;
        _downloads = downloads;
        _tenantProvider = tenantProvider;
        _connectionProvider = connectionProvider;
        _connectionResolver = connectionResolver;
        _options = options;
        _configuration = configuration;
    }

    /// <summary>
    /// Start an upload: declare the file's name, exact size in bytes, optional SHA-256 and what it is for. Answers a signed
    /// URL that takes exactly those bytes once within 60 minutes (bigger files: in chunks, see <c>chunked</c>).
    /// </summary>
    [HttpPost("uploads")]
    [ProducesResponseType(StatusCodes.Status201Created)]
    public async Task<IActionResult> Start([FromBody] StartUploadRequest? request, CancellationToken ct)
    {
        var (caller, denied) = await CallerAsync(ct);
        if (denied is not null)
            return denied;
        return Answer(await _uploads.StartAsync(caller!, request ?? new StartUploadRequest(), PublicBase(), ct));
    }

    /// <summary>The upload's state: waiting, receiving, received, finished, cancelled, expired or rejected. Only for the person who started it.</summary>
    [HttpGet("uploads/{id:guid}")]
    public async Task<IActionResult> Status(Guid id, CancellationToken ct)
    {
        var (caller, denied) = await CallerAsync(ct);
        if (denied is not null)
            return denied;
        return Answer(await _uploads.StatusAsync(caller!, id, ct));
    }

    /// <summary>File the received upload into its target (a folder, a request's attachments, a form's entries, Agent Builder test files, or staged for later use).</summary>
    [HttpPost("uploads/{id:guid}/finish")]
    public async Task<IActionResult> Finish(Guid id, [FromBody] FinishUploadRequest? request, CancellationToken ct)
    {
        var (caller, denied) = await CallerAsync(ct);
        if (denied is not null)
            return denied;
        return Answer(await _uploads.FinishAsync(caller!, id, request ?? new FinishUploadRequest(), ct));
    }

    /// <summary>Cancel an upload that was not finished; its bytes are removed.</summary>
    [HttpDelete("uploads/{id:guid}")]
    public async Task<IActionResult> Cancel(Guid id, CancellationToken ct)
    {
        var (caller, denied) = await CallerAsync(ct);
        if (denied is not null)
            return denied;
        return Answer(await _uploads.CancelAsync(caller!, id, ct));
    }

    /// <summary>A signed download link (15 minutes) for a document or a request attachment you may open.</summary>
    [HttpPost("download-links")]
    public async Task<IActionResult> CreateDownloadLink([FromBody] DownloadLinkRequest? request, CancellationToken ct)
    {
        var (caller, denied) = await CallerAsync(ct);
        if (denied is not null)
            return denied;
        return Answer(await _downloads.CreateAsync(caller!, request ?? new DownloadLinkRequest(), PublicBase(), ct));
    }

    /// <summary>
    /// The bytes of an upload (raw body). Anonymous: the signed token in the URL is the authorization. A chunked upload sends
    /// every chunk with <c>?chunk=n</c>.
    /// </summary>
    [HttpPut("u/{token}")]
    [AllowAnonymous]
    [DisableRequestSizeLimit]
    [ApiExplorerSettings(IgnoreApi = true)]
    public async Task<IActionResult> Receive(string token, [FromQuery] int? chunk, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        return Answer(await _uploads.ReceiveAsync(token, chunk, Request.Body, Request.ContentLength, ct));
    }

    /// <summary>The file of a download link. Anonymous: the signed token in the URL is the authorization.</summary>
    [HttpGet("d/{token}")]
    [AllowAnonymous]
    [ApiExplorerSettings(IgnoreApi = true)]
    public async Task<IActionResult> Download(string token, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        var (content, error) = await _downloads.OpenAsync(token, ct);
        if (error is not null || content is null)
            return Answer(error ?? FilesOutcome.Error(StatusCodes.Status404NotFound, "not_found", "No such file."));
        return new FileStreamResult(content.Stream, content.ContentType)
        {
            FileDownloadName = content.FileName,
            EnableRangeProcessing = true,
        };
    }

    // ------------------------------------------------------------------------------------------------ plumbing

    private ObjectResult Answer(FilesOutcome outcome) => StatusCode(outcome.Status, outcome.Body);

    private async Task<(FilesCaller? Caller, IActionResult? Denied)> CallerAsync(CancellationToken ct)
    {
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub") ?? User.FindFirstValue("oid");
        if (!Guid.TryParse(raw, out var userId) || userId == Guid.Empty)
            return (null, Answer(FilesOutcome.Error(StatusCodes.Status401Unauthorized, "unauthorized", "Sign in first.")));

        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId is null || tenantId.Value == Guid.Empty)
            return (null, Answer(FilesOutcome.Invalid("X-Tenant-Id header is required.")));

        var connection = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(connection))
            connection = await _connectionResolver.GetConnectionStringAsync(tenantId.Value, ct);
        if (string.IsNullOrWhiteSpace(connection))
            return (null, Answer(FilesOutcome.Invalid("The organization's database could not be found.")));

        var email = User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email);
        return (new FilesCaller(tenantId.Value, connection, userId, email, IsAdmin(), McpCallContext.From(HttpContext)?.Describe()), null);
    }

    private bool IsAdmin() =>
        User.Claims.Any(c =>
            (c.Type == ClaimTypes.Role || c.Type == "role")
            && (string.Equals(c.Value, "Admin", StringComparison.OrdinalIgnoreCase)
                || string.Equals(c.Value, "Administrator", StringComparison.OrdinalIgnoreCase)));

    /// <summary>Files:PublicBaseUrl, else the web app's address (its nginx forwards /api), else this request's address.</summary>
    private string PublicBase()
    {
        var configured = _options.CurrentValue.PublicBaseUrl;
        if (string.IsNullOrWhiteSpace(configured))
            configured = _configuration["RepositoryShare:FrontendBaseUrl"];
        if (!string.IsNullOrWhiteSpace(configured))
            return configured.Trim().TrimEnd('/');
        return $"{Request.Scheme}://{Request.Host}";
    }
}
