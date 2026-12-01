using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Services.Sandbox;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;
using Stripe;
using StripeCheckout = Stripe.Checkout;
using StripePortal = Stripe.BillingPortal;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>Stripe settings (section "Stripe"). Keys live in git-ignored settings / app secrets, never in git.</summary>
public sealed class StripeBillingOptions
{
    public const string SectionName = "Stripe";

    public bool Enabled { get; set; }
    /// <summary>sk_test_… / rk_test_… (or live, in production only).</summary>
    public string? SecretKey { get; set; }
    /// <summary>whsec_… of the webhook endpoint (or of `stripe listen` locally).</summary>
    public string? WebhookSecret { get; set; }
    /// <summary>Fallback currency for saved rows when Stripe cannot be reached; the plan's own currency comes from Stripe.</summary>
    public string Currency { get; set; } = "usd";
    /// <summary>
    /// Lookup keys of the Starter Prices in Stripe. The plan (amounts, currency, users and credits from the Product
    /// metadata) is read from Stripe, so a price change is: create a new Price and move the lookup key to it.
    /// </summary>
    public string? StarterMonthlyLookupKey { get; set; }
    /// <summary>Recurring yearly Price. Empty: yearly billing is not offered.</summary>
    public string? StarterAnnualLookupKey { get; set; }
    /// <summary>One-time setup fee Price, charged once per workspace, not refundable.</summary>
    public string? StarterSetupLookupKey { get; set; }
    /// <summary>How long the plan read from Stripe is cached.</summary>
    public int PlanCacheSeconds { get; set; } = 300;
    /// <summary>Stripe Tax on Checkout (needs Stripe Tax set up in the account).</summary>
    public bool AutomaticTax { get; set; }

    public bool IsConfigured => Enabled && !string.IsNullOrWhiteSpace(SecretKey);
}

/// <summary>
/// Bill-to details from the Billing details step: company name, postal address and (India) GST number. Saved on the
/// Stripe customer, so Stripe prints them on every invoice and receipt.
/// </summary>
public sealed record BillToDetails(
    string? Name, string? Line1, string? Line2, string? City, string? State, string? PostalCode, string? Country,
    string? GstNumber);

/// <summary>Contact from the Billing details step (who receives invoices).</summary>
public sealed record BillingContact(string? Name, string? Email, string? Phone);

public sealed class StripeBillingException(string message, int status = 400) : Exception(message)
{
    public int Status { get; } = status;
}

/// <summary>What the customer paid, for the success page's receipt.</summary>
public sealed record CheckoutPayment(
    long AmountTotal, string Currency, string? Email, string? InvoiceNumber, string? ReceiptUrl,
    DateTime? PaidAt, DateTime? NextPaymentAt, long? NextAmount, string? CardBrand, string? CardLast4);

/// <summary>One invoice for the License page's Recent invoices list. Amount in cents.</summary>
public sealed record SubscriptionInvoice(string Id, string? Number, DateTime Date, long Amount, string Currency,
    string Status, string? Url, string? PdfUrl);

/// <summary>
/// License page's Subscription card. Status, period end and the cancel flag come from the billing row (kept current by
/// the webhook); start date, price, card and invoices are read from Stripe when the page opens. Live = false when
/// Stripe could not be reached (the card then shows only the saved fields). Amounts in cents.
/// </summary>
public sealed record SubscriptionDetails(string Plan, int Users, string Status, DateTime? StartedAt,
    DateTime? CurrentPeriodEnd, bool CancelAtPeriodEnd, DateTime? CancelAt, DateTime? CanceledAt,
    long? NextAmount, string Currency, string? CardBrand, string? CardLast4, int? CardExpMonth, int? CardExpYear,
    IReadOnlyList<SubscriptionInvoice> Invoices, bool Live, string? BillingName = null, string? BillingEmail = null,
    bool Yearly = false, BillToDetails? BillTo = null);

/// <summary>Billing details saved with the last checkout (la_billing_details): invoice contact and bill-to address.</summary>
public sealed record SavedBillingDetails(BillingContact Contact, BillToDetails BillTo);

/// <summary>An invoice PDF from Stripe, for the License page's invoice viewer and download.</summary>
public sealed record InvoicePdf(byte[] Content, string FileName);

/// <summary>Where a Checkout payment stands for the success page.</summary>
public sealed record CheckoutStatus(string State, string? Message = null, CurrentLicense? License = null,
    CheckoutPayment? Payment = null, string? KeyId = null);

