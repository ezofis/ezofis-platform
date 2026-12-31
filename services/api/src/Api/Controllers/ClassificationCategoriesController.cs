using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Api.Controllers;

/// <summary>Prepares the categories of a workflow's Classification step. Admins only, like saving the workflow itself.</summary>
[ApiController]
[Route("api/workflows/classification/categories")]
[Authorize(Policy = AuthorizationPolicies.Admin)]
public sealed class ClassificationCategoriesController : ControllerBase
{
    private readonly IDocumentClassifier _classifier;
    private readonly ITenantProvider _tenantProvider;

    public ClassificationCategoriesController(IDocumentClassifier classifier, ITenantProvider tenantProvider)
    {
        _classifier = classifier;
        _tenantProvider = tenantProvider;
    }

    public sealed record TuneCategoryRequest(string? Label, string? Description);

    /// <summary>
    /// Finds the best question and threshold for a category (about half a minute), using made-up sample documents. Nothing is saved;
    /// the step saves the result.
    /// </summary>
    [HttpPost("tune")]
    public async Task<IActionResult> Tune([FromBody] TuneCategoryRequest? body, CancellationToken cancellationToken)
    {
        var label = (body?.Label ?? string.Empty).Trim();
        var description = (body?.Description ?? string.Empty).Trim();
        if (label.Length is 0 or > 60 || description.Length is < 10 or > 500)
            return BadRequest(new { error = "Give the category a name (up to 60 characters) and describe it in a sentence (10 to 500 characters)." });
        if (_tenantProvider.GetTenantId() is not { } tenantId)
            return BadRequest(new { error = "No tenant." });
        try
        {
            return Ok(await _classifier.TuneAsync(tenantId, label, description, cancellationToken));
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message }); // written for the user by DocumentClassifier
        }
        catch (DocumentClassifierUnavailableException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "The agents service is not configured." });
        }
    }
}
