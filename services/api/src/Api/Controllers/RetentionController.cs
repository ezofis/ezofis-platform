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
[TypeFilter(typeof(SaaSApp.Api.Services.Mcp.McpDocumentTimelineFilter))]
public sealed class RetentionController : ControllerBase
{
    private readonly ITenantProvider _tenantProvider;
    private readonly IRetentionPolicyService _policies;
    private readonly IRetentionPreviewService _preview;
    private readonly IRetentionApprovalService _approvals;
    private readonly IRetentionItemService _items;
    private readonly IRetentionManualRunService _manualRun;
    private readonly IRetentionAiService _ai;
    private readonly IRetentionDeleteNowService _deleteNow;
    private readonly IActivityCreditCharger _credits;

    public RetentionController(
        ITenantProvider tenantProvider,
        IRetentionPolicyService policies,
        IRetentionPreviewService preview,
        IRetentionApprovalService approvals,
        IRetentionItemService items,
        IRetentionManualRunService manualRun,
        IRetentionAiService ai,
        IRetentionDeleteNowService deleteNow,
        IActivityCreditCharger credits)
    {
        _credits = credits;
        _tenantProvider = tenantProvider;
        _policies = policies;
        _preview = preview;
        _approvals = approvals;
        _items = items;
        _manualRun = manualRun;
        _ai = ai;
        _deleteNow = deleteNow;
    }

    /// <summary>
    /// Run retention for this tenant now (nonprod checks). Needs <c>Retention:AllowManualRun</c>; practice mode in the
    /// settings always wins, and a manual run never purges.
    /// </summary>
    [HttpPost("/api/retention/run")]
    public Task<IActionResult> RunNow([FromBody] RetentionManualRunRequest? request, CancellationToken cancellationToken) =>
        Run(async tenantId =>
        {
            try
            {
                return Ok(await _manualRun.RunNowAsync(tenantId, request?.DryRun ?? true, GetUserId(), cancellationToken));
            }
            catch (InvalidOperationException ex) when (ex.Message.Contains("switched off", StringComparison.Ordinal))
            {
                return StatusCode(StatusCodes.Status403Forbidden, new { error = ex.Message });
            }
        });

    /// <summary>The approval queue across all folders (default: pending only).</summary>
    [HttpGet("/api/retention/approvals")]
    public Task<IActionResult> ListApprovals([FromQuery] string? status, [FromQuery] Guid? repositoryId, CancellationToken cancellationToken) =>
        Run(async tenantId => Ok(await _approvals.ListAsync(tenantId, status ?? RetentionApprovalStatuses.Pending, repositoryId, cancellationToken)));

    [HttpPost("/api/retention/approvals/{approvalId:guid}/approve")]
    public Task<IActionResult> Approve(Guid approvalId, [FromBody] RetentionDecisionRequest? request, CancellationToken cancellationToken) =>
        Run(async tenantId => await _approvals.ApproveAsync(tenantId, approvalId, GetUserId(), request?.Note, cancellationToken) is { } r
            ? Ok(r)
            : NotFound(new { error = "Approval request not found." }));

    /// <summary>Reject: the document is left alone and exempt from retention from then on.</summary>
    [HttpPost("/api/retention/approvals/{approvalId:guid}/reject")]
    public Task<IActionResult> Reject(Guid approvalId, [FromBody] RetentionDecisionRequest? request, CancellationToken cancellationToken) =>
        Run(async tenantId => await _approvals.RejectAsync(tenantId, approvalId, GetUserId(), request?.Note, cancellationToken) is { } r
            ? Ok(r)
            : NotFound(new { error = "Approval request not found." }));

