using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using System.Security.Claims;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Branding. Reading (and encrypting a name for the sign-in link) stays open, because the branded sign-in page needs it.
/// Saving needs sign-in, and the tenant, user and email come from the sign-in, never from the request (before, anyone could
/// change any organization's sign-in branding).
/// </summary>
[ApiController]
[Route("api/branding")]
public sealed class BrandingController : ControllerBase
{
    private readonly IBrandingCryptoService _crypto;
    private readonly IBrandingService _branding;
    private readonly ITenantProvider _tenant;

    public BrandingController(IBrandingCryptoService crypto, IBrandingService branding, ITenantProvider tenant)
    {
        _crypto = crypto;
        _branding = branding;
        _tenant = tenant;
    }

    /// <summary>Encrypt a branding name. No token required.</summary>
    [HttpPost("encrypt")]
    [AllowAnonymous]
    [ProducesResponseType(typeof(EncryptBrandingResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public IActionResult Encrypt([FromBody] EncryptBrandingRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.BrandingName))
            return BadRequest(new { error = "brandingName is required." });

        try
        {
            var encrypted = _crypto.Encrypt(request.BrandingName);
            return Ok(new EncryptBrandingResponse(request.BrandingName.Trim(), encrypted));
        }
        catch (Exception ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Decrypt encrypted branding name and return branding details from catalog.
    /// No token required. Use Base64Url value from encrypt (safe in path).
    /// </summary>
    [HttpGet("{encryptedName}")]
    [AllowAnonymous]
    [ProducesResponseType(typeof(BrandingGetResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetByEncryptedName(string encryptedName, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(encryptedName))
            return BadRequest(new { error = "encryptedName is required." });

        string brandingName;
        try
        {
            brandingName = _crypto.Decrypt(Uri.UnescapeDataString(encryptedName));
        }
        catch (Exception)
        {
            return BadRequest(new { error = "Invalid encrypted branding name." });
        }

        var row = await _branding.GetByBrandingNameAsync(brandingName, cancellationToken);
        if (row == null)
            return NotFound(new { error = "Branding not found.", brandingName });

        return Ok(new BrandingGetResponse(
            brandingName,
            encryptedName,
            row.TenantId,
            row));
    }

    /// <summary>Save / upsert branding details in catalog.Branding for the signed-in user's organization. Administrators only.</summary>
    [HttpPut]
    [HttpPost]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(BrandingDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<IActionResult> Save([FromBody] SaveBrandingApiRequest request, CancellationToken cancellationToken)
    {
        var tenantId = _tenant.GetTenantId();
        var userId = User.CallerUserId();
        if (tenantId is null || tenantId == Guid.Empty || userId is null)
            return Unauthorized(new { error = "Sign in to save branding." });
        // Tenant, user and email in the body are ignored: branding is always saved for the signed-in user's organization.
        var email = User.FindFirstValue(ClaimTypes.Email) ?? User.FindFirstValue("email") ?? string.Empty;

        try
        {
            var saved = await _branding.SaveAsync(
                new SaveBrandingRequest(
                    tenantId.Value,
                    userId.Value,
                    email,
                    request.BrandingName ?? string.Empty,
                    request.BrandingJson ?? "{}"),
                cancellationToken);
            return Ok(saved);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Remove the signed-in organization's branding (logo, favicon, name, colors). Its branded sign-in link then stops
    /// working. The organization comes from the sign-in, never from the request. Administrators only.
    /// </summary>
    [HttpDelete]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<IActionResult> Delete(CancellationToken cancellationToken)
    {
        var tenantId = _tenant.GetTenantId();
        if (tenantId is null || tenantId == Guid.Empty)
            return Unauthorized(new { error = "Sign in to remove branding." });

        // Nothing to remove is still a success: the organization ends up with no branding either way.
        await _branding.DeleteForTenantAsync(tenantId.Value, cancellationToken);
        return NoContent();
    }
}

public sealed record EncryptBrandingRequest(string BrandingName);

public sealed record EncryptBrandingResponse(string BrandingName, string EncryptedBrandingName);

public sealed record BrandingGetResponse(
    string BrandingName,
    string EncryptedBrandingName,
    Guid TenantId,
    BrandingDto Branding);

public sealed record SaveBrandingApiRequest(
    Guid TenantId,
    Guid UserId,
    string? UserEmail,
    string? BrandingName,
    string? BrandingJson);
