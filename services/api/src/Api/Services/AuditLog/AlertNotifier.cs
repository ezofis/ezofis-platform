using System.Net;
using System.Net.Http.Json;
using System.Net.Mail;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>An alert to announce. <see cref="Test"/>: a test message from the rules dialog, not a real alert.</summary>
public sealed record AlertNotification(string CustomerName, AlertRule Rule, decimal Value, DateTimeOffset At, bool Test = false)
{
    public string Title => (Test ? "[Test] " : "") + (Rule.Severity == "critical" ? "Critical: " : "Warning: ") + Rule.Name;

    /// <summary>"Failed runs is 7 in the last hour (alert at 5). AP Agent, App."</summary>
    public string Text
    {
        get
        {
            var env = Rule.Environment == "sandbox" ? "Sandbox" : "App";
            var who = Rule.Agent is null ? env : $"{Rule.Agent}, {env}";
            return $"{AlertMetrics.Label(Rule.Metric)} is {AlertMetrics.Format(Rule.Metric, Value)} in the last " +
                   $"{AlertMetrics.WindowText(Rule.WindowMinutes)} (alert at {AlertMetrics.Format(Rule.Metric, Rule.Threshold)}). {who}.";
        }
    }
}

public interface IAlertNotifier
{
    /// <summary>Sends to the rule's emails and Teams channel. Never throws: each send's outcome is in the result.</summary>
    Task<IReadOnlyList<AlertNotice>> NotifyAsync(AlertNotification alert, string? teamsWebhook, CancellationToken ct);
}

/// <summary>Email through the platform's SMTP settings (catalog MailSettings), Teams through the channel's incoming webhook.</summary>
public sealed class AlertNotifier(
    IDbContextFactory<CatalogDbContext> catalog,
    IHttpClientFactory http,
    IConfiguration configuration,
    ILogger<AlertNotifier> logger) : IAlertNotifier
{
    public const string HttpClientName = "monitoring-alerts";

    public async Task<IReadOnlyList<AlertNotice>> NotifyAsync(AlertNotification alert, string? teamsWebhook, CancellationToken ct)
    {
        var notices = new List<AlertNotice>();
        var link = $"{AppUrl()}/monitoring";

        if (alert.Rule.NotifyEmails.Count > 0)
        {
            var ok = await SendEmailAsync(alert, link, ct);
            notices.AddRange(alert.Rule.NotifyEmails.Select(e => new AlertNotice("email", e, ok)));
        }
        if (!string.IsNullOrEmpty(teamsWebhook))
            notices.Add(new AlertNotice("teams", "Teams channel", await PostTeamsAsync(alert, teamsWebhook, link, ct)));
        return notices;
    }

    private async Task<bool> SendEmailAsync(AlertNotification alert, string link, CancellationToken ct)
    {
        try
        {
            await using var db = await catalog.CreateDbContextAsync(ct);
            var s = await db.MailSettings.AsNoTracking()
                .Where(x => x.Preference == 1 && !x.Isdeleted)
                .OrderByDescending(x => x.SettingId)
                .FirstOrDefaultAsync(ct);
            if (s == null || string.IsNullOrWhiteSpace(s.EmailId) || string.IsNullOrWhiteSpace(s.Password)
                || string.IsNullOrWhiteSpace(s.OutgoingServer) || s.OutgoingPort <= 0)
            {
                logger.LogWarning("Monitoring alert {Rule}: no mail settings (catalog MailSettings, Preference 1); email not sent.", alert.Rule.Name);
                return false;
            }

            using var mail = new MailMessage
            {
                From = EzofisMailAddress.System(s.EmailId),
                Subject = $"{alert.Title} – {alert.CustomerName}",
                IsBodyHtml = true,
                Body = EmailHtml(alert, link),
            };
            foreach (var to in alert.Rule.NotifyEmails)
                mail.To.Add(to);
            using var smtp = new SmtpClient(s.OutgoingServer, s.OutgoingPort)
            {
                EnableSsl = true,
                Credentials = new NetworkCredential(s.EmailId, s.Password),
            };
            await smtp.SendMailAsync(mail, ct);
            return true;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "Monitoring alert {Rule}: email failed.", alert.Rule.Name);
            return false;
        }
    }

    private async Task<bool> PostTeamsAsync(AlertNotification alert, string webhook, string link, CancellationToken ct)
    {
        if (!AlertStore.IsTeamsWebhook(webhook))
            return false;
        try
        {
            using var response = await http.CreateClient(HttpClientName).PostAsJsonAsync(webhook, TeamsCard(alert, link), ct);
            if (response.IsSuccessStatusCode)
                return true;
            logger.LogWarning("Monitoring alert {Rule}: Teams answered {Status}.", alert.Rule.Name, (int)response.StatusCode);
            return false;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            logger.LogWarning("Monitoring alert {Rule}: Teams could not be reached ({Error}).", alert.Rule.Name, ex.Message);
            return false;
        }
    }

    /// <summary>An Adaptive Card message: accepted by Teams incoming webhooks and by Workflows "post to a channel" webhooks.</summary>
    internal static object TeamsCard(AlertNotification alert, string link) => new
    {
        type = "message",
        attachments = new[]
        {
            new
            {
                contentType = "application/vnd.microsoft.card.adaptive",
                content = new Dictionary<string, object>
                {
                    ["$schema"] = "http://adaptivecards.io/schemas/adaptive-card.json",
                    ["type"] = "AdaptiveCard",
                    ["version"] = "1.4",
                    ["body"] = new object[]
                    {
                        new { type = "TextBlock", text = alert.Title, weight = "Bolder", size = "Medium", wrap = true,
                              color = alert.Rule.Severity == "critical" ? "Attention" : "Warning" },
                        new { type = "TextBlock", text = alert.Text, wrap = true },
                        new { type = "TextBlock", text = $"{alert.CustomerName} · {alert.At:yyyy-MM-dd HH:mm} UTC", isSubtle = true, size = "Small", wrap = true },
                    },
                    ["actions"] = new object[] { new { type = "Action.OpenUrl", title = "Open Live Monitoring", url = link } },
                },
            },
        },
    };

    internal static string EmailHtml(AlertNotification alert, string link)
    {
        static string E(string s) => WebUtility.HtmlEncode(s);
        var color = alert.Rule.Severity == "critical" ? "#c92a2a" : "#e67700";
        return $"""
            <div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1f2937;max-width:560px">
              <p style="margin:0 0 4px;color:{color};font-weight:600">{E(alert.Title)}</p>
              <p style="margin:0 0 12px">{E(alert.Text)}</p>
              <p style="margin:0 0 16px;color:#6b7280;font-size:12px">{E(alert.CustomerName)} · {alert.At:yyyy-MM-dd HH:mm} UTC</p>
              <a href="{E(link)}" style="background:#4f46e5;color:#fff;padding:8px 14px;border-radius:6px;text-decoration:none">Open Live Monitoring</a>
              <p style="margin:20px 0 0;color:#9ca3af;font-size:12px">You get this because you are on the alert rule "{E(alert.Rule.Name)}" in EZOFIS Live Monitoring.
              An admin can change or turn off the rule there.</p>
            </div>
            """;
    }

    private string AppUrl() =>
        (configuration["Licensing:AppUrl"] ?? configuration["RepositoryShare:FrontendBaseUrl"] ?? "https://cloud.ezofis.com").Trim().TrimEnd('/');
}