    /// <summary>
    /// Approve or reject several requests; each is decided on its own and reported back. With <c>?dry_run=true</c> nothing is
    /// decided: the answer says how many are pending and what approving would do (<see cref="RetentionBulkPreview"/>).
    /// </summary>
    [HttpPost("/api/retention/approvals/bulk")]
    public Task<IActionResult> Bulk(
        [FromBody] RetentionBulkDecisionRequest? request,
        [FromQuery(Name = "dry_run")] bool dryRun,
        CancellationToken cancellationToken) =>
        Run(async tenantId =>
        {
            // A dry run may name the ids and the decision in the query instead (the MCP server reads its confirmation
            // facts without a body): ?dry_run=true&decision=approve&ids=a,b
            request ??= dryRun ? FromQuery(Request.Query) : null;
            if (request is null)
                return BadRequest(new { error = "Send the request ids and the decision." });
            var decision = (request.Decision ?? string.Empty).Trim().ToLowerInvariant();
            if (decision is not ("approve" or "reject"))
                return BadRequest(new { error = "Decision must be 'approve' or 'reject'." });
            var ids = (request.Ids ?? Array.Empty<Guid>()).Distinct().ToList();
            if (ids.Count is 0 or > 200)
                return BadRequest(new { error = "Send between 1 and 200 request ids." });

            // N-16: counts and the first ids for the "This cannot be undone" confirmation; decides nothing.
            if (dryRun)
            {
                var pending = await _approvals.ListAsync(tenantId, RetentionApprovalStatuses.Pending, null, cancellationToken);
                return Ok(RetentionBulkPreview.Build(ids, decision, pending));
            }

            var results = new List<RetentionDecisionResult>();
            foreach (var id in ids)
            {
                var r = decision == "approve"
                    ? await _approvals.ApproveAsync(tenantId, id, GetUserId(), request.Note, cancellationToken)
                    : await _approvals.RejectAsync(tenantId, id, GetUserId(), request.Note, cancellationToken);
                results.Add(r ?? new RetentionDecisionResult(id, "not_found", "Approval request not found."));
            }

            return Ok(results);
        });

