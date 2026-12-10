using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Webhooks from connections that feed synced tables (Settings › Tables). QuickBooks: set this URL and copy
/// the Verifier Token into <c>DataTableWebhooks:QuickBooksVerifierToken</c> in the Intuit developer app.
/// </summary>
[ApiController]
[Route("api/data-tables/webhooks")]
public sealed class DataTableWebhooksController : ControllerBase
{
    private readonly IServiceScopeFactory _scopes;
    private readonly IDataTableWebhookService _webhooks;
    private readonly ILogger<DataTableWebhooksController> _logger;

    public DataTableWebhooksController(
        IServiceScopeFactory scopes, IDataTableWebhookService webhooks, ILogger<DataTableWebhooksController> logger)
    {
        _scopes = scopes;
        _webhooks = webhooks;
        _logger = logger;
    }

    /// <summary>
    /// QuickBooks change notification (records created, updated or deleted in a company). Intuit expects an
    /// answer within seconds, so the call is checked, answered, and the tables sync in the background.
    /// </summary>
    [AllowAnonymous]
    [HttpPost("quickbooks")]
    public async Task<IActionResult> QuickBooks(CancellationToken cancellationToken)
    {
        if (!_webhooks.QuickBooksEnabled)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "QuickBooks webhooks are not configured." });

        using var reader = new StreamReader(Request.Body);
        var body = await reader.ReadToEndAsync(cancellationToken);
        var signature = Request.Headers["intuit-signature"].FirstOrDefault();
        if (!_webhooks.VerifyQuickBooks(body, signature))
        {
            _logger.LogWarning("QuickBooks webhook rejected: invalid signature.");
            return Unauthorized(new { error = "Invalid signature." });
        }

        _ = Task.Run(async () =>
        {
            using var scope = _scopes.CreateScope();
            try
            {
                await scope.ServiceProvider.GetRequiredService<IDataTableWebhookService>()
                    .HandleQuickBooksAsync(body, signature, CancellationToken.None);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "QuickBooks webhook processing failed.");
            }
        });
        return Ok(new { accepted = true });
    }
}
