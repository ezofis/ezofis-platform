using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Folder retention policies (Settings › Folder Configuration › Retention Policy). Tenant admins only.
/// A policy belongs to one folder (repository id); policies run top to bottom and the first match wins.
/// </summary>
[ApiController]
[Authorize(Policy = AuthorizationPolicies.Admin)]
public sealed class RetentionController : ControllerBase
{
    private readonly ITenantProvider _tenantProvider;
    private readonly IRetentionPolicyService _policies;
    private readonly IRetentionPreviewService _preview;

    public RetentionController(ITenantProvider tenantProvider, IRetentionPolicyService policies, IRetentionPreviewService preview)
    {
        _tenantProvider = tenantProvider;
        _policies = policies;
        _preview = preview;
    }

    /// <summary>
    /// What the next run would do, changing nothing. Empty body = the folder's enabled policies; with <c>policy</c> =
    /// an unsaved draft evaluated in its place (only the documents it would claim are returned).
    /// </summary>
    [HttpPost("/api/repositories/{id:guid}/retention/preview")]
    public Task<IActionResult> Preview(Guid id, [FromBody] RetentionPreviewRequest? request, CancellationToken cancellationToken) =>
        Run(async tenantId => Ok(await _preview.PreviewAsync(id, tenantId, request ?? new RetentionPreviewRequest(), cancellationToken)));

    /// <summary>Policies of a folder in run order.</summary>
    [HttpGet("/api/repositories/{id:guid}/retention/policies")]
    public Task<IActionResult> List(Guid id, CancellationToken cancellationToken) =>
        Run(async tenantId => Ok(await _policies.ListAsync(id, tenantId, cancellationToken)));

    [HttpGet("/api/repositories/{id:guid}/retention/policies/{policyId:guid}")]
    public Task<IActionResult> Get(Guid id, Guid policyId, CancellationToken cancellationToken) =>
        Run(async tenantId => await _policies.GetAsync(id, tenantId, policyId, cancellationToken) is { } policy
            ? Ok(policy)
            : NotFound(new { error = "Retention policy not found." }));

    /// <summary>Create a policy. It is added at the bottom of the folder's list.</summary>
    [HttpPost("/api/repositories/{id:guid}/retention/policies")]
    public Task<IActionResult> Create(Guid id, [FromBody] RetentionPolicyUpsertRequest request, CancellationToken cancellationToken) =>
        Run(async tenantId =>
        {
            var created = await _policies.CreateAsync(id, tenantId, request, GetUserId(), cancellationToken);
            return Created($"/api/repositories/{id}/retention/policies/{created.Id}", created);
        });

    [HttpPut("/api/repositories/{id:guid}/retention/policies/{policyId:guid}")]
    public Task<IActionResult> Update(Guid id, Guid policyId, [FromBody] RetentionPolicyUpsertRequest request, CancellationToken cancellationToken) =>
        Run(async tenantId => await _policies.UpdateAsync(id, tenantId, policyId, request, GetUserId(), cancellationToken) is { } policy
            ? Ok(policy)
            : NotFound(new { error = "Retention policy not found." }));

    /// <summary>Turn a policy on or off without changing it.</summary>
    [HttpPatch("/api/repositories/{id:guid}/retention/policies/{policyId:guid}/enabled")]
    public Task<IActionResult> SetEnabled(Guid id, Guid policyId, [FromBody] RetentionSetEnabledRequest request, CancellationToken cancellationToken) =>
        Run(async tenantId => await _policies.SetEnabledAsync(id, tenantId, policyId, request.IsEnabled, GetUserId(), cancellationToken) is { } policy
            ? Ok(policy)
            : NotFound(new { error = "Retention policy not found." }));

    /// <summary>Set the run order. The body must list every policy of the folder once.</summary>
    [HttpPut("/api/repositories/{id:guid}/retention/policies/order")]
    public Task<IActionResult> Reorder(Guid id, [FromBody] RetentionReorderRequest request, CancellationToken cancellationToken) =>
        Run(async tenantId => Ok(await _policies.ReorderAsync(id, tenantId, request.PolicyIds, GetUserId(), cancellationToken)));

    /// <summary>Delete a policy. Items waiting for approval under it are released.</summary>
    [HttpDelete("/api/repositories/{id:guid}/retention/policies/{policyId:guid}")]
    public Task<IActionResult> Delete(Guid id, Guid policyId, CancellationToken cancellationToken) =>
        Run(async tenantId => await _policies.DeleteAsync(id, tenantId, policyId, GetUserId(), cancellationToken)
            ? NoContent()
            : NotFound(new { error = "Retention policy not found." }));

    /// <summary>The dates a policy can measure age from and the fields its conditions can test, for this folder.</summary>
    [HttpGet("/api/repositories/{id:guid}/retention/sources")]
    public Task<IActionResult> Sources(Guid id, CancellationToken cancellationToken) =>
        Run(async tenantId => Ok(await _policies.GetSourcesAsync(id, tenantId, cancellationToken)));

    private async Task<IActionResult> Run(Func<Guid, Task<IActionResult>> action)
    {
        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId == null)
            return BadRequest(new { error = "Tenant context is required (X-Tenant-Id)." });

        try
        {
            return await action(tenantId.Value);
        }
        catch (RetentionValidationException ex)
        {
            return BadRequest(new { error = ex.Message, errors = ex.Errors });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
        {
            return NotFound(new { error = ex.Message });
        }
    }

    private Guid? GetUserId()
    {
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub") ?? User.FindFirstValue("oid");
        return Guid.TryParse(raw, out var id) ? id : null;
    }
}
