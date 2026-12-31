using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.StaffTenants;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers.Admin;

/// <summary>
/// Staff console → Tenants. Lists every customer tenant (filter by search, App or Sandbox, and status) and switches a
/// tenant off or on. EZOFIS staff only, behind the same <c>PlatformStaff</c> policy as the rest of the staff console.
/// </summary>
[ApiController]
[Route("api/admin/staff/tenants")]
[Authorize(Policy = AuthorizationPolicies.PlatformStaff)]
public sealed class StaffTenantsController(StaffTenantService tenants) : ControllerBase
{
    private string Actor =>
        User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email)
        ?? User.FindFirstValue("sub") ?? User.FindFirstValue(ClaimTypes.NameIdentifier) ?? "staff";

    private Guid? CallerTenantId => Guid.TryParse(User.FindFirstValue("tid"), out var id) ? id : null;

    /// <summary>
    /// Tenants, newest first, paged. <c>environment</c>: live or sandbox. <c>status</c>: active, suspended, trial, paid or expired.
    /// Search matches tenant name, owner email or tenant id. Read only.
    /// </summary>
    [HttpGet]
    public async Task<IActionResult> List(
        [FromQuery] string? search, [FromQuery] string? environment, [FromQuery] string? status,
        [FromQuery] int? page, [FromQuery] int? pageSize, CancellationToken ct) =>
        Ok(await tenants.ListAsync(search, environment, status, page, pageSize, ct));

    /// <summary>
    /// Creates a customer tenant the way the public sign-up does (its own database, the owner as Admin, the trial), with the
    /// owner's first password typed by staff (8 to 128 characters). The password is hashed and never returned or logged.
    /// <c>createSandbox</c> also starts the linked sandbox.
    /// </summary>
    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateStaffTenantRequest request, CancellationToken ct)
    {
        try
        {
            var created = await tenants.CreateAsync(request, Actor, ct);
            return StatusCode(StatusCodes.Status201Created, created);
        }
        catch (StaffTenantException ex)
        {
            return StatusCode(ex.Status, new { error = ex.Message });
        }
    }

    /// <summary>Switches the tenant off: nobody can sign in or call the API for it until it is resumed. Nothing is deleted.</summary>
    [HttpPost("{id:guid}/suspend")]
    public Task<IActionResult> Suspend(Guid id, CancellationToken ct) => Set(id, false, ct);

    /// <summary>Switches a suspended tenant back on.</summary>
    [HttpPost("{id:guid}/resume")]
    public Task<IActionResult> Resume(Guid id, CancellationToken ct) => Set(id, true, ct);

    private async Task<IActionResult> Set(Guid id, bool active, CancellationToken ct)
    {
        try
        {
            return Ok(await tenants.SetActiveAsync(id, active, CallerTenantId, Actor, ct));
        }
        catch (StaffTenantException ex)
        {
            return StatusCode(ex.Status, new { error = ex.Message });
        }
    }
}
