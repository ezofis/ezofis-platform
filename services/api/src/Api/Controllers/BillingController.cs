using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.Licensing;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Self-serve Starter through Stripe: start Checkout, confirm the payment on the success page, the Stripe webhook,
/// and the Customer Portal. Under api/license so a locked trial can still pay.
/// </summary>
[ApiController]
[Route("api/license/billing")]
[Authorize]
public sealed class BillingController(
    ITenantProvider tenantProvider,
    StripeBillingService billing,
    StarterPlanCatalog plans,
    IConfiguration configuration,
    ILogger<BillingController> logger) : ControllerBase
{
    /// <summary>Is online payment available (the Upgrade page shows "Continue to payment" for Starter when it is).</summary>
    [HttpGet("config")]
    public async Task<IActionResult> Config(CancellationToken ct)
    {
        var sub = tenantProvider.GetTenantId() is { } tenantId ? await billing.GetSubscriptionAsync(tenantId, ct) : null;
        return Ok(new
        {
            enabled = billing.IsConfigured,
            hasSubscription = sub != null,
            setupFeePaid = sub?.SetupFeePaid ?? false,
            status = sub?.Status,
            currentPeriodEnd = sub?.CurrentPeriodEnd,
            cancelAtPeriodEnd = sub?.CancelAtPeriodEnd ?? false,
        });
    }

    /// <summary>The Starter plan as Stripe holds it, for the Upgrade page (amounts in cents); 503 when Stripe is not set up or cannot be read.</summary>
    [HttpGet("plan")]
    public Task<IActionResult> Plan(CancellationToken ct) => Run(async () =>
    {
        var p = await plans.GetAsync(ct);
        return Ok(new
        {
            name = p.Name,
            currency = p.Currency,
            interval = "month",
            // Per user (the Stripe Price) and the workspace total (× users).
            monthlyPerUser = p.MonthlyPerUser,
            annualPerUser = p.AnnualPerUser,
            monthlyAmount = p.MonthlyAmount,
            annualAmount = p.AnnualAmount,
            setupFee = p.SetupFee,
            users = p.Users,
            credits = p.Credits,
        });
    });

    /// <param name="Origin">The web app's origin (window.location.origin), for the success and cancel links.</param>
    /// <param name="BillTo">Optional bill-to details, saved on the Stripe customer so they print on every invoice.</param>
    /// <param name="Contact">Optional invoice contact (name, email, phone), kept with the bill-to details.</param>
    /// <param name="ExpertSetup">false: the customer sets the workspace up themselves, so no setup fee. true or not sent: EZOFIS experts set it up and the one-time setup fee is added.</param>
    /// <param name="Annual">true: Starter is billed once a year. false or not sent: every month.</param>
    public sealed record CheckoutRequest(string? Origin, BillToDetails? BillTo = null, BillingContact? Contact = null,
        bool? ExpertSetup = null, bool? Annual = null);

    /// <summary>Starts Stripe Checkout for Starter; returns the Stripe payment page URL and the checkout session id.</summary>
    [HttpPost("checkout")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public Task<IActionResult> Checkout([FromBody] CheckoutRequest req, CancellationToken ct) => Run(async () =>
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var email = User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email) ?? "";
        var (url, sessionId) = await billing.CreateCheckoutAsync(
            tenantId, email, ReturnBase(req.Origin), ct, req.BillTo, req.Contact, req.ExpertSetup ?? true,
            req.Annual ?? false);
        // sessionId lets the app wait for this payment while Stripe is open in its own tab.
        return Ok(new { url, sessionId });
    });

    /// <summary>Success page: activates the plan once Stripe says the session is paid (pending / active / failed).</summary>
    [HttpGet("checkout/{sessionId}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public Task<IActionResult> CheckoutStatus(string sessionId, CancellationToken ct) => Run(async () =>
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        if (!sessionId.StartsWith("cs_", StringComparison.Ordinal)) return BadRequest(new { error = "Unknown payment." });
        return Ok(await billing.ActivateAsync(sessionId, tenantId, ct));
    });

    /// <summary>License page Subscription card: status, next payment, card and recent invoices. 204 when not paying online.</summary>
    [HttpGet("subscription")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public Task<IActionResult> Subscription(CancellationToken ct) => Run(async () =>
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        var details = await billing.GetDetailsAsync(tenantId, ct);
        return details is null ? NoContent() : Ok(details);
    });

    /// <param name="BillTo">Legal business name, bill-to address and (India) GST number.</param>
    /// <param name="Email">Billing email that receives the invoices.</param>
    public sealed record BillingDetailsRequest(BillToDetails BillTo, string? Email);

    /// <summary>License page Billing details after payment: saves the bill-to details on the Stripe customer.</summary>
    [HttpPut("details")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public Task<IActionResult> UpdateDetails([FromBody] BillingDetailsRequest req, CancellationToken ct) => Run(async () =>
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        if (req.BillTo is null) return BadRequest(new { error = "Enter the billing details." });
        var details = await billing.UpdateBillingDetailsAsync(tenantId, req.BillTo, req.Email, ct);
        return details is null ? NoContent() : Ok(details);
    });

    /// <summary>One of this workspace's invoices as a PDF (License page invoice viewer and download).</summary>
    [HttpGet("invoices/{invoiceId}/pdf")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public Task<IActionResult> InvoicePdf(string invoiceId, CancellationToken ct) => Run(async () =>
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        if (!invoiceId.StartsWith("in_", StringComparison.Ordinal)) return NotFound(new { error = "Invoice not found." });
        var pdf = await billing.GetInvoicePdfAsync(tenantId, invoiceId, ct);
        return pdf is null
            ? NotFound(new { error = "Invoice not found." })
            : File(pdf.Content, "application/pdf", pdf.FileName);
    });

    /// <summary>Stripe Customer Portal: update the card, see invoices, cancel at the end of the month.</summary>
    [HttpPost("portal")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public Task<IActionResult> Portal([FromBody] CheckoutRequest req, CancellationToken ct) => Run(async () =>
    {
        if (tenantProvider.GetTenantId() is not { } tenantId) return BadRequest(new { error = "Tenant not resolved." });
        return Ok(new { url = await billing.CreatePortalAsync(tenantId, ReturnBase(req.Origin), ct) });
    });

    /// <summary>Stripe webhook (signature checked with Stripe:WebhookSecret). Register this URL in the Stripe dashboard.</summary>
    [HttpPost("stripe/webhook")]
    [AllowAnonymous]
    public async Task<IActionResult> Webhook(CancellationToken ct)
    {
        using var reader = new StreamReader(Request.Body);
        var json = await reader.ReadToEndAsync(ct);
        try
        {
            await billing.HandleWebhookAsync(json, Request.Headers["Stripe-Signature"].FirstOrDefault(), ct);
            return Ok();
        }
        catch (StripeBillingException ex)
        {
            logger.LogWarning("Stripe webhook rejected: {Message}", ex.Message);
            return StatusCode(ex.Status, new { error = ex.Message });
        }
    }

    private async Task<IActionResult> Run(Func<Task<IActionResult>> action)
    {
        try { return await action(); }
        catch (StripeBillingException ex) { return StatusCode(ex.Status, new { error = ex.Message }); }
        catch (Stripe.StripeException ex)
        {
            logger.LogError(ex, "Stripe call failed.");
            return StatusCode(502, new { error = "The payment service is not available right now. Try again in a minute." });
        }
    }

    /// <summary>
    /// The web app's origin for Stripe's return links: the one the browser sent when it is localhost or under the
    /// app's own domain, else Licensing:AppUrl.
    /// </summary>
    private string ReturnBase(string? origin)
    {
        var app = (configuration["Licensing:AppUrl"] ?? configuration["RepositoryShare:FrontendBaseUrl"] ?? "https://cloud.ezofis.com").Trim().TrimEnd('/');
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var o) || o.Scheme is not ("http" or "https")) return app;
        var appHost = Uri.TryCreate(app, UriKind.Absolute, out var a) ? a.Host : "";
        var ok = o.IsLoopback || o.Host.Equals(appHost, StringComparison.OrdinalIgnoreCase)
                 || o.Host.EndsWith(".ezofis.com", StringComparison.OrdinalIgnoreCase);
        return ok ? o.GetLeftPart(UriPartial.Authority) : app;
    }
}
