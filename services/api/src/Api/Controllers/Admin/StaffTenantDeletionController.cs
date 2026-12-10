using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.TenantDeletion;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers.Admin;

/// <summary>
/// Staff console → Tenants and models → Delete tenant. Removes the tenants an email owns (plus their paired App or
/// Sandbox), their databases and their files. EZOFIS staff only, behind the same <c>PlatformStaff</c> policy as the
/// rest of the staff console.
/// </summary>
[ApiController]
[Route("api/admin/staff/tenant-deletion")]
[Authorize(Policy = AuthorizationPolicies.PlatformStaff)]
public sealed class StaffTenantDeletionController(TenantDeletionService deletion) : ControllerBase
{
    public sealed record DeleteTenantsRequest(string? Email, string? Confirm, List<Guid>? TenantIds);

    private string Actor =>
        User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email)
        ?? User.FindFirstValue("sub") ?? User.FindFirstValue(ClaimTypes.NameIdentifier) ?? "staff";

    private Guid? CallerTenantId => Guid.TryParse(User.FindFirstValue("tid"), out var id) ? id : null;

    /// <summary>Owner emails for the picker (owners only), most recent first. <paramref name="limit"/>: 1–2000, default 20.</summary>
    [HttpGet("owners")]
    public async Task<IActionResult> Owners([FromQuery] string? search, [FromQuery] int? limit, CancellationToken ct) =>
        Ok(await deletion.SearchOwnersAsync(search, limit, ct));

    /// <summary>Tenants, newest first, paged. Search by tenant name, owner email or tenant id. Read only.</summary>
    [HttpGet("tenants")]
    public async Task<IActionResult> Tenants(
        [FromQuery] string? search, [FromQuery] int? page, [FromQuery] int? pageSize, CancellationToken ct) =>
        Ok(await deletion.ListTenantsAsync(search, page, pageSize, ct));

    /// <summary>What would be deleted and kept for this owner email. Read only.</summary>
    [HttpGet("preview")]
    public async Task<IActionResult> Preview([FromQuery] string? email, CancellationToken ct)
    {
        try
        {
            return Ok(await deletion.PreviewAsync(email, CallerTenantId, ct));
        }
        catch (TenantDeletionException ex)
        {
            return StatusCode(ex.Status, new { error = ex.Message });
        }
    }

    /// <summary>Deletes the tenants the preview listed. Needs the email or DELETE typed as confirmation.</summary>
    [HttpPost("delete")]
    public async Task<IActionResult> Delete([FromBody] DeleteTenantsRequest request, CancellationToken ct)
    {
        try
        {
            return Ok(await deletion.DeleteAsync(
                request.Email, request.Confirm, request.TenantIds ?? [], CallerTenantId, Actor, ct));
        }
        catch (TenantDeletionException ex)
        {
            return StatusCode(ex.Status, new { error = ex.Message });
        }
    }
}
