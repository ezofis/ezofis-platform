using System.Globalization;
using System.Net;
using System.Net.Mail;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>
/// The payment behind a self-serve plan (Stripe): shown in the activation email, with the receipt PDF attached when
/// Stripe provided one.
/// </summary>
public sealed record PaymentReceipt(string AmountPaid, string? InvoiceNumber, string? ReceiptUrl, byte[]? ReceiptPdf, DateOnly? NextPayment, string? NextAmount, bool Yearly = false);

/// <summary>Who the license email went to, or why it was not sent (the key is issued either way).</summary>
public sealed record LicenseMailResult(string? SentTo, string? Error);

/// <summary>
/// Emails a newly signed key to the customer's admin (License Module spec, section 6 "Deliver"): the activation code
/// and how to apply it, with the License Certificate (PDF) and the signed .lic file attached. Sent when staff issue,
/// approve or regenerate a key. Uses the platform mail account (dbo.mailsettings, Preference 1). A mail failure never
/// undoes the key: staff see the error and can copy the code instead.
/// </summary>
public sealed class LicenseKeyMailer(
    IDbContextFactory<CatalogDbContext> dbFactory,
    IConfiguration configuration,
    TimeProvider clock,
    ILogger<LicenseKeyMailer> logger)
{
    private static readonly Dictionary<string, string> KeyTypes = new()
    {
        ["PLAN_ACTIVATION"] = "Plan activation",
        ["PLAN_UPGRADE"] = "Plan upgrade",
        ["RENEWAL"] = "Renewal",
        ["ADDON_USERS"] = "Additional users",
        ["ADDON_CREDITS"] = "Additional credits",
        ["FEATURE"] = "Add-on feature",
        ["TRIAL_EXTENSION"] = "Trial extension",
    };

    /// <param name="paid">
    /// Set for a plan bought online (Stripe): the key is already applied, so the email says the plan is active (no code
    /// to paste) and attaches the payment receipt next to the certificate.
    /// </param>
    public async Task<LicenseMailResult> SendAsync(string keyId, string activationCode, string actor, CancellationToken ct,
        PaymentReceipt? paid = null)
    {
        try
        {
            await using var db = await dbFactory.CreateDbContextAsync(ct);
            var key = await db.LaLicenseKeys.AsNoTracking().FirstAsync(k => k.KeyId == keyId, ct);
            if (key.SignedToken == null) return new(null, "The key is not signed yet.");
            var dep = await db.LaDeployments.AsNoTracking().FirstAsync(d => d.DeploymentId == key.DeploymentId, ct);
            var entity = await db.LaEntities.AsNoTracking().FirstAsync(e => e.EntityId == dep.EntityId, ct);
            var customer = await db.LaCustomers.AsNoTracking().FirstAsync(c => c.CustomerId == entity.CustomerId, ct);
            var tenant = dep.TenantId is { } tid
                ? await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tid, ct)
                : null;

            var to = FirstEmail(customer.ContactEmail, tenant?.Email);
            if (to == null) return new(null, "No email address for this customer. Add a contact email on the customer.");

            var settings = await MailSettingsAsync(db, ct);
            if (settings == null)
                return new(null, "Email is not set up (mail settings missing). Copy the code and send it yourself.");

            var payload = JsonSerializer.Deserialize<LicensePayload>(key.PayloadJson, LicenseFormat.Json)!;
            var planNames = await db.LaPlans.AsNoTracking().ToDictionaryAsync(p => p.PlanCode, p => p.Name, ct);
            var featureNames = await db.LaFeatures.AsNoTracking().ToDictionaryAsync(f => f.FeatureCode, f => f.Name, ct);
            var info = new CertificateInfo(
                key, payload, customer, entity, dep, tenant?.Name, activationCode,
                payload.Plan is { } pc && planNames.TryGetValue(pc, out var pn) ? pn : payload.Plan,
                payload.Features.Select(f => (featureNames.TryGetValue(f.Code, out var n) ? n : f.Code) + (f.Qty > 1 ? $" ×{f.Qty}" : "")).ToList(),
                tenant?.Email ?? customer.ContactEmail);

            var pdf = BuildCertificate(info);
            var lic = Encoding.UTF8.GetBytes(LicenseFile.Write(key.SignedToken));
            var licName = LicenseFile.FileName(dep.TenantId?.ToString() ?? dep.InstallationId ?? dep.DeploymentId, key.KeyId);

            using var mail = new MailMessage
            {
                From = EzofisMailAddress.System(settings.EmailId),
                Subject = paid == null
                    ? $"Your EZOFIS license key – {info.PlanName ?? KeyType(key.Type)} ({key.KeyId})"
                    : $"Payment received – your EZOFIS {info.PlanName ?? "Starter"} plan is active ({key.KeyId})",
            };
            SetHtmlBody(mail, paid == null
                ? BuildEmailHtml(info, $"{AppUrl()}/settings?page=license&apply=1")
                : BuildPaidEmailHtml(info, paid, AppUrl()));
            mail.To.Add(to);
            mail.Attachments.Add(new Attachment(new MemoryStream(pdf), $"EZOFIS_License_Certificate_{key.KeyId}.pdf", "application/pdf"));
            if (paid?.ReceiptPdf is { Length: > 0 } receipt)
                mail.Attachments.Add(new Attachment(new MemoryStream(receipt),
                    $"EZOFIS_Receipt_{paid.InvoiceNumber ?? key.KeyId}.pdf", "application/pdf"));
            mail.Attachments.Add(new Attachment(new MemoryStream(lic), licName, "application/octet-stream"));

            using var smtp = new SmtpClient(settings.OutgoingServer, settings.OutgoingPort)
            {
                EnableSsl = true,
                Credentials = new NetworkCredential(settings.EmailId, settings.Password),
            };
            await smtp.SendMailAsync(mail, ct);

            await using (var w = await dbFactory.CreateDbContextAsync(ct))
            {
                w.LaAuditLog.Add(new LaAuditEntry
                {
                    At = clock.GetUtcNow().UtcDateTime, Actor = actor, Action = "KEY_EMAILED", KeyId = key.KeyId,
                    DeploymentId = key.DeploymentId, DetailJson = JsonSerializer.Serialize(new { to }, LicenseFormat.Json),
                });
                await w.SaveChangesAsync(ct);
            }
            logger.LogInformation("License key {KeyId} emailed to {To}.", key.KeyId, to);
            return new(to, null);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "License key {KeyId} could not be emailed.", keyId);
            return new(null, "The email could not be sent. Copy the code and send it yourself.");
        }
    }

    /// <summary>
    /// A customer sent an upgrade request: tells the customer's admin it was received, and tells EZOFIS sales and staff
    /// (config <c>Licensing:Sales:Emails</c> plus <c>Licensing:Notify:Emails</c>, else <c>PlatformStaff:Emails</c>) that
    /// it waits in Approvals, with the contact details the admin gave.
    /// Never throws: the request is saved whatever happens to the emails.
    /// </summary>
    public async Task SendRequestEmailsAsync(string keyId, string requestedBy, CancellationToken ct)
    {
        try
        {
            await using var db = await dbFactory.CreateDbContextAsync(ct);
            var key = await db.LaLicenseKeys.AsNoTracking().FirstAsync(k => k.KeyId == keyId, ct);
            var dep = await db.LaDeployments.AsNoTracking().FirstAsync(d => d.DeploymentId == key.DeploymentId, ct);
            var entity = await db.LaEntities.AsNoTracking().FirstAsync(e => e.EntityId == dep.EntityId, ct);
            var customer = await db.LaCustomers.AsNoTracking().FirstAsync(c => c.CustomerId == entity.CustomerId, ct);
            var tenant = dep.TenantId is { } tid ? await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tid, ct) : null;
            var settings = await MailSettingsAsync(db, ct);
            if (settings == null)
            {
                logger.LogWarning("Upgrade request {KeyId}: emails not sent, mail settings missing.", keyId);
                return;
            }

            var payload = JsonSerializer.Deserialize<LicensePayload>(key.PayloadJson, LicenseFormat.Json)!;
            var planNames = await db.LaPlans.AsNoTracking().ToDictionaryAsync(p => p.PlanCode, p => p.Name, ct);
            var plan = payload.Plan is { } pc && planNames.TryGetValue(pc, out var pn) ? pn : payload.Plan ?? "–";
            var users = payload.Users?.ToString(CultureInfo.InvariantCulture) ?? "–";
            var workspace = tenant?.Name ?? customer.Name;
            var reasons = await db.LaApprovals.AsNoTracking().Where(a => a.KeyId == keyId)
                .OrderByDescending(a => a.RequestedAt).Select(a => a.Reasons).FirstOrDefaultAsync(ct) ?? [];
            var appUrl = AppUrl();
            var contact = UpgradeContact.FromJson(key.RequestContactJson);

            // 1. Customer: "we received your request"
            var customerTo = FirstEmail(requestedBy, tenant?.Email, customer.ContactEmail);
            if (customerTo != null)
            {
                await SendHtmlAsync(settings, [customerTo], $"We received your upgrade request ({key.KeyId})", Card(
                    $"We received your upgrade request, <strong>{H(customer.Name)}</strong>",
                    "Thank you. Your request has reached the EZOFIS team.",
                    Rows(("Request", key.KeyId), ("Workspace", workspace), ("Plan", plan), ("Named users", users), ("Sent", Day(key.CreatedAt))),
                    """
                    <strong>What happens next</strong>
                    <ol style="margin:6px 0 0;padding-left:20px">
                      <li>EZOFIS reviews your request.</li>
                      <li>You receive an email with your activation code and License Certificate.</li>
                      <li>You apply the code in <strong>Settings → License &amp; Subscription</strong>.</li>
                    </ol>
                    <p style="margin:10px 0 0">Your trial keeps running until then. Your workspace, users and data stay as they are.</p>
                    """,
                    "You're receiving this email because an upgrade was requested for your EZOFIS workspace. You can see its status on the Upgrade page."), ct);
                await AuditAsync(key, requestedBy, "REQUEST_CONFIRMATION_EMAILED", new { to = customerTo }, ct);
            }

            // 2. EZOFIS staff: "new license request"
            var staff = StaffRecipients();
            if (staff.Count > 0)
            {
                var link = $"{appUrl}/staff?section=license";
                await SendHtmlAsync(settings, staff, $"New license request: {workspace} – {plan}, {users} users ({key.KeyId})", Card(
                    $"New license request from <strong>{H(workspace)}</strong>",
                    "A customer asked to upgrade from the app. It is waiting in License Center → Approvals.",
                    Rows(("Request", key.KeyId), ("Customer", $"{customer.Name} ({customer.CustomerId})"), ("Workspace", workspace),
                        ("Tenant ID", dep.TenantId?.ToString() ?? "–"), ("Requested by", requestedBy), ("Plan", plan), ("Named users", users),
                        ("Needs approval for", string.Join(", ", reasons.Select(ReasonLabel))),
                        ("Organisation", contact?.OrgName ?? "–"), ("Contact email", contact?.Email ?? "–"),
                        ("Phone", contact?.Phone ?? "–")),
                    Button(link, "Open Approvals") +
                    "<p style=\"margin:10px 0 0\">Approve and sign it to email the activation code and certificate to the customer, or reject it.</p>",
                    "You're receiving this email because you are on the EZOFIS sales or license staff list."), ct);
                await AuditAsync(key, requestedBy, "REQUEST_STAFF_NOTIFIED", new { to = staff }, ct);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "Upgrade request {KeyId}: notification emails failed.", keyId);
        }
    }

    private List<string> StaffRecipients()
    {
        static List<string> Read(IConfigurationSection s) =>
            s.GetChildren().Select(c => c.Value?.Trim()).Where(v => !string.IsNullOrEmpty(v) && v.Contains('@')).Select(v => v!).ToList();
        var list = Read(configuration.GetSection("Licensing:Notify:Emails"));
        if (list.Count == 0) list = Read(configuration.GetSection("PlatformStaff:Emails"));
        return Read(configuration.GetSection("Licensing:Sales:Emails")).Concat(list)
            .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    private static string ReasonLabel(string r) => r switch
    {
        "CUSTOMER_REQUEST" => "customer request",
        "ENTERPRISE" => "Enterprise plan",
        "FAIR_USAGE" => "Fair Usage",
        "USERS_OVER_LIMIT" => "users above the limit",
        "CREDITS_OVER_LIMIT" => "credits above the limit",
        "TERM_OVER_1Y" => "term over 1 year",
        _ => r,
    };

    private static async Task<MailSetting?> MailSettingsAsync(CatalogDbContext db, CancellationToken ct)
    {
        var s = await db.MailSettings.AsNoTracking()
            .Where(x => x.Preference == 1 && !x.Isdeleted)
            .OrderByDescending(x => x.SettingId)
            .FirstOrDefaultAsync(ct);
        return s == null || string.IsNullOrWhiteSpace(s.EmailId) || string.IsNullOrWhiteSpace(s.Password)
            || string.IsNullOrWhiteSpace(s.OutgoingServer) || s.OutgoingPort <= 0 ? null : s;
    }

    private static async Task SendHtmlAsync(MailSetting settings, IReadOnlyList<string> to, string subject, string html, CancellationToken ct)
    {
        using var mail = new MailMessage { From = EzofisMailAddress.System(settings.EmailId), Subject = subject };
        SetHtmlBody(mail, html);
        foreach (var t in to) mail.To.Add(t);
        using var smtp = new SmtpClient(settings.OutgoingServer, settings.OutgoingPort)
        {
            EnableSsl = true,
            Credentials = new NetworkCredential(settings.EmailId, settings.Password),
        };
        await smtp.SendMailAsync(mail, ct);
    }

    private async Task AuditAsync(LaLicenseKey key, string actor, string action, object detail, CancellationToken ct)
    {
        await using var w = await dbFactory.CreateDbContextAsync(ct);
        w.LaAuditLog.Add(new LaAuditEntry
        {
            At = clock.GetUtcNow().UtcDateTime, Actor = actor, Action = action, KeyId = key.KeyId,
            DeploymentId = key.DeploymentId, DetailJson = JsonSerializer.Serialize(detail, LicenseFormat.Json),
        });
        await w.SaveChangesAsync(ct);
    }

    private static string Rows(params (string Label, string Value)[] rows) =>
        "<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2328\">" +
        string.Concat(rows.Select(r =>
            $"<tr><td style=\"padding:4px 16px 4px 0;color:#656d76;white-space:nowrap;vertical-align:top\">{H(r.Label)}</td><td style=\"padding:4px 0;color:#1f2328\">{H(r.Value)}</td></tr>")) +
        "</table>";

    /// <summary>A black button, as in the login emails' black-and-white style.</summary>
    private static string Button(string url, string label) =>
        $"<a href=\"{H(url)}\" style=\"display:inline-block;background:#1f2328;color:#ffffff;text-decoration:none;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:bold;padding:10px 20px;border-radius:6px\">{H(label)}</a>";

    /// <summary>
    /// Every license email uses the login-verification layout (EzofisOtpMail): white page, the black EZOFIS logo,
    /// a centred heading, one bordered box with the content and "Thanks, The EZOFIS Team", and a grey note under it.
    /// </summary>
    private static string Card(string headingHtml, string leadHtml, string rowsHtml, string blockHtml, string footer) => $"""
        <!DOCTYPE html>
        <html>
        <body style="margin:0;padding:0;background:#ffffff;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
            <tr>
              <td align="center" style="padding:48px 16px 32px;">
                {LogoImg}
                <p style="margin:0 0 28px;font-family:Arial,Helvetica,sans-serif;font-size:22px;line-height:1.35;font-weight:400;color:#1f2328;">{headingHtml}</p>
                <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;border:1px solid #d0d7de;border-radius:6px;">
                  <tr><td style="padding:22px 24px 8px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#1f2328;text-align:left;">{leadHtml}</td></tr>
                  <tr><td style="padding:8px 24px;text-align:left;">{rowsHtml}</td></tr>
                  <tr><td style="padding:12px 24px 4px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2328;text-align:left;">{blockHtml}</td></tr>
                  <tr><td style="padding:16px 24px 22px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2328;text-align:left;">Thanks,<br/>The EZOFIS Team</td></tr>
                </table>
                <p style="margin:28px 0 0;max-width:520px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#656d76;">{H(footer)}</p>
              </td>
            </tr>
          </table>
        </body>
        </html>
        """;

    private static string? FirstEmail(params string?[] candidates) =>
        candidates.Select(c => c?.Trim()).FirstOrDefault(c => !string.IsNullOrEmpty(c) && c.Contains('@'));

    private static string KeyType(string type) => KeyTypes.TryGetValue(type, out var n) ? n : type;

    private sealed record CertificateInfo(
        LaLicenseKey Key, LicensePayload Payload, LaCustomer Customer, LaEntity Entity, LaDeployment Deployment,
        string? WorkspaceName, string Code, string? PlanName, IReadOnlyList<string> Features, string? AdminEmail)
    {
        public string Credits => Payload.Credits switch
        {
            null => "–",
            { Mode: "FAIR_USAGE" } => "Unlimited (Fair Usage)",
            { Amount: { } a, Cycle: var c } => $"{a.ToString("N0", CultureInfo.InvariantCulture)} {(c == "MONTHLY" ? "per month" : c == "ONE_OFF" ? "one-off" : "per year")}",
            _ => "Metered",
        };

        public string Term => Payload.Term is { } t ? $"{Day(t.Start)} – {Day(t.End)}" : "–";

        public string Workspace => Deployment.TenantId is { } id
            ? $"{WorkspaceName ?? "Cloud workspace"} ({id})"
            : $"On-premise installation {Deployment.InstallationId}";

        /// <summary>First 16 bytes of SHA-256 over the signed token, in groups: lets anyone match the certificate to the key.</summary>
        public string Fingerprint
        {
            get
            {
                var h = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Key.SignedToken!)))[..32];
                return string.Join(" ", Enumerable.Range(0, 8).Select(i => h.Substring(i * 4, 4)));
            }
        }
    }

    private static string Day(DateOnly d) => d.ToString("d MMM yyyy", CultureInfo.InvariantCulture);
    private static string Day(DateTime d) => d.ToString("d MMM yyyy", CultureInfo.InvariantCulture);
    private static string H(string? s) => WebUtility.HtmlEncode(s ?? "");

    // ───────── email ─────────
    private static string BuildEmailHtml(CertificateInfo c, string applyUrl)
    {
        var p = c.Payload;
        var rows = new List<(string, string)>
        {
            ("License key", $"{c.Key.KeyId} · {KeyType(c.Key.Type)}"),
            ("Workspace", c.Workspace),
        };
        if (c.PlanName != null) rows.Add(("Plan", c.PlanName));
        if (p.Users is { } u) rows.Add((c.Key.Type == "ADDON_USERS" ? "Users added" : "Named users", u.ToString(CultureInfo.InvariantCulture)));
        if (p.Credits != null) rows.Add(("AI credits", c.Credits));
        if (c.Features.Count > 0) rows.Add(("Features", string.Join(", ", c.Features)));
        if (p.Term != null) rows.Add(("Term", c.Term));
        if (p.ActivateBy is { } a) rows.Add(("Apply by", Day(a)));

        var lead = $"""
            Use this activation code to activate your EZOFIS license:
            <div style="margin:16px 0 4px;text-align:center;font-family:Arial,Helvetica,sans-serif;font-size:26px;line-height:1.2;letter-spacing:3px;color:#1f2328;">{H(c.Code)}</div>
            """;
        var block = Button(applyUrl, "Apply license key") + """
            <p style="margin:10px 0 0">The button opens <strong>Settings → License &amp; Subscription</strong> with the Apply license key box ready. Sign in first if asked, then paste the code and confirm.</p>
            <p style="margin:10px 0 0">Attached: your <strong>License Certificate</strong> (PDF) and the signed license file (.lic). On-premise installations upload the .lic file instead of the code.</p>
            <p style="margin:10px 0 0"><strong>Please don't share this code with anyone:</strong> it activates your license.</p>
            """;
        return Card($"Your license key is ready, <strong>{H(c.Customer.Name)}</strong>", lead, Rows(rows.ToArray()), block,
            "You're receiving this email because EZOFIS issued a license key for your workspace. If you did not expect it, please contact EZOFIS.");
    }

    /// <summary>Plan bought online: payment received, plan already active, certificate and receipt attached.</summary>
    private static string BuildPaidEmailHtml(CertificateInfo c, PaymentReceipt paid, string appUrl)
    {
        var p = c.Payload;
        var rows = new List<(string, string)> { ("Amount paid", paid.AmountPaid) };
        if (paid.InvoiceNumber != null) rows.Add(("Receipt", paid.InvoiceNumber));
        if (c.PlanName != null) rows.Add(("Plan", c.PlanName));
        rows.Add(("Workspace", c.Workspace));
        if (p.Users is { } u) rows.Add(("Named users", u.ToString(CultureInfo.InvariantCulture)));
        if (p.Credits != null) rows.Add(("AI credits", c.Credits));
        if (paid.NextPayment is { } next)
            rows.Add(("Next payment", paid.NextAmount is { } amt ? $"{amt} on {Day(next)}" : Day(next)));
        rows.Add(("License key", $"{c.Key.KeyId} · applied automatically"));

        const string lead = "Thank you for your payment. Your plan is <strong>already active</strong>: we applied the license key to your workspace for you, so there is nothing to copy or paste.";
        var receiptLink = paid.ReceiptUrl is { } url
            ? "<p style=\"margin:10px 0 0\">View or download your receipt online: <a href=\"" + H(url) + "\" style=\"color:#1f2328\">open receipt</a></p>"
            : "";
        var block = Button(appUrl, "Open EZOFIS")
            + "<p style=\"margin:10px 0 0\">Attached: your <strong>payment receipt</strong> and your <strong>License Certificate</strong> (PDF), plus the signed license file (.lic) for your records.</p>"
            + receiptLink
            + "<p style=\"margin:10px 0 0\">The plan renews every " + (paid.Yearly ? "year" : "month") + ". Manage your card, invoices or cancellation in <strong>Settings → License &amp; Subscription → Manage billing</strong>.</p>";
        return Card($"Payment received – your {H(c.PlanName ?? "plan")} plan is active, <strong>{H(c.Customer.Name)}</strong>", lead,
            Rows(rows.ToArray()), block,
            "You're receiving this email because you bought an EZOFIS plan for your workspace. Questions about your payment? Reply to this email.");
    }

    // ───────── certificate (PDF) ─────────
    private static byte[] BuildCertificate(CertificateInfo c)
    {
        var p = c.Payload;
        var term = p.Term is { } t ? $"{Day(t.Start)} – {Day(t.End)}" : "From activation";
        var edition = c.PlanName ?? "–";
        var product = c.Deployment.TenantId != null ? "EZOFIS V6 Cloud" : "EZOFIS V6 On-premise";
        var lines = new List<LicenseEntitlementLine>();
        if (p.Users is { } users)
            lines.Add(new(product, edition, c.Key.Type == "ADDON_USERS" ? "Additional named users" : "Named users",
                users.ToString("N0", CultureInfo.InvariantCulture), term));
        if (p.Credits is { } cr)
        {
            var metric = cr.Mode == "FAIR_USAGE" ? "Fair Usage"
                : cr.Cycle == "MONTHLY" ? "Credits per month" : cr.Cycle == "ONE_OFF" ? "Credits, one-off" : "Credits per year";
            var qty = cr.Mode == "FAIR_USAGE" ? "Unlimited" : cr.Amount?.ToString("N0", CultureInfo.InvariantCulture) ?? "–";
            var crTerm = p.Term != null ? term : cr.Expires is { } ex ? $"Until {Day(ex)}" : term;
            lines.Add(new("AI credits", edition, metric, qty, crTerm));
        }
        if (c.Key.Type == "FEATURE")
            lines.AddRange(c.Features.Select(f => new LicenseEntitlementLine(f, edition, "Add-on feature", "1", term)));
        if (lines.Count == 0) lines.Add(new(KeyType(c.Key.Type), edition, "Term", "–", term));

        var deployment = c.Deployment.TenantId is { } tid
            ? ($"EZOFIS Cloud · {c.WorkspaceName ?? c.Customer.Name}", $"{c.Deployment.DeploymentId} · tenant {tid}")
            : ("EZOFIS On-premise", $"{c.Deployment.DeploymentId} · installation {c.Deployment.InstallationId}");

        var model = new LicenseCertificateModel(
            CertificateNo: c.Key.KeyId,
            IssueDate: Day(p.IssuedAt),
            LicensedTo: c.Customer.Name,
            LegalEntity: c.Entity.LegalName + (string.IsNullOrWhiteSpace(c.Entity.Country) ? "" : $" ({c.Entity.Country})"),
            CustomerId: c.Customer.CustomerId,
            Deployment: deployment.Item1,
            DeploymentId: deployment.Item2,
            AdminContact: c.AdminEmail,
            Entitlements: lines,
            Features: c.Features.Count > 0 ? string.Join(", ", c.Features) : "Standard features of the plan",
            KeyType: KeyType(c.Key.Type),
            ActivationCode: c.Code,
            ApplyBy: p.ActivateBy is { } ab ? Day(ab) : null,
            OrderRef: p.OrderRef,
            IssuedBy: p.IssuedBy,
            ApprovedBy: p.ApprovedBy,
            SigningKey: c.Key.Kid ?? "–",
            Fingerprint: c.Fingerprint);
        return LicenseCertificate.Build(model, Logo.Value);
    }

    /// <summary>The EZOFIS logo (embedded resource), used in the emails (inline image) and on the certificate.</summary>
    private static readonly Lazy<byte[]?> Logo = new(() =>
    {
        using var s = typeof(LicenseKeyMailer).Assembly.GetManifestResourceStream("ezofis-logo.png");
        if (s == null) return null;
        using var ms = new MemoryStream();
        s.CopyTo(ms);
        return ms.ToArray();
    });

    /// <summary>
    /// Plain-text and HTML parts, as the login emails send them. The logo is the hosted black EZOFIS logo
    /// (EzofisOtpMail.LogoUrl), the same image the login-verification email shows.
    /// </summary>
    private static void SetHtmlBody(MailMessage mail, string html)
    {
        mail.Body = string.Empty;
        mail.IsBodyHtml = false;
        mail.AlternateViews.Add(AlternateView.CreateAlternateViewFromString(PlainText(html), Encoding.UTF8, "text/plain"));
        mail.AlternateViews.Add(AlternateView.CreateAlternateViewFromString(html, Encoding.UTF8, "text/html"));
    }

    private static string PlainText(string html)
    {
        var t = System.Text.RegularExpressions.Regex.Replace(html, "<(br|/p|/tr|/li|/div|/h1)[^>]*>", "\n", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        t = System.Text.RegularExpressions.Regex.Replace(t, "<a [^>]*href=\"([^\"]+)\"[^>]*>([^<]*)</a>", "$2: $1");
        t = System.Text.RegularExpressions.Regex.Replace(t, "<[^>]+>", " ");
        t = WebUtility.HtmlDecode(t);
        t = System.Text.RegularExpressions.Regex.Replace(t, "[ \t]+", " ");
        t = System.Text.RegularExpressions.Regex.Replace(t, @"\s*\n\s*", "\n");
        return t.Trim();
    }

    private static readonly string LogoImg =
        $"<img src=\"{EzofisOtpMail.LogoUrl}\" alt=\"Ezofis\" width=\"160\" style=\"display:block;border:0;outline:none;text-decoration:none;height:auto;margin:0 auto 28px;\" />";

    /// <summary>The web app's address for links in emails: Licensing:AppUrl, else RepositoryShare:FrontendBaseUrl.</summary>
    private string AppUrl()
    {
        var url = (configuration["Licensing:AppUrl"] ?? configuration["RepositoryShare:FrontendBaseUrl"] ?? "").Trim().TrimEnd('/');
        return url.Length == 0 ? "https://cloud.ezofis.com" : url;
    }

}