    internal static RetentionBulkDecisionRequest FromQuery(IQueryCollection query)
    {
        var ids = query["ids"].SelectMany(v => (v ?? string.Empty).Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            .Select(v => Guid.TryParse(v, out var id) ? id : Guid.Empty)
            .Where(id => id != Guid.Empty)
            .ToList();
        return new RetentionBulkDecisionRequest(ids, query["decision"].ToString());
    }

    /// <summary>A document's retention state (legal hold, exempt, hidden, in the bin). Read-only.</summary>
    [HttpGet("/api/repositories/{id:guid}/items/{itemId:guid}/retention-state")]
    public Task<IActionResult> GetItemState(Guid id, Guid itemId, CancellationToken cancellationToken) =>
        Run(async tenantId => await _items.GetStateAsync(id, tenantId, itemId, cancellationToken) is { } s
            ? Ok(s)
            : NotFound(new { error = "Document not found." }));

    /// <summary>Legal hold: while it is on, no retention rule can hide or delete the document.</summary>
    [HttpPut("/api/repositories/{id:guid}/items/{itemId:guid}/legal-hold")]
    public Task<IActionResult> SetLegalHold(Guid id, Guid itemId, [FromBody] RetentionLegalHoldRequest request, CancellationToken cancellationToken) =>
        Run(async tenantId => await _items.SetLegalHoldAsync(id, tenantId, itemId, request.On, request.Reason, GetUserId(), cancellationToken) is { } s
            ? Ok(s)
            : NotFound(new { error = "Document not found." }));

    [HttpPost("/api/repositories/{id:guid}/items/{itemId:guid}/unhide")]
    public Task<IActionResult> Unhide(Guid id, Guid itemId, CancellationToken cancellationToken) =>
        Run(async tenantId => await _items.UnhideAsync(id, tenantId, itemId, GetUserId(), cancellationToken) is { } s
            ? Ok(s)
            : NotFound(new { error = "Document not found." }));

    /// <summary>Bring a document back from the retention bin. It is exempt from retention afterwards.</summary>
    [HttpPost("/api/repositories/{id:guid}/items/{itemId:guid}/restore")]
    public Task<IActionResult> Restore(Guid id, Guid itemId, CancellationToken cancellationToken) =>
        Run(async tenantId => await _items.RestoreAsync(id, tenantId, itemId, GetUserId(), cancellationToken) is { } s
            ? Ok(s)
            : NotFound(new { error = "Document not found." }));

    /// <summary>
    /// Who uploaded a document, when, its size and its own values, also when it is archived or in the bin, so the admin
    /// can tell same-name files apart before unarchiving, restoring or deleting one.
    /// </summary>
    [HttpGet("/api/repositories/{id:guid}/retention/items/{itemId:guid}/details")]
    public Task<IActionResult> ItemDetails(Guid id, Guid itemId, CancellationToken cancellationToken) =>
        Run(async tenantId => await _items.GetDetailsAsync(id, tenantId, itemId, cancellationToken) is { } d
            ? Ok(d)
            : NotFound(new { error = "Document not found." }));

    /// <summary>
    /// Delete one archived or binned document permanently, now (file and row), with the same checks as the daily
    /// removal. 409 with the reason when it is on legal hold, in a workflow, has a sign request, or deletion is off.
    /// </summary>
    [HttpPost("/api/repositories/{id:guid}/items/{itemId:guid}/delete-permanently")]
    public Task<IActionResult> DeletePermanently(Guid id, Guid itemId, CancellationToken cancellationToken) =>
        Run(async tenantId =>
        {
            var result = await _deleteNow.DeleteNowAsync(id, tenantId, itemId, GetUserId(), cancellationToken);
            return result.Outcome switch
            {
                "purged" => Ok(result),
                "not_found" => NotFound(new { error = result.Message }),
                _ => Conflict(new { error = result.Message }),
            };
        });

    /// <summary>Documents retention has hidden or put in the bin. <c>kind</c> = hidden | bin (default both).</summary>
    [HttpGet("/api/repositories/{id:guid}/retention/hidden-and-bin")]
    public Task<IActionResult> HiddenAndBin(Guid id, [FromQuery] string? kind, CancellationToken cancellationToken) =>
        Run(async tenantId => Ok(await _items.ListHiddenAndBinAsync(id, tenantId, kind, cancellationToken)));

    /// <summary>The folder's retention history, newest first.</summary>
    [HttpGet("/api/repositories/{id:guid}/retention/audit")]
    public Task<IActionResult> Audit(Guid id, [FromQuery] Guid? itemId, [FromQuery] int page = 1, [FromQuery] int pageSize = 50, CancellationToken cancellationToken = default) =>
        Run(async tenantId => Ok(await _items.ListAuditAsync(id, tenantId, itemId, page, pageSize, cancellationToken)));

    /// <summary>
    /// AI drafts for this folder (the wizard's Suggest). Nothing is saved: drafts come back checked, counted and turned
    /// off for the admin to review. 503 when AI suggestions are off or the agents service cannot answer.
    /// </summary>
    [SaaSApp.Api.Filters.RequiresCredits]
    [HttpPost("/api/repositories/{id:guid}/retention/ai/draft")]
    public Task<IActionResult> AiDraft(Guid id, [FromBody] RetentionAiDraftRequest? request, CancellationToken cancellationToken) =>
        Run(async tenantId =>
        {
            try
            {
                var draft = await _ai.DraftAsync(id, tenantId, GetUserId(), request ?? new RetentionAiDraftRequest(), cancellationToken);
                // 1 credit once the AI answered; an unavailable AI (503 below) is free.
                await _credits.TryConsumeAsync(
                    tenantId,
                    GetUserId(),
                    ActivityCreditTypes.RetentionActivity,
                    ActivityCreditTypes.RetentionDraftSubActivity,
                    "Retention policy AI draft",
                    ActivityCreditTypes.DefaultCredit,
                    ActivityCreditTypes.RepositoryItem(id),
                    cancellationToken);
                return Ok(draft);
            }
            catch (RetentionAiUnavailableException ex)
            {
                return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = ex.Message });
            }
        });

    /// <summary>The folder's latest runs, newest first: per policy, how many documents and which ones.</summary>
    [HttpGet("/api/repositories/{id:guid}/retention/runs")]
    public Task<IActionResult> Runs(Guid id, [FromQuery] int take = 20, CancellationToken cancellationToken = default) =>
        Run(async tenantId => Ok(await _items.ListRunsAsync(id, tenantId, take, cancellationToken)));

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

    /// <summary>Distinct existing values of a condition field in this folder, filtered by <c>search</c> (type-ahead).</summary>
    [HttpGet("/api/repositories/{id:guid}/retention/values")]
    public Task<IActionResult> Values(Guid id, [FromQuery] string field, [FromQuery] string? search, [FromQuery] int limit = 20, CancellationToken cancellationToken = default) =>
        Run(async tenantId => string.IsNullOrWhiteSpace(field)
            ? BadRequest(new { error = "field is required." })
            : Ok(await _policies.GetValuesAsync(id, tenantId, field.Trim(), search, limit, cancellationToken)));

    private async Task<IActionResult> Run(Func<Guid, Task<IActionResult>> action)
    {
        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId == null)
            return BadRequest(new { error = "Tenant context is required (X-Tenant-Id)." });

        try
        {
            return await action(tenantId.Value);
        }
        catch (RetentionNotRestorableException ex)
        {
            return Conflict(new { error = ex.Message });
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
