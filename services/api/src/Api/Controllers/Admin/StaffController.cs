using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers.Admin;

/// <summary>
/// The staff console's front door. The web app calls <c>GET api/admin/staff/me</c> to learn whether to show the staff area
/// and which sections it has; a customer's admin gets 403. New sections (activity logs, tenants, service health) are added
/// to <see cref="Sections"/> as they are built, behind the same <c>PlatformStaff</c> policy.
/// </summary>
[ApiController]
[Route("api/admin/staff")]
[Authorize(Policy = AuthorizationPolicies.PlatformStaff)]
public sealed class StaffController : ControllerBase
{
    public sealed record StaffSection(string Id, string Title, string Description);

    /// <summary>The sections that exist today. Keep this list to what actually works.</summary>
    public static IReadOnlyList<StaffSection> Sections { get; } = new[]
    {
        new StaffSection("ai-gateway", "AI gateway", "Models, fallback, smart retries, governance and how requests were routed"),
        new StaffSection("templates", "Templates", "Make and edit the system templates every tenant sees in Workflows, Agents, Folders, Forms and Tables"),
        new StaffSection("tenant-list", "Tenants", "Every customer tenant with search and filters; suspend or resume a tenant"),
        new StaffSection("tenants", "Tenants and models", "Per customer: the model and fallback route of each inference point, a Burgr sample run, and the customer's gateway policy"),
        new StaffSection("license", "License Center", "Customers, entities and deployments; generate signed license keys; approvals and key history"),
        new StaffSection("agent-releases", "Agent releases", "Release an agent built and tested in the EZOFIS tenant to every client; preview, results per client, status and roll-back"),
        new StaffSection("delete-tenants", "Delete tenants", "Delete the tenants an owner email owns, with their paired App or Sandbox, databases and files"),
    };

    [HttpGet("me")]
    public IActionResult Me() => Ok(new { isStaff = true, sections = Sections });
}
