using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Services;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers.Admin;

/// <summary>
/// Staff console: release an agent built and tested in the EZOFIS tenant to every client tenant (contracts/agent-builder/releases-api.md).
/// EZOFIS staff only: a release writes into every customer's agents.
/// </summary>
[ApiController]
[Route("api/admin/agent-releases")]
[Authorize(Policy = AuthorizationPolicies.PlatformStaff)]
public sealed class AgentReleasesController : ControllerBase
{
    private readonly IAgentReleaseService _releases;

    public AgentReleasesController(IAgentReleaseService releases)
    {
        _releases = releases;
    }

    /// <summary>
    /// The release source tenant and what it has released (each agent's client slug, name and version). With no source configured the answer
    /// is <c>{"sourceTenantId": null, "releases": []}</c> (releases are off), not an error, so the page can say so.
    /// </summary>
    [HttpGet]
    public async Task<IActionResult> Current(CancellationToken cancellationToken)
    {
        if (_releases.SourceTenantId is null)
            return Ok(new { sourceTenantId = (Guid?)null, releases = Array.Empty<object>() });
        return await Guarded(async () => Ok(new { sourceTenantId = _releases.SourceTenantId, releases = await _releases.CurrentAsync(cancellationToken) }));
    }

    /// <summary>
    /// Release one agent to the client tenants, one tenant at a time. A dry run (nothing written) unless <c>apply</c> is true. <c>version</c>
    /// null = the published version of the source agent; a number = that version (a roll-back). <c>onlyTenantIds</c> limits the run (re-run the
    /// failed ones, or roll back one client).
    /// </summary>
    [HttpPost("run")]
    public async Task<IActionResult> Run([FromBody] AgentReleaseRunBody body, CancellationToken cancellationToken)
    {
        if (body is null || string.IsNullOrWhiteSpace(body.SourceSlug) || string.IsNullOrWhiteSpace(body.TargetSlug))
            return BadRequest(new { error = "sourceSlug and targetSlug are required." });
        if (!TenantBatchRunner.TryParseTenantIds(body.OnlyTenantIds, out var only, out var invalid))
            return BadRequest(new { error = $"onlyTenantIds must be comma separated tenant ids; '{invalid}' is not one." });
        if (body.Version is < 1)
            return BadRequest(new { error = "version must be 1 or more." });
        if (body.Description is { Length: > 1000 })
            return BadRequest(new { error = "description must be at most 1000 characters." });
        var request = new AgentReleaseRequest(body.SourceSlug.Trim(), body.TargetSlug.Trim(), string.IsNullOrWhiteSpace(body.Name) ? null : body.Name.Trim(),
            body.Version, body.Apply, body.OverwriteTenantEdits, only,
            string.IsNullOrWhiteSpace(body.Description) ? null : body.Description.Trim());
        var staff = User.FindFirst("email")?.Value ?? User.FindFirst("sub")?.Value ?? "staff";
        return await Guarded(async () => Ok(await _releases.RunAsync(request, staff, cancellationToken)));
    }

    /// <summary>Every active tenant by name: which one is the release source, and which can receive releases (the page's pickers).</summary>
    [HttpGet("tenants")]
    public async Task<IActionResult> Tenants(CancellationToken cancellationToken) =>
        Ok(new { tenants = await _releases.TenantsAsync(cancellationToken) });

    /// <summary>For each client tenant: its released agents, their version and the release each came from.</summary>
    [HttpGet("status")]
    public async Task<IActionResult> Status(CancellationToken cancellationToken) =>
        await Guarded(async () => Ok(new { tenants = await _releases.StatusAsync(cancellationToken) }));

    private async Task<IActionResult> Guarded(Func<Task<IActionResult>> action)
    {
        try
        {
            return await action();
        }
        catch (AgentReleaseException ex)
        {
            return StatusCode(ex.Status, new { error = ex.Code, detail = ex.Message });
        }
    }
}

public sealed record AgentReleaseRunBody(
    string SourceSlug,
    string TargetSlug,
    string? Name = null,
    int? Version = null,
    bool Apply = false,
    bool OverwriteTenantEdits = false,
    string? OnlyTenantIds = null,
    string? Description = null);