/// <summary>
/// Self-serve Starter through Stripe (Upgrade page): Checkout in subscription mode with the Starter Prices from Stripe
/// (<see cref="StarterPlanCatalog"/>: monthly or yearly, plus the one-time setup fee on the first invoice when EZOFIS
/// experts set the workspace up). When the payment succeeds the Starter key is issued, applied to
/// the workspace and emailed with the certificate, without staff approval. The success page and the webhook both
/// call <see cref="ActivateAsync"/>; a claim on the billing row makes sure only one of them issues the key.
/// Renewals extend the term; failed payments put the license in grace; a cancelled subscription expires it.
/// </summary>
public sealed class StripeBillingService(
    IOptions<StripeBillingOptions> options,
    IDbContextFactory<CatalogDbContext> dbFactory,
    LicenseCenterService center,
    LicenseApplyService apply,
    LicenseKeyMailer mailer,
    SandboxService sandbox,
    StarterPlanCatalog plans,
    TimeProvider clock,
    ILogger<StripeBillingService> logger)
{
    public const string Actor = "stripe";
    private const string Claimed = "CLAIMED";
    /// <summary>Checkout metadata: who sets the workspace up. Sessions without it always included the setup fee.</summary>
    private const string SetupKey = "setup";
    private const string SelfSetup = "self";
    /// <summary>Checkout metadata: how Starter renews. Sessions without it are monthly.</summary>
    private const string CycleKey = "cycle";
    private const string AnnualCycle = "annual";
    /// <summary>Checkout metadata: the plan's user limit when it was bought. Sessions without it use the default.</summary>
    private const string UsersKey = "users";
    private readonly StripeBillingOptions _o = options.Value;
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(20) };

    public bool IsConfigured => _o.IsConfigured;

    private StripeClient Client() => _o.IsConfigured
        ? new StripeClient(_o.SecretKey)
        : throw new StripeBillingException("Online payment is not set up on this server yet.", 503);

    /// <summary>Starts Checkout for Starter and returns the Stripe-hosted payment page URL.</summary>
    public async Task<(string Url, string SessionId)> CreateCheckoutAsync(
        Guid tenantId, string adminEmail, string returnBase, CancellationToken ct, BillToDetails? billTo = null,
        BillingContact? contact = null, bool expertSetup = true, bool annual = false)
    {
        var bill = billTo is null ? null : NormalizeBillTo(billTo);
        // Kept first, so the form is saved even when Stripe is not set up or fails; the session id is added below.
        await SaveBillingDetailsAsync(tenantId, contact, bill, null, ct);
        var client = Client();
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var tenant = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tenantId, ct)
            ?? throw new StripeBillingException("Workspace not found.", 404);
        if (tenant.Environment == TenantEnvironment.Sandbox)
            throw new StripeBillingException("Upgrade from your App workspace, not the sandbox.");
        var current = await apply.GetCurrentAsync(tenantId, ct);
        if (current is { IsPaid: true, Status: LicenseSubscriptionStatus.Active or LicenseSubscriptionStatus.Grace })
            throw new StripeBillingException("This workspace already has a paid plan.", 409);
        var plan = await plans.GetAsync(ct);
        if (annual && plan.AnnualPriceId is null)
            throw new StripeBillingException("Yearly billing is not available; choose monthly.");
        var inUse = current?.UsersInUse ?? 0;
        if (inUse > plan.Users)
            throw new StripeBillingException($"{inUse} people use this workspace. Starter includes {plan.Users} users; choose Business.");

        var row = await db.LaBillingSubscriptions.FirstOrDefaultAsync(b => b.TenantId == tenantId, ct);
        if (row is { Status: "active" or "past_due" or "trialing" } && row.KeyId is not null and not Claimed)
            throw new StripeBillingException("This workspace already has an online subscription.", 409);

        var now = clock.GetUtcNow().UtcDateTime;
        if (row == null)
        {
            var customer = await new CustomerService(client).CreateAsync(new CustomerCreateOptions
            {
                Name = tenant.Name,
                Email = adminEmail,
                Metadata = new() { ["tenant_id"] = tenantId.ToString() },
            }, new RequestOptions { IdempotencyKey = $"ezofis-customer-{tenantId}" }, ct);
            row = new LaBillingSubscription
            {
                TenantId = tenantId, StripeCustomerId = customer.Id, PlanCode = LicensePlanCode.Starter,
                Status = "checkout", CreatedAt = now, UpdatedAt = now,
            };
            db.LaBillingSubscriptions.Add(row);
        }
        if (bill is not null) await SaveBillToAsync(client, row.StripeCustomerId, bill, ct);

        var lines = new List<StripeCheckout.SessionLineItemOptions>
        {
            // Per-user price × the plan's users (Stripe product metadata "users"), e.g. $21 × 10 = $210/month.
            new() { Quantity = plan.Users, Price = annual ? plan.AnnualPriceId : plan.MonthlyPriceId },
        };
        // Self-setup pays the plan only; expert setup adds the one-time fee, once per workspace.
        if (expertSetup && !row.SetupFeePaid)
            lines.Add(new() { Quantity = 1, Price = plan.SetupPriceId });

        var session = await new StripeCheckout.SessionService(client).CreateAsync(new StripeCheckout.SessionCreateOptions
        {
            Mode = "subscription",
            Customer = row.StripeCustomerId,
            ClientReferenceId = tenantId.ToString(),
            LineItems = lines,
            Metadata = new()
            {
                ["tenant_id"] = tenantId.ToString(), ["plan"] = LicensePlanCode.Starter,
                [SetupKey] = expertSetup ? "expert" : SelfSetup,
                [CycleKey] = annual ? AnnualCycle : "monthly",
                [UsersKey] = plan.Users.ToString(System.Globalization.CultureInfo.InvariantCulture),
            },
            SubscriptionData = new() { Metadata = new() { ["tenant_id"] = tenantId.ToString(), ["plan"] = LicensePlanCode.Starter } },
            SuccessUrl = $"{returnBase}/upgrade/success?session_id={{CHECKOUT_SESSION_ID}}",
            CancelUrl = $"{returnBase}/upgrade?cancelled=1",
            AutomaticTax = _o.AutomaticTax ? new() { Enabled = true } : null,
            CustomerUpdate = _o.AutomaticTax ? new() { Address = "auto", Name = "auto" } : null,
        }, cancellationToken: ct);

        row.LastCheckoutSessionId = session.Id;
        row.UpdatedAt = now;
        await db.SaveChangesAsync(ct);
        await SaveBillingDetailsAsync(tenantId, contact, bill, session.Id, ct);
        logger.LogInformation("Stripe Checkout {SessionId} started for tenant {TenantId}.", session.Id, tenantId);
        return (session.Url, session.Id);
    }

    private static int _detailsTableReady;

    private const string DetailsTableSql = """
        CREATE TABLE IF NOT EXISTS license_authority.la_billing_details (
          tenant_id           uuid         PRIMARY KEY,
          contact_name        varchar(256),
          contact_email       varchar(256),
          contact_phone       varchar(64),
          company_name        varchar(256),
          line1               varchar(256),
          line2               varchar(256),
          city                varchar(128),
          state               varchar(128),
          postal_code         varchar(32),
          country             varchar(2),
          gst_number          varchar(32),
          checkout_session_id varchar(128),
          created_at          timestamptz  NOT NULL DEFAULT now(),
          updated_at          timestamptz  NOT NULL DEFAULT now()
        );
        """;

    /// <summary>
    /// Keeps the Billing details form (contact, bill-to address, GST number) in license_authority.la_billing_details, one
    /// row per App tenant, updated on every checkout. A failure is logged and never blocks the payment.
    /// </summary>
    private async Task SaveBillingDetailsAsync(
        Guid tenantId, BillingContact? contact, BillToDetails? bill, string? sessionId, CancellationToken ct)
    {
        if (contact is null && bill is null) return;
        static string? Clip(string? v, int max) =>
            string.IsNullOrWhiteSpace(v) ? null : v.Trim() is var t && t.Length > max ? t[..max] : v.Trim();
        try
        {
            await using var db = await dbFactory.CreateDbContextAsync(ct);
            if (Interlocked.CompareExchange(ref _detailsTableReady, 1, 0) == 0)
            {
                try { await db.Database.ExecuteSqlRawAsync(DetailsTableSql, ct); }
                catch { Interlocked.Exchange(ref _detailsTableReady, 0); throw; }
            }
            string? name = Clip(contact?.Name, 256), email = Clip(contact?.Email, 256), phone = Clip(contact?.Phone, 64),
                company = Clip(bill?.Name, 256), line1 = Clip(bill?.Line1, 256), line2 = Clip(bill?.Line2, 256),
                city = Clip(bill?.City, 128), state = Clip(bill?.State, 128), postal = Clip(bill?.PostalCode, 32),
                country = Clip(bill?.Country, 2), gst = Clip(bill?.GstNumber, 32);
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO license_authority.la_billing_details
                  (tenant_id, contact_name, contact_email, contact_phone, company_name, line1, line2, city, state,
                   postal_code, country, gst_number, checkout_session_id)
                VALUES ({tenantId}, {name}, {email}, {phone}, {company}, {line1}, {line2}, {city}, {state},
                   {postal}, {country}, {gst}, {sessionId})
                ON CONFLICT (tenant_id) DO UPDATE SET
                  contact_name = EXCLUDED.contact_name, contact_email = EXCLUDED.contact_email,
                  contact_phone = EXCLUDED.contact_phone, company_name = EXCLUDED.company_name,
                  line1 = EXCLUDED.line1, line2 = EXCLUDED.line2, city = EXCLUDED.city, state = EXCLUDED.state,
                  postal_code = EXCLUDED.postal_code, country = EXCLUDED.country, gst_number = EXCLUDED.gst_number,
                  checkout_session_id = COALESCE(EXCLUDED.checkout_session_id, la_billing_details.checkout_session_id),
                  updated_at = now()
                """, ct);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Could not save billing details for tenant {TenantId}.", tenantId);
        }
    }

    /// <summary>The Billing details saved for this workspace, or null when none were saved (or the table is missing).</summary>
    private async Task<SavedBillingDetails?> LoadBillingDetailsAsync(Guid tenantId, CancellationToken ct)
    {
        try
        {
            await using var db = await dbFactory.CreateDbContextAsync(ct);
            var conn = db.Database.GetDbConnection();
            await conn.OpenAsync(ct);
            await using var cmd = conn.CreateCommand();
            cmd.CommandText = """
                SELECT contact_name, contact_email, contact_phone, company_name, line1, line2, city, state,
                       postal_code, country, gst_number
                FROM license_authority.la_billing_details WHERE tenant_id = @tenant LIMIT 1
                """;
            var p = cmd.CreateParameter();
            p.ParameterName = "tenant";
            p.Value = tenantId;
            cmd.Parameters.Add(p);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            if (!await r.ReadAsync(ct)) return null;
            string? S(int i) => r.IsDBNull(i) ? null : r.GetString(i);
            return new SavedBillingDetails(
                new BillingContact(S(0), S(1), S(2)),
                new BillToDetails(S(3), S(4), S(5), S(6), S(7), S(8), S(9), S(10)));
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Could not read billing details for tenant {TenantId}.", tenantId);
            return null;
        }
    }

    /// <summary>
    /// License page Billing details (after payment): saves the bill-to name, address, GST number and billing email on
    /// the Stripe customer, so the next invoices print them, and keeps them in la_billing_details.
    /// </summary>
    public async Task<SubscriptionDetails?> UpdateBillingDetailsAsync(
        Guid tenantId, BillToDetails billTo, string? email, CancellationToken ct)
    {
        var bill = NormalizeBillTo(billTo);
        if (string.IsNullOrWhiteSpace(bill.Name)) throw new StripeBillingException("Enter the legal business name.");
        var mail = string.IsNullOrWhiteSpace(email) ? null : email.Trim();
        if (mail is null || !System.Net.Mail.MailAddress.TryCreate(mail, out _))
            throw new StripeBillingException("Enter a valid billing email.");
        var row = await GetSubscriptionAsync(tenantId, ct)
            ?? throw new StripeBillingException("This workspace does not pay online.", 404);
        var client = Client();
        await SaveBillToAsync(client, row.StripeCustomerId, bill, ct);
        await new CustomerService(client).UpdateAsync(row.StripeCustomerId,
            new CustomerUpdateOptions { Email = mail }, cancellationToken: ct);
        var saved = await LoadBillingDetailsAsync(tenantId, ct);
        await SaveBillingDetailsAsync(tenantId,
            new BillingContact(saved?.Contact.Name, mail, saved?.Contact.Phone), bill, null, ct);
        return await GetDetailsAsync(tenantId, ct);
    }

    /// <summary>One of this workspace's Stripe invoices as a PDF; null when it is not this workspace's invoice.</summary>
    public async Task<InvoicePdf?> GetInvoicePdfAsync(Guid tenantId, string invoiceId, CancellationToken ct)
    {
        var row = await GetSubscriptionAsync(tenantId, ct);
        if (row is null) return null;
        var invoice = await new InvoiceService(Client()).GetAsync(invoiceId, cancellationToken: ct);
        if (invoice.CustomerId != row.StripeCustomerId || string.IsNullOrWhiteSpace(invoice.InvoicePdf)) return null;
        var bytes = await Http.GetByteArrayAsync(invoice.InvoicePdf, ct);
        var name = string.Concat((invoice.Number ?? invoice.Id).Where(c => char.IsLetterOrDigit(c) || c is '-' or '_'));
        return new InvoicePdf(bytes, $"Invoice-{name}.pdf");
    }

    /// <summary>
    /// Success page and webhook: once the Checkout session is paid, issue the Starter key, apply it and email it.
    /// Safe to call many times; only the first caller issues the key.
    /// </summary>
    public async Task<CheckoutStatus> ActivateAsync(string sessionId, Guid? expectedTenantId, CancellationToken ct)
    {
        var client = Client();
        var session = await new StripeCheckout.SessionService(client).GetAsync(sessionId,
            new StripeCheckout.SessionGetOptions
            {
                Expand = ["subscription", "subscription.default_payment_method", "invoice"],
            }, cancellationToken: ct);
        if (!Guid.TryParse(session.ClientReferenceId, out var tenantId))
            throw new StripeBillingException("This payment does not belong to a workspace.", 404);
        if (expectedTenantId is { } expected && expected != tenantId)
            throw new StripeBillingException("This payment belongs to another workspace.", 403);
        if (session.Status != "complete" || session.PaymentStatus != "paid")
            return new CheckoutStatus(session.Status == "expired" ? "expired" : "pending");

        var sub = session.Subscription;
        var periodEnd = sub?.Items?.Data?.FirstOrDefault()?.CurrentPeriodEnd;
        var payment = PaymentOf(session, periodEnd);
        var now = clock.GetUtcNow().UtcDateTime;

        // Make sure the row exists and records the subscription, then claim the right to issue the key.
        await using (var db = await dbFactory.CreateDbContextAsync(ct))
        {
            var row = await db.LaBillingSubscriptions.FirstOrDefaultAsync(b => b.TenantId == tenantId, ct);
            if (row == null)
            {
                row = new LaBillingSubscription { TenantId = tenantId, StripeCustomerId = session.CustomerId, CreatedAt = now };
                db.LaBillingSubscriptions.Add(row);
            }
            row.StripeSubscriptionId = session.SubscriptionId;
            row.LastCheckoutSessionId = session.Id;
            row.Status = sub?.Status ?? "active";
            row.CurrentPeriodEnd = periodEnd;
            if (session.Metadata?.GetValueOrDefault(SetupKey) != SelfSetup) row.SetupFeePaid = true;
            row.UpdatedAt = now;
            await db.SaveChangesAsync(ct);
        }

        string? keyId;
        await using (var db = await dbFactory.CreateDbContextAsync(ct))
        {
            var claimed = await db.LaBillingSubscriptions
                .Where(b => b.TenantId == tenantId && b.KeyId == null)
                .ExecuteUpdateAsync(s => s.SetProperty(b => b.KeyId, Claimed), ct);
            keyId = await db.LaBillingSubscriptions.AsNoTracking().Where(b => b.TenantId == tenantId).Select(b => b.KeyId).FirstAsync(ct);
            if (claimed == 0)
            {
                if (keyId != Claimed)
                    return new CheckoutStatus("active", License: await apply.GetCurrentAsync(tenantId, ct), Payment: payment, KeyId: keyId);
                // Claimed, but the plan may already be applied by a call that stopped before recording its key
                // (older builds let a cancelled request leave the claim behind): the paid license means it is done.
                var current = await apply.GetCurrentAsync(tenantId, ct);
                return current is { IsPaid: true, IsTrial: false }
                    ? new CheckoutStatus("active", License: current, Payment: payment)
                    : new CheckoutStatus("activating", Payment: payment);
            }
        }

        // Once claimed, finish even if the caller goes away (a closed tab or a dropped poll): stopping half way would
        // leave the claim behind and the success page on "activating" for good.
        var done = CancellationToken.None;
        try
        {
            keyId = await IssueAndApplyAsync(tenantId, session, periodEnd, payment, done);
            await SetRowAsync(tenantId, b => { b.KeyId = keyId; b.LastError = null; }, done);
            return new CheckoutStatus("active", License: await apply.GetCurrentAsync(tenantId, done), Payment: payment, KeyId: keyId);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Stripe activation failed for tenant {TenantId}, session {SessionId}.", tenantId, sessionId);
            await SetRowAsync(tenantId, b => { b.KeyId = null; b.LastError = ex.Message; }, done);
            return new CheckoutStatus("failed",
                "Your payment went through, but the plan could not be activated automatically. EZOFIS has been told and will activate it for you.",
                Payment: payment);
        }
    }

    private async Task<string> IssueAndApplyAsync(Guid tenantId, StripeCheckout.Session session, DateTime? periodEnd,
        CheckoutPayment payment, CancellationToken ct)
    {
        Tenant tenant;
        await using (var db = await dbFactory.CreateDbContextAsync(ct))
            tenant = await db.Tenants.AsNoTracking().FirstAsync(t => t.Id == tenantId, ct);

        var today = DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);
        var termEnd = periodEnd is { } pe ? DateOnly.FromDateTime(pe)
            : IsAnnual(session) ? today.AddYears(1) : today.AddMonths(1);
        var users = UsersOf(session);
        await SyncStarterCatalogueAsync(users, ct);
        var deployment = await center.EnsureDeploymentAsync(tenant, Actor, ct);
        var created = await center.CreateKeyAsync(
            new KeyRequest(deployment.DeploymentId, LicenseKeyType.PlanActivation, Plan: LicensePlanCode.Starter,
                Users: users, CreditMode: LicenseCreditMode.Metered,
                TermStart: today, TermEnd: termEnd, OrderRef: session.SubscriptionId),
            Actor, LicenseKeySource.Stripe, ct);
        if (created.Errors.Count > 0) throw new InvalidOperationException(created.Errors[0].Message);
        if (created.ActivationCode is not { } code || created.Key.SignedToken is not { } token)
            throw new InvalidOperationException($"Key {created.Key.KeyId} needs approval ({string.Join(", ", created.ApprovalReasons)}).");

        var applied = await apply.ApplyAsync(tenantId, token, Actor, ct);
        if (!applied.Ok) throw new InvalidOperationException(applied.Errors[0].Message);
        sandbox.ForgetLock(tenantId);

        var mail = await mailer.SendAsync(created.Key.KeyId, code, Actor, ct, await ReceiptAsync(session, payment, ct));
        if (mail.Error != null) logger.LogWarning("Starter key {KeyId}: certificate email not sent: {Error}", created.Key.KeyId, mail.Error);
        logger.LogInformation("Stripe: Starter key {KeyId} issued and applied to {TenantId} (subscription {SubscriptionId}).",
            created.Key.KeyId, tenantId, session.SubscriptionId);
        return created.Key.KeyId;
    }

    private static bool IsAnnual(StripeCheckout.Session session) =>
        session.Metadata?.GetValueOrDefault(CycleKey) == AnnualCycle;

    /// <summary>
    /// Stripe decides Starter's users and credits, but the key rules check the license plan catalogue (Starter max
    /// users, credits). So before a paid Starter key is issued, the catalogue follows Stripe: its user cap is raised to
    /// the users bought (never lowered, so workspaces already on more users keep working) and its credits are set from
    /// the Stripe product's "credits". Otherwise a Stripe change to 12 users would fail with "Starter allows up to 10 users".
    /// </summary>
    private async Task SyncStarterCatalogueAsync(int users, CancellationToken ct)
    {
        var credits = (await plans.TryGetAsync(ct))?.Credits;
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var starter = await db.LaPlans.FirstOrDefaultAsync(p => p.PlanCode == LicensePlanCode.Starter, ct);
        if (starter is null) return;
        var changed = false;
        if (starter.MaxUsers is { } max && max < users) { starter.MaxUsers = users; changed = true; }
        if (starter.MinUsers > users) { starter.MinUsers = users; changed = true; }
        if (credits is { } c && starter.MinCredits != c) { starter.MinCredits = c; changed = true; }
        if (!changed) return;
        await db.SaveChangesAsync(ct);
        logger.LogInformation("Starter catalogue updated from Stripe: users {Min}–{Max}, credits {Credits}.",
            starter.MinUsers, starter.MaxUsers, starter.MinCredits);
    }

    /// <summary>Users of the Starter plan as it was when this session was paid.</summary>
    private static int UsersOf(StripeCheckout.Session session) =>
        int.TryParse(session.Metadata?.GetValueOrDefault(UsersKey), System.Globalization.NumberStyles.Integer,
            System.Globalization.CultureInfo.InvariantCulture, out var n) && n > 0 ? n : LicensePlanLimits.StarterUsers;

    /// <summary>Amount, receipt and card of a paid Checkout session (invoice expanded).</summary>
    private CheckoutPayment PaymentOf(StripeCheckout.Session session, DateTime? periodEnd)
    {
        var invoice = session.Invoice;
        var pm = session.Subscription?.DefaultPaymentMethod; // the card Checkout saved for the monthly payments
        return new CheckoutPayment(
            AmountTotal: session.AmountTotal ?? invoice?.AmountPaid ?? 0,
            Currency: (session.Currency ?? _o.Currency).ToUpperInvariant(),
            Email: session.CustomerDetails?.Email,
            InvoiceNumber: invoice?.Number,
            ReceiptUrl: invoice?.HostedInvoiceUrl,
            PaidAt: invoice?.StatusTransitions?.PaidAt ?? invoice?.Created,
            NextPaymentAt: periodEnd,
            // The renewal amount is the subscription's own price (the one-time setup fee is not on the subscription).
            NextAmount: session.Subscription?.Items?.Data?.FirstOrDefault() is { Price.UnitAmount: { } unit } item
                ? unit * Math.Max(1L, item.Quantity)
                : null,
            CardBrand: pm?.Card?.Brand,
            CardLast4: pm?.Card?.Last4);
    }

    /// <summary>The receipt for the activation email: amounts plus Stripe's invoice PDF (when it can be downloaded).</summary>
    private async Task<PaymentReceipt> ReceiptAsync(StripeCheckout.Session session, CheckoutPayment payment, CancellationToken ct)
    {
        byte[]? pdf = null;
        if (session.Invoice?.InvoicePdf is { } pdfUrl)
        {
            try { pdf = await Http.GetByteArrayAsync(pdfUrl, ct); }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
            {
                logger.LogWarning(ex, "Stripe receipt PDF for {InvoiceId} could not be downloaded; the email links to it instead.", session.InvoiceId);
            }
        }
        return new PaymentReceipt(
            Money(payment.AmountTotal, payment.Currency), payment.InvoiceNumber, payment.ReceiptUrl, pdf,
            payment.NextPaymentAt is { } next ? DateOnly.FromDateTime(next) : null,
            payment.NextAmount is { } n ? Money(n, payment.Currency) : null, IsAnnual(session));
    }

    private static string Money(long cents, string currency) =>
        (currency.Equals("USD", StringComparison.OrdinalIgnoreCase) ? "$" : currency.ToUpperInvariant() + " ")
        + (cents / 100m).ToString("N2", System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>Stripe Customer Portal (card, invoices, cancel at period end) for a workspace that pays in Stripe.</summary>
    /// <summary>India GSTIN: 2-digit state code, PAN (5 letters, 4 digits, 1 letter), entity number, "Z", check character.</summary>
    private static readonly System.Text.RegularExpressions.Regex GstinPattern =
        new("^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$", System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    /// <summary>Trims and checks the bill-to details before anything is sent to Stripe.</summary>
    internal static BillToDetails NormalizeBillTo(BillToDetails b)
    {
        static string? Clean(string? v) => string.IsNullOrWhiteSpace(v) ? null : v.Trim();
        var country = Clean(b.Country)?.ToUpperInvariant();
        var gst = Clean(b.GstNumber)?.Replace(" ", "").ToUpperInvariant();
        if (country is not null && (country.Length != 2 || !country.All(char.IsAsciiLetterUpper)))
            throw new StripeBillingException("Choose the country of the billing address.");
        if (Clean(b.Line1) is null || Clean(b.City) is null || Clean(b.PostalCode) is null || country is null)
            throw new StripeBillingException("Enter the bill-to address: street, city, postal code and country.");
        if (gst is not null)
        {
            if (country != "IN") throw new StripeBillingException("A GST number goes with an address in India.");
            if (!GstinPattern.IsMatch(gst))
                throw new StripeBillingException("Enter a valid GST number: 15 characters, for example 29ABCDE1234F1Z5.");
        }
        return new BillToDetails(Clean(b.Name), Clean(b.Line1), Clean(b.Line2), Clean(b.City), Clean(b.State),
            Clean(b.PostalCode), country, gst);
    }

    /// <summary>
    /// Puts the bill-to name, address and GST number on the Stripe customer, so invoices and receipts show them.
    /// A new GST number replaces the one saved before.
    /// </summary>
    private static async Task SaveBillToAsync(StripeClient client, string customerId, BillToDetails b, CancellationToken ct)
    {
        await new CustomerService(client).UpdateAsync(customerId, new CustomerUpdateOptions
        {
            Name = b.Name,
            Address = new AddressOptions
            {
                Line1 = b.Line1, Line2 = b.Line2, City = b.City, State = b.State, PostalCode = b.PostalCode,
                Country = b.Country,
            },
        }, cancellationToken: ct);

        var taxIds = new CustomerTaxIdService(client);
        var existing = await taxIds.ListAsync(customerId, new CustomerTaxIdListOptions { Limit = 100 }, cancellationToken: ct);
        foreach (var old in existing.Data.Where(t => t.Type == "in_gst" && t.Value != b.GstNumber))
            await taxIds.DeleteAsync(customerId, old.Id, cancellationToken: ct);
        if (b.GstNumber is not null && !existing.Data.Any(t => t.Type == "in_gst" && t.Value == b.GstNumber))
            await taxIds.CreateAsync(customerId, new CustomerTaxIdCreateOptions { Type = "in_gst", Value = b.GstNumber },
                cancellationToken: ct);
    }

    public async Task<string> CreatePortalAsync(Guid tenantId, string returnBase, CancellationToken ct)
    {
        var client = Client();
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var row = await db.LaBillingSubscriptions.AsNoTracking().FirstOrDefaultAsync(b => b.TenantId == tenantId, ct)
            ?? throw new StripeBillingException("This workspace does not pay online.", 404);
        var portal = await new StripePortal.SessionService(client).CreateAsync(new StripePortal.SessionCreateOptions
        {
            Customer = row.StripeCustomerId,
            ReturnUrl = $"{returnBase}/settings?page=license",
        }, cancellationToken: ct);
        return portal.Url;
    }

    /// <summary>
    /// Subscription card on the License page: null when the workspace does not pay online. A Stripe outage never breaks
    /// the page: the saved status and dates are returned with Live = false.
    /// </summary>
    public async Task<SubscriptionDetails?> GetDetailsAsync(Guid tenantId, CancellationToken ct)
    {
        var row = await GetSubscriptionAsync(tenantId, ct);
        if (row is null) return null;
        var form = await LoadBillingDetailsAsync(tenantId, ct);
        var saved = new SubscriptionDetails(
            row.PlanCode, LicensePlanLimits.StarterUsers, row.Status, row.CreatedAt, row.CurrentPeriodEnd,
            row.CancelAtPeriodEnd, row.CancelAtPeriodEnd ? row.CurrentPeriodEnd : null, null, null,
            _o.Currency.ToUpperInvariant(), null, null, null, null, [], Live: false,
            BillingName: form?.BillTo.Name, BillingEmail: form?.Contact.Email, BillTo: form?.BillTo);
        if (!_o.IsConfigured) return saved;
        try
        {
            var client = Client();
            var sub = await new SubscriptionService(client).GetAsync(row.StripeSubscriptionId,
                new SubscriptionGetOptions { Expand = ["default_payment_method", "customer", "items.data.price.product"] }, cancellationToken: ct);
            var item = sub.Items?.Data?.FirstOrDefault();
            var periodEnd = item?.CurrentPeriodEnd ?? row.CurrentPeriodEnd;
            var card = sub.DefaultPaymentMethod?.Card;
            var invoices = await new InvoiceService(client).ListAsync(
                new InvoiceListOptions { Customer = row.StripeCustomerId, Limit = 24 }, cancellationToken: ct);
            var ended = sub.Status == "canceled";
            // Cancelling = it ends when the paid month ends (Manage billing → Cancel sets cancel_at_period_end, or
            // cancel_at at the period end). A cancel_at months later is Stripe test mode's 90-day auto-cancel: ignored.
            DateTime? cancelAt = sub.CancelAtPeriodEnd ? periodEnd
                : sub.CancelAt is { } at && periodEnd is { } pe && at <= pe.AddDays(1) ? at : null;
            return saved with
            {
                Status = sub.Status,
                // Per-user prices: the quantity bought is the users. Older flat-price subscriptions have quantity 1.
                Users = item is { Quantity: > 1 } ? (int)item.Quantity
                    : int.TryParse(item?.Price?.Product?.Metadata?.GetValueOrDefault("users"), out var u) && u > 0 ? u : saved.Users,
                StartedAt = sub.StartDate,
                CurrentPeriodEnd = periodEnd,
                CancelAtPeriodEnd = cancelAt != null,
                CancelAt = cancelAt,
                CanceledAt = sub.CanceledAt,
                NextAmount = ended || cancelAt != null ? null
                    : item?.Price?.UnitAmount is { } unit ? unit * (item.Quantity > 0 ? item.Quantity : 1) : saved.NextAmount,
                Currency = (item?.Price?.Currency ?? _o.Currency).ToUpperInvariant(),
                CardBrand = card?.Brand,
                CardLast4 = card?.Last4,
                CardExpMonth = card is null ? null : (int)card.ExpMonth,
                CardExpYear = card is null ? null : (int)card.ExpYear,
                Invoices = invoices.Data
                    .Where(i => i.Status is not "draft")
                    .Select(i => new SubscriptionInvoice(i.Id, i.Number, i.StatusTransitions?.PaidAt ?? i.Created,
                        i.Status == "paid" ? i.AmountPaid : i.AmountDue, (i.Currency ?? _o.Currency).ToUpperInvariant(),
                        i.Status ?? "open", i.HostedInvoiceUrl, i.InvoicePdf))
                    .ToList(),
                // Billing information as the Stripe customer holds it (edited in Manage billing).
                BillingName = sub.Customer?.Name ?? saved.BillingName,
                BillingEmail = sub.Customer?.Email ?? saved.BillingEmail,
                // The address as Stripe holds it (Manage billing can change it); the GST number as saved with the form.
                BillTo = sub.Customer?.Address is { Line1: not null } a
                    ? new BillToDetails(sub.Customer.Name ?? form?.BillTo.Name, a.Line1, a.Line2, a.City, a.State,
                        a.PostalCode, a.Country, form?.BillTo.GstNumber)
                    : saved.BillTo,
                Yearly = item?.Price?.Recurring?.Interval == "year",
                Live = true,
            };
        }
        catch (StripeException ex)
        {
            logger.LogWarning(ex, "Stripe subscription details for tenant {TenantId} not available; showing saved fields.", tenantId);
            return saved;
        }
    }

    /// <summary>
    /// Cancels a Stripe subscription straight away (no proration, no final invoice). Used when staff delete a test tenant,
    /// so the subscription does not try to renew a workspace that no longer exists.
    /// </summary>
    public async Task CancelSubscriptionNowAsync(string subscriptionId, CancellationToken ct) =>
        await new SubscriptionService(Client()).CancelAsync(subscriptionId, cancellationToken: ct);

    /// <summary>Whether this workspace pays through Stripe (for the "Manage billing" button).</summary>
    public async Task<LaBillingSubscription?> GetSubscriptionAsync(Guid tenantId, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        return await db.LaBillingSubscriptions.AsNoTracking().FirstOrDefaultAsync(b => b.TenantId == tenantId && b.StripeSubscriptionId != null, ct);
    }

    /// <summary>Verifies and handles a webhook delivery. Each event id is handled once.</summary>
    public async Task HandleWebhookAsync(string json, string? signature, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(_o.WebhookSecret)) throw new StripeBillingException("Webhook secret not configured.", 503);
        Event evt;
        try { evt = EventUtility.ConstructEvent(json, signature, _o.WebhookSecret, throwOnApiVersionMismatch: false); }
        catch (StripeException) { throw new StripeBillingException("Invalid signature.", 400); }

        await using (var db = await dbFactory.CreateDbContextAsync(ct))
        {
            if (await db.LaStripeEvents.AnyAsync(e => e.EventId == evt.Id && e.ProcessedAt != null, ct)) return;
            if (!await db.LaStripeEvents.AnyAsync(e => e.EventId == evt.Id, ct))
            {
                db.LaStripeEvents.Add(new LaStripeEvent { EventId = evt.Id, Type = evt.Type, ReceivedAt = clock.GetUtcNow().UtcDateTime });
                await db.SaveChangesAsync(ct);
            }
        }

        string? error = null;
        try
        {
            switch (evt.Type)
            {
                case EventTypes.CheckoutSessionCompleted:
                case EventTypes.CheckoutSessionAsyncPaymentSucceeded:
                    if (evt.Data.Object is StripeCheckout.Session s && s.Mode == "subscription")
                    {
                        var r = await ActivateAsync(s.Id, null, ct);
                        if (r.State == "failed") error = r.Message;
                    }
                    break;
                case EventTypes.InvoicePaid:
                    if (evt.Data.Object is Invoice paid) await OnInvoicePaidAsync(paid, ct);
                    break;
                case EventTypes.InvoicePaymentFailed:
                    if (evt.Data.Object is Invoice failed) await OnPaymentFailedAsync(failed, ct);
                    break;
                case EventTypes.CustomerSubscriptionUpdated:
                case EventTypes.CustomerSubscriptionDeleted:
                    if (evt.Data.Object is Subscription sub) await OnSubscriptionChangedAsync(sub, evt.Type == EventTypes.CustomerSubscriptionDeleted, ct);
                    break;
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex, "Stripe webhook {EventId} ({Type}) failed.", evt.Id, evt.Type);
            error = ex.Message;
        }

        await using (var db = await dbFactory.CreateDbContextAsync(ct))
        {
            var row = await db.LaStripeEvents.FirstAsync(e => e.EventId == evt.Id, ct);
            row.Error = error;
            if (error == null) row.ProcessedAt = clock.GetUtcNow().UtcDateTime;
            await db.SaveChangesAsync(ct);
        }
        // An unprocessed event makes Stripe retry it later.
        if (error != null) throw new StripeBillingException("Event not processed; Stripe will retry.", 500);
    }

    /// <summary>A renewal was paid: extend the license term to the new period end (no new key, no email).</summary>
    private async Task OnInvoicePaidAsync(Invoice invoice, CancellationToken ct)
    {
        if (invoice.BillingReason != "subscription_cycle") return; // the first invoice is handled by Checkout
        var subId = invoice.Parent?.SubscriptionDetails?.SubscriptionId;
        if (subId == null) return;
        var sub = await new SubscriptionService(Client()).GetAsync(subId, cancellationToken: ct);
        var periodEnd = sub.Items?.Data?.FirstOrDefault()?.CurrentPeriodEnd;
        var tenantId = await TenantForSubscriptionAsync(subId, ct);
        if (tenantId == null || periodEnd == null) return;

        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var lic = await db.LicSubscriptions.FirstOrDefaultAsync(s => s.TenantId == tenantId, ct);
        if (lic == null || lic.Plan != LicensePlanCode.Starter) return;
        var end = DateOnly.FromDateTime(periodEnd.Value);
        if (lic.TermEnd is { } cur && cur >= end && lic.Status == LicenseSubscriptionStatus.Active) return;
        var now = clock.GetUtcNow().UtcDateTime;
        var before = new { lic.Status, lic.TermEnd };
        lic.TermEnd = end;
        lic.GraceUntil = end.AddDays(lic.GraceDays);
        lic.Status = LicenseSubscriptionStatus.Active;
        lic.UpdatedAt = now;
        db.LicAuditLog.Add(new LicAuditEntry
        {
            At = now, TenantId = tenantId, Actor = Actor, Action = "STRIPE_RENEWED",
            DetailJson = System.Text.Json.JsonSerializer.Serialize(new { invoice = invoice.Id, before, termEnd = end }, LicenseFormat.Json),
        });
        var row = await db.LaBillingSubscriptions.FirstOrDefaultAsync(b => b.TenantId == tenantId, ct);
        if (row != null) { row.Status = sub.Status; row.CurrentPeriodEnd = periodEnd; row.UpdatedAt = now; }
        await db.SaveChangesAsync(ct);
        sandbox.ForgetLock(tenantId.Value);
        logger.LogInformation("Stripe: Starter renewed for {TenantId} until {End}.", tenantId, end);
    }

    /// <summary>A renewal payment failed: Stripe retries it; meanwhile the license is in grace.</summary>
    private async Task OnPaymentFailedAsync(Invoice invoice, CancellationToken ct)
    {
        var subId = invoice.Parent?.SubscriptionDetails?.SubscriptionId;
        if (subId == null || invoice.BillingReason != "subscription_cycle") return;
        var tenantId = await TenantForSubscriptionAsync(subId, ct);
        if (tenantId == null) return;
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var lic = await db.LicSubscriptions.FirstOrDefaultAsync(s => s.TenantId == tenantId, ct);
        if (lic is not { Status: LicenseSubscriptionStatus.Active }) return;
        var now = clock.GetUtcNow().UtcDateTime;
        lic.Status = LicenseSubscriptionStatus.Grace;
        lic.UpdatedAt = now;
        db.LicAuditLog.Add(new LicAuditEntry { At = now, TenantId = tenantId, Actor = Actor, Action = "STRIPE_PAYMENT_FAILED", DetailJson = $"{{\"invoice\":\"{invoice.Id}\"}}" });
        await db.SaveChangesAsync(ct);
        logger.LogWarning("Stripe: renewal payment failed for {TenantId} (invoice {InvoiceId}); license in grace.", tenantId, invoice.Id);
    }

    /// <summary>Keeps the billing row in step; a deleted subscription (cancelled or unpaid) expires the license.</summary>
    private async Task OnSubscriptionChangedAsync(Subscription sub, bool deleted, CancellationToken ct)
    {
        var tenantId = await TenantForSubscriptionAsync(sub.Id, ct);
        if (tenantId == null) return;
        var now = clock.GetUtcNow().UtcDateTime;
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var row = await db.LaBillingSubscriptions.FirstAsync(b => b.TenantId == tenantId, ct);
        row.Status = deleted ? "canceled" : sub.Status;
        row.CancelAtPeriodEnd = sub.CancelAtPeriodEnd;
        row.CurrentPeriodEnd = sub.Items?.Data?.FirstOrDefault()?.CurrentPeriodEnd ?? row.CurrentPeriodEnd;
        row.UpdatedAt = now;
        if (deleted)
        {
            var lic = await db.LicSubscriptions.FirstOrDefaultAsync(s => s.TenantId == tenantId, ct);
            if (lic is { Plan: LicensePlanCode.Starter } && lic.Status != LicenseSubscriptionStatus.Expired)
            {
                lic.Status = LicenseSubscriptionStatus.Expired;
                lic.UpdatedAt = now;
                db.LicAuditLog.Add(new LicAuditEntry { At = now, TenantId = tenantId, Actor = Actor, Action = "STRIPE_SUBSCRIPTION_ENDED", DetailJson = $"{{\"subscription\":\"{sub.Id}\"}}" });
            }
        }
        await db.SaveChangesAsync(ct);
        sandbox.ForgetLock(tenantId.Value);
    }

    private async Task<Guid?> TenantForSubscriptionAsync(string subscriptionId, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        return await db.LaBillingSubscriptions.AsNoTracking().Where(b => b.StripeSubscriptionId == subscriptionId)
            .Select(b => (Guid?)b.TenantId).FirstOrDefaultAsync(ct);
    }

    private async Task SetRowAsync(Guid tenantId, Action<LaBillingSubscription> change, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var row = await db.LaBillingSubscriptions.FirstAsync(b => b.TenantId == tenantId, ct);
        change(row);
        row.UpdatedAt = clock.GetUtcNow().UtcDateTime;
        await db.SaveChangesAsync(ct);
    }
}

/// <summary>Plan limits shared by the license controller and Stripe billing.</summary>
public static class LicensePlanLimits
{
    /// <summary>Default Starter users, used only when the plan cannot be read from Stripe (its Product metadata "users" wins).</summary>
    public const int StarterUsers = 10;
}
