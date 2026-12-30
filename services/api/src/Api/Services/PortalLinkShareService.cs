using System.Net;
using System.Net.Mail;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using SaaSApp.Catalog;
using SaaSApp.Catalog.Persistence;

using SaaSApp.Api.Services.Portals;

namespace SaaSApp.Api.Services;

/// <summary>
/// Emails a portal's link to people the signed-in user names. The portal must be one of the caller's own, and the link is
/// built here from the server's web address, never taken from the request, so this cannot be used to mail other links.
/// </summary>
public interface IPortalLinkShareService
{
    Task<PortalLinkShareResult> ShareAsync(PortalLinkShareRequest request, CancellationToken cancellationToken = default);
}

public sealed record PortalLinkShareRequest(
    Guid TenantId,
    Guid UserId,
    long PortalId,
    IReadOnlyList<string> Recipients,
    string? Message,
    string? SenderName,
    string? SenderEmail);

public sealed record PortalLinkShareResult(IReadOnlyList<string> Sent, IReadOnlyList<string> Failed);

public sealed record PortalLinkMail(string To, string Subject, string HtmlBody, string? SenderName, string? ReplyTo);

public interface IPortalLinkMailer
{
    Task SendAsync(PortalLinkMail mail, CancellationToken cancellationToken = default);
}

/// <summary>The caller has emailed as many people as allowed for now.</summary>
public sealed class PortalLinkShareLimitException : Exception
{
    public PortalLinkShareLimitException() : base("You have shared with too many people. Try again in an hour.") { }
}

/// <summary>The server has no usable outgoing mail account.</summary>
public sealed class PortalLinkMailNotConfiguredException : Exception
{
    public PortalLinkMailNotConfiguredException() : base("Email is not set up on this server.") { }
}

public sealed class PortalLinkShareService : IPortalLinkShareService
{
    public const int MaxRecipients = 10;
    public const int MaxRecipientsPerHour = 50;
    public const int MaxMessageLength = 1000;

    private static readonly Regex EmailPattern = new(@"^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$", RegexOptions.Compiled);

    private readonly IPortalRecords _portalJson;
    private readonly IPortalLinkMailer _mailer;
    private readonly IConfiguration _configuration;
    private readonly IMemoryCache _cache;
    private readonly ILogger<PortalLinkShareService> _logger;

    public PortalLinkShareService(
        IPortalRecords portalJson,
        IPortalLinkMailer mailer,
        IConfiguration configuration,
        IMemoryCache cache,
        ILogger<PortalLinkShareService> logger)
    {
        _portalJson = portalJson;
        _mailer = mailer;
        _configuration = configuration;
        _cache = cache;
        _logger = logger;
    }

