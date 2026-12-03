using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.Files;
using SaaSApp.Security;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Domain.Entities;

namespace SaaSApp.Api.Controllers;

/// <summary>The signed-in user's profile photo: upload, read and remove. Send X-Tenant-Id.</summary>
[ApiController]
[Route("api/user/avatar")]
[Authorize(Policy = AuthorizationPolicies.AnyAuthenticated)]
public sealed class ProfilePhotoController : ControllerBase
{
    /// <summary>Largest photo accepted (5 MB).</summary>
    public const long MaxPhotoBytes = 5 * 1024 * 1024;

    private const string PathPrefix = "avatars/";

    private readonly IUserRepository _users;
    private readonly IUploadStagingStorage _storage;
    private readonly ITenantContext _tenantContext;
    private readonly ILogger<ProfilePhotoController> _logger;

    public ProfilePhotoController(
        IUserRepository users,
        IUploadStagingStorage storage,
        ITenantContext tenantContext,
        ILogger<ProfilePhotoController> logger)
    {
        _users = users;
        _storage = storage;
        _tenantContext = tenantContext;
        _logger = logger;
    }

    /// <summary>Upload a new profile photo (PNG or JPEG, up to 5 MB) as form field "file". Replaces the current one.</summary>
    [HttpPost]
    [RequestSizeLimit(MaxPhotoBytes + 100_000)]
    [RequestFormLimits(MultipartBodyLengthLimit = MaxPhotoBytes + 100_000)]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> Upload(IFormFile? file, CancellationToken cancellationToken)
    {
        var (tenantId, user) = await GetCurrentUserAsync(cancellationToken);
        if (tenantId == null || user == null)
            return Unauthorized(new { error = "Sign in again to change your photo." });

        if (file == null || file.Length == 0)
            return BadRequest(new { error = "Choose a photo to upload." });
        if (file.Length > MaxPhotoBytes)
            return BadRequest(new { error = "The photo must be 5 MB or smaller." });

        await using var buffer = new MemoryStream((int)file.Length);
        await file.CopyToAsync(buffer, cancellationToken);
        var kind = DetectImage(buffer.GetBuffer().AsSpan(0, (int)buffer.Length));
        if (kind == null)
            return BadRequest(new { error = "Use a PNG or JPEG image." });

        var path = $"{PathPrefix}{user.Id:N}/{Guid.NewGuid():N}.{kind.Value.Extension}";
        buffer.Position = 0;
        await _storage.WriteAsync(tenantId.Value, path, buffer, kind.Value.ContentType, cancellationToken);

        var oldPath = user.AvatarPath;
        user.SetAvatar(path);
        _users.Update(user);
        await SaveAsync(cancellationToken);

        if (IsStoredPhoto(oldPath))
            await _storage.DeleteAsync(tenantId.Value, oldPath!, cancellationToken);

        _logger.LogInformation("Profile photo updated for user {UserId}", user.Id);
        return Ok(new { uploaded = true });
    }

    /// <summary>The signed-in user's profile photo. 404 when there is none.</summary>
    [HttpGet]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Get(CancellationToken cancellationToken)
    {
        var (tenantId, user) = await GetCurrentUserAsync(cancellationToken);
        if (tenantId == null || user == null)
            return Unauthorized(new { error = "Sign in again to see your photo." });
        if (!IsStoredPhoto(user.AvatarPath))
            return NotFound(new { error = "No profile photo." });

        Stream stream;
        try
        {
            stream = await _storage.OpenReadAsync(tenantId.Value, user.AvatarPath!, cancellationToken);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException or Azure.RequestFailedException)
        {
            _logger.LogWarning("Profile photo file missing for user {UserId}", user.Id);
            return NotFound(new { error = "No profile photo." });
        }

        Response.Headers.CacheControl = "private, no-cache";
        var contentType = user.AvatarPath!.EndsWith(".png", StringComparison.OrdinalIgnoreCase) ? "image/png" : "image/jpeg";
        return File(stream, contentType);
    }

    /// <summary>Remove the profile photo; initials are shown instead.</summary>
    [HttpDelete]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> Remove(CancellationToken cancellationToken)
    {
        var (tenantId, user) = await GetCurrentUserAsync(cancellationToken);
        if (tenantId == null || user == null)
            return Unauthorized(new { error = "Sign in again to change your photo." });

        var oldPath = user.AvatarPath;
        if (oldPath != null)
        {
            user.SetAvatar(null);
            _users.Update(user);
            await SaveAsync(cancellationToken);
        }

        if (IsStoredPhoto(oldPath))
            await _storage.DeleteAsync(tenantId.Value, oldPath!, cancellationToken);

        return Ok(new { removed = true });
    }

    /// <summary>PNG or JPEG by its first bytes; the file name and declared type are not trusted.</summary>
    public static (string Extension, string ContentType)? DetectImage(ReadOnlySpan<byte> bytes)
    {
        ReadOnlySpan<byte> png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        if (bytes.StartsWith(png))
            return ("png", "image/png");
        if (bytes.Length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
            return ("jpg", "image/jpeg");
        return null;
    }

    /// <summary>Only photos this controller stored are read or deleted.</summary>
    private static bool IsStoredPhoto(string? path) =>
        !string.IsNullOrEmpty(path) && path.StartsWith(PathPrefix, StringComparison.Ordinal) && !path.Contains("..", StringComparison.Ordinal);

    private Task SaveAsync(CancellationToken cancellationToken) =>
        HttpContext.RequestServices.GetRequiredService<IUnitOfWork>().SaveChangesAsync(cancellationToken);

    private async Task<(Guid? TenantId, User? User)> GetCurrentUserAsync(CancellationToken cancellationToken)
    {
        var tenantId = _tenantContext.TenantId;
        if (tenantId == null)
            return (null, null);

        var email = User.FindFirst("email")?.Value
            ?? User.FindFirst("preferred_username")?.Value
            ?? User.FindFirst("http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress")?.Value
            ?? User.FindFirst("sub")?.Value;
        if (string.IsNullOrEmpty(email))
            return (null, null);

        var user = await _users.GetByEmailAsync(email.Trim(), cancellationToken);
        return (tenantId, user);
    }
}
