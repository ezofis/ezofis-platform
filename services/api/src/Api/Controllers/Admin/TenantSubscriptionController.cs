using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.Brevo;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers.Admin;

/// <summary>Manual subscription changes until billing is wired in. EZOFIS staff only.</summary>
[ApiController]
[Route("api/admin/tenants/{tenantId:guid}")]
[Authorize(Policy = AuthorizationPolicies.PlatformStaff)]
public sealed class TenantSubscriptionController(TenantSubscriptionService subscriptions) : ControllerBase
{
    /// <summary>Marks the tenant paid (catalog.Tenants) and tells Brevo TRIAL_STATUS=upgraded, which stops the trial emails.</summary>
    [HttpPost("mark-paid")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> MarkPaid(Guid tenantId, CancellationToken cancellationToken) =>
        await subscriptions.MarkPaidAsync(tenantId, cancellationToken) ? NoContent() : NotFound();
}