    public async Task<PortalLinkShareResult> ShareAsync(
        PortalLinkShareRequest request,
        CancellationToken cancellationToken = default)
    {
        var recipients = (request.Recipients ?? [])
            .Select(r => (r ?? "").Trim())
            .Where(r => r.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (recipients.Count == 0)
            throw new ArgumentException("Add at least one email address.");
        if (recipients.Count > MaxRecipients)
            throw new ArgumentException($"Share with up to {MaxRecipients} people at a time.");
        if (!recipients.All(IsEmail))
            throw new ArgumentException("One of the email addresses is not valid.");

        var message = request.Message?.Trim() ?? "";
        if (message.Length > MaxMessageLength)
            throw new ArgumentException($"The message can be up to {MaxMessageLength} characters.");

        var portalJson = await _portalJson.GetOwnerJsonAsync(request.TenantId, request.UserId, cancellationToken);
        var portalName = FindPortalName(portalJson, request.PortalId)
            ?? throw new KeyNotFoundException("Portal not found.");

        Reserve(request.TenantId, request.UserId, recipients.Count);

        // The owner is only named in the link when the number alone does not find this portal.
        var findable = await _portalJson.FindOwnerAsync(request.TenantId, request.PortalId, cancellationToken) == request.UserId;
        var key = await _portalJson.RequiredKeyAsync(request.TenantId, request.UserId, request.PortalId, cancellationToken);
        var link = BuildLink(request.PortalId, request.TenantId, findable ? null : request.UserId, key);
        var subject = $"Submit your request on {SingleLine(portalName)}";
        var body = BuildBody(portalName, link, message, request.SenderName);

        // One mail per person, so recipients do not see each other.
        var sent = new List<string>();
        var failed = new List<string>();
        foreach (var to in recipients)
        {
            try
            {
                await _mailer.SendAsync(
                    new PortalLinkMail(to, subject, body, request.SenderName, request.SenderEmail),
                    cancellationToken);
                sent.Add(to);
            }
            catch (Exception ex) when (ex is not PortalLinkMailNotConfiguredException and not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Portal link mail failed for portal {PortalId}.", request.PortalId);
                failed.Add(to);
            }
        }

        return new PortalLinkShareResult(sent, failed);
    }

    internal string BuildLink(long portalId, Guid tenantId, Guid? userId, Guid? key = null)
    {
        var baseUrl = _configuration["RepositoryShare:FrontendBaseUrl"]?.Trim().TrimEnd('/');
        if (string.IsNullOrEmpty(baseUrl))
            baseUrl = "https://cloud.ezofis.com";
        if (key is not null)
            return $"{baseUrl}/portals/{key}";
        var url = $"{baseUrl}/portals/{portalId}?tenantId={tenantId}";
        return userId is null ? url : $"{url}&userId={userId}";
    }

    /// <summary>The name of the saved portal with this id, or null. The web saves an array of portal records.</summary>
    internal static string? FindPortalName(string? portalJson, long portalId)
    {
        if (string.IsNullOrWhiteSpace(portalJson))
            return null;

        try
        {
            using var doc = JsonDocument.Parse(portalJson);
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.Object)
            {
                if (root.TryGetProperty("portals", out var portals))
                    root = portals;
                else if (root.TryGetProperty("records", out var records))
                    root = records;
            }

            IEnumerable<JsonElement> items = root.ValueKind == JsonValueKind.Array ? root.EnumerateArray() : [root];
            foreach (var item in items)
            {
                if (item.ValueKind != JsonValueKind.Object
                    || !item.TryGetProperty("id", out var id)
                    || id.ToString() != portalId.ToString())
                    continue;
                if (item.TryGetProperty("isDeleted", out var deleted) && deleted.ValueKind == JsonValueKind.True)
                    continue;
                var name = item.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String ? n.GetString() : null;
                return string.IsNullOrWhiteSpace(name) ? "our portal" : name.Trim();
            }
        }
        catch (JsonException)
        {
            return null;
        }

        return null;
    }

    private static bool IsEmail(string value) =>
        EmailPattern.IsMatch(value) && MailAddress.TryCreate(value, out var parsed) && parsed.Address == value;

    private static string SingleLine(string value) => value.Replace('\r', ' ').Replace('\n', ' ').Trim();

    private void Reserve(Guid tenantId, Guid userId, int count)
    {
        var counter = _cache.GetOrCreate($"portal-link-share:{tenantId}:{userId}", entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromHours(1);
            return new Counter();
        })!;

        lock (counter)
        {
            if (counter.Count + count > MaxRecipientsPerHour)
                throw new PortalLinkShareLimitException();
            counter.Count += count;
        }
    }

    /// <summary>The same layout as the other EZOFIS emails: centred logo and heading, one bordered box, grey note.</summary>
    private static string BuildBody(string portalName, string link, string message, string? senderName)
    {
        var sender = WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(senderName) ? "Someone" : senderName.Trim());
        var portal = WebUtility.HtmlEncode(portalName);
        var url = WebUtility.HtmlEncode(link);
        const string text = "font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2328;text-align:left;";
        var note = message.Length == 0
            ? ""
            : $"""
                <tr><td style="padding:8px 24px;{text}">
                  <p style="margin:0;padding:2px 0 2px 12px;border-left:3px solid #d0d7de;white-space:pre-wrap;word-break:break-word;">{WebUtility.HtmlEncode(message)}</p>
                </td></tr>
                """;

        return $"""
            <!DOCTYPE html>
            <html>
            <body style="margin:0;padding:0;background:#ffffff;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
                <tr>
                  <td align="center" style="padding:48px 16px 32px;">
                    <img src="{EzofisOtpMail.LogoUrl}" alt="EZOFIS" width="160" style="display:block;border:0;height:auto;margin:0 auto 28px;" />
                    <p style="margin:0 0 28px;font-family:Arial,Helvetica,sans-serif;font-size:22px;line-height:1.35;color:#1f2328;">You're invited to submit a request</p>
                    <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;border:1px solid #d0d7de;border-radius:6px;">
                      <tr><td style="padding:22px 24px 8px;{text}">
                        <p style="margin:0 0 12px;">Hello,</p>
                        <p style="margin:0;">{sender} has invited you to submit a request through the <strong>{portal}</strong> portal.</p>
                      </td></tr>
                      {note}
                      <tr><td align="left" style="padding:16px 24px 8px;text-align:left;">
                        <a href="{url}" style="display:inline-block;padding:10px 20px;background:#1f2328;color:#ffffff;text-decoration:none;border-radius:6px;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:bold;">Open portal</a>
                      </td></tr>
                      <tr><td style="padding:16px 24px 22px;{text}">Thanks,<br/>The EZOFIS Team</td></tr>
                    </table>
                    <p style="margin:28px 0 0;max-width:520px;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;color:#656d76;">You're receiving this email because {sender} shared this portal with you through EZOFIS. If you weren't expecting it, you can ignore this email.</p>
                  </td>
                </tr>
              </table>
            </body>
            </html>
            """;
    }

    private sealed class Counter
    {
        public int Count;
    }
}

/// <summary>Sends through the platform's outgoing mail account (catalog MailSettings).</summary>
public sealed class PortalLinkSmtpMailer : IPortalLinkMailer
{
    private readonly IDbContextFactory<CatalogDbContext> _catalogFactory;

    public PortalLinkSmtpMailer(IDbContextFactory<CatalogDbContext> catalogFactory) => _catalogFactory = catalogFactory;

    public async Task SendAsync(PortalLinkMail message, CancellationToken cancellationToken = default)
    {
        await using var catalog = await _catalogFactory.CreateDbContextAsync(cancellationToken);
        var settings = await catalog.MailSettings
            .AsNoTracking()
            .Where(x => x.Preference == 1 && !x.Isdeleted)
            .OrderByDescending(x => x.SettingId)
            .FirstOrDefaultAsync(cancellationToken);
        if (settings == null
            || string.IsNullOrWhiteSpace(settings.EmailId)
            || string.IsNullOrWhiteSpace(settings.Password)
            || string.IsNullOrWhiteSpace(settings.OutgoingServer)
            || settings.OutgoingPort <= 0)
            throw new PortalLinkMailNotConfiguredException();

        using var mail = new MailMessage
        {
            From = EzofisMailAddress.From(settings.EmailId, message.SenderName),
            Subject = message.Subject,
            Body = message.HtmlBody,
            IsBodyHtml = true
        };
        mail.To.Add(new MailAddress(message.To));
        if (MailAddress.TryCreate(message.ReplyTo, out var replyTo))
            mail.ReplyToList.Add(replyTo);

        using var smtp = new SmtpClient(settings.OutgoingServer, settings.OutgoingPort)
        {
            EnableSsl = true,
            Credentials = new NetworkCredential(settings.EmailId, settings.Password)
        };
        await smtp.SendMailAsync(mail, cancellationToken);
    }
}
