using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Outlook new-mail alerts for Email Intake mailboxes: one Microsoft Graph subscription per mailbox on its inbox
/// ("created" messages). Graph calls <c>/api/email-ingest/outlook/notify/{tenantId}/{mailboxId}</c>, so the
/// tenant and mailbox come from the URL. The subscription is found again through Graph (GET /subscriptions with
/// the mailbox's own sign-in), so nothing is stored in a table. It is renewed when a notification arrives and it
/// expires within a few days, and when Graph sends a lifecycle notification.
/// </summary>
public sealed class OutlookPushService : IOutlookPushService
{
    private const string GraphBase = "https://graph.microsoft.com/v1.0";

    /// <summary>Graph allows at most 10080 minutes for Outlook messages; stay a little under.</summary>
    private static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(10000);

    private static readonly TimeSpan RenewWhenLessThan = TimeSpan.FromDays(3);

    private readonly IOptions<OutlookPushOptions> _options;
    private readonly IOptions<EmailIngestOptions> _ingestOptions;
    private readonly IConfiguration _configuration;
    private readonly IConnectorOAuthService _oauth;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ITenantConnectionStringResolver _connectionStrings;
    private readonly IServiceScopeFactory _scopes;
    private readonly ILogger<OutlookPushService> _logger;

    public OutlookPushService(
        IOptions<OutlookPushOptions> options,
        IOptions<EmailIngestOptions> ingestOptions,
        IConfiguration configuration,
        IConnectorOAuthService oauth,
        IHttpClientFactory httpClientFactory,
        ITenantConnectionStringResolver connectionStrings,
        IServiceScopeFactory scopes,
        ILogger<OutlookPushService> logger)
    {
        _options = options;
        _ingestOptions = ingestOptions;
        _configuration = configuration;
        _oauth = oauth;
        _httpClientFactory = httpClientFactory;
        _connectionStrings = connectionStrings;
        _scopes = scopes;
        _logger = logger;
    }

    public Task<OutlookPushEnableResult> EnsureAsync(
        Guid tenantId, Guid mailboxId, Guid connectorId, CancellationToken cancellationToken = default) =>
        EnsureCoreAsync(_oauth, tenantId, mailboxId, connectorId, cancellationToken);

    public async Task DeleteAsync(Guid tenantId, Guid mailboxId, Guid connectorId, CancellationToken cancellationToken = default)
    {
        try
        {
            var accessToken = await _oauth.GetValidAccessTokenAsync(connectorId, cancellationToken);
            using var client = CreateClient(accessToken);
            foreach (var sub in await FindAsync(client, mailboxId, cancellationToken))
            {
                using var res = await client.DeleteAsync($"{GraphBase}/subscriptions/{sub.Id}", cancellationToken);
                _logger.LogInformation(
                    "Outlook subscription {SubscriptionId} for mailbox {MailboxId} removed ({Status}).",
                    sub.Id, mailboxId, (int)res.StatusCode);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Disconnect still goes ahead; an orphaned subscription expires on its own within a week, and its
            // notifications are ignored because the mailbox is gone.
            _logger.LogWarning(ex, "Could not remove the Outlook subscription for mailbox {MailboxId}.", mailboxId);
        }
    }

    public async Task HandleNotificationAsync(
        Guid tenantId,
        Guid mailboxId,
        string body,
        string? token,
        bool lifecycle,
        CancellationToken cancellationToken = default)
    {
        var expected = VerificationToken();
        if (string.IsNullOrWhiteSpace(expected) || !string.Equals(expected, token?.Trim(), StringComparison.Ordinal))
            throw new UnauthorizedAccessException("Outlook notification token is invalid.");

        var (clientStates, events) = ParseNotifications(body);
        if (clientStates.Any(state => !string.Equals(state, expected, StringComparison.Ordinal)))
            throw new UnauthorizedAccessException("Outlook notification clientState is invalid.");

        var connectionString = await _connectionStrings.GetConnectionStringAsync(tenantId, cancellationToken);
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException("Tenant connection string not resolved for Outlook notification.");

        using var scope = _scopes.CreateScope();
        var services = scope.ServiceProvider;
        services.GetRequiredService<ITenantConnectionProvider>().SetConnectionString(connectionString);
        var jobContext = services.GetRequiredService<JobExecutionContext>();
        jobContext.Set(tenantId, EmailIngestActorResolver.SystemUserId);
        try
        {
            var ingest = services.GetRequiredService<IEmailIngestService>();
            var mailbox = await ingest.GetMailboxAsync(mailboxId, cancellationToken);
            if (mailbox == null || !mailbox.IsEnabled)
            {
                _logger.LogInformation(
                    "Outlook notification ignored: mailbox {MailboxId} is removed or off.", mailboxId);
                return;
            }

            // Lifecycle "reauthorizationRequired" only asks for a renewal; everything else may mean new mail.
            var onlyReauthorize = lifecycle && events.Count > 0
                && events.All(e => string.Equals(e, "reauthorizationRequired", StringComparison.OrdinalIgnoreCase));
            if (!onlyReauthorize)
            {
                var result = await MailboxPollGate.PollOneAtATimeAsync(ingest, mailboxId, cancellationToken);
                if (result == null)
                    _logger.LogInformation(
                        "Outlook notification for mailbox {MailboxId} skipped: a check is already running and another is queued.",
                        mailboxId);
                else
                    _logger.LogInformation(
                        "Outlook notification polled mailbox {MailboxId}: scanned={Scanned} started={Started} skipped={Skipped}",
                        mailboxId, result.MessagesScanned, result.AttachmentsStarted, result.SkippedAlreadyProcessed);
            }

            try
            {
                var oauth = services.GetRequiredService<IConnectorOAuthService>();
                await EnsureCoreAsync(oauth, tenantId, mailboxId, mailbox.ConnectorId, cancellationToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // The emails above were already handled; renewal is tried again on the next notification.
                _logger.LogWarning(ex, "Outlook subscription renewal failed for mailbox {MailboxId}.", mailboxId);
            }
        }
        finally
        {
            jobContext.Clear();
        }
    }

    private async Task<OutlookPushEnableResult> EnsureCoreAsync(
        IConnectorOAuthService oauth,
        Guid tenantId,
        Guid mailboxId,
        Guid connectorId,
        CancellationToken cancellationToken)
    {
        var token = VerificationToken();
        if (string.IsNullOrWhiteSpace(token))
            throw new InvalidOperationException("OutlookPush:VerificationToken (or GmailPush:VerificationToken) is required.");

        var baseUrl = PublicBaseUrl()
            ?? throw new InvalidOperationException("OutlookPush:PublicBaseUrl is required for Outlook new-mail alerts.");
        var notificationUrl = $"{baseUrl}/api/email-ingest/outlook/notify/{tenantId:D}/{mailboxId:D}?token={Uri.EscapeDataString(token)}";
        var lifecycleUrl = $"{baseUrl}/api/email-ingest/outlook/lifecycle/{tenantId:D}/{mailboxId:D}?token={Uri.EscapeDataString(token)}";

        var accessToken = await oauth.GetValidAccessTokenAsync(connectorId, cancellationToken);
        using var client = CreateClient(accessToken);
        var expiration = DateTime.UtcNow.Add(Lifetime);

        foreach (var existing in await FindAsync(client, mailboxId, cancellationToken))
        {
            if (!string.Equals(existing.NotificationUrl, notificationUrl, StringComparison.OrdinalIgnoreCase))
            {
                // Old address (for example a tunnel that changed): replace it.
                using var _ = await client.DeleteAsync($"{GraphBase}/subscriptions/{existing.Id}", cancellationToken);
                continue;
            }

            if (existing.ExpirationUtc - DateTime.UtcNow > RenewWhenLessThan)
                return new OutlookPushEnableResult(existing.Id, existing.ExpirationUtc);

            using var patch = new HttpRequestMessage(HttpMethod.Patch, $"{GraphBase}/subscriptions/{existing.Id}")
            {
                Content = Json(new { expirationDateTime = expiration.ToString("o") }),
            };
            using var patchRes = await client.SendAsync(patch, cancellationToken);
            if (patchRes.IsSuccessStatusCode)
            {
                _logger.LogInformation(
                    "Outlook subscription {SubscriptionId} for mailbox {MailboxId} renewed until {ExpirationUtc}.",
                    existing.Id, mailboxId, expiration);
                return new OutlookPushEnableResult(existing.Id, expiration);
            }

            if (patchRes.StatusCode != HttpStatusCode.NotFound)
                throw new InvalidOperationException(
                    $"Outlook subscription renewal failed ({(int)patchRes.StatusCode}): {await patchRes.Content.ReadAsStringAsync(cancellationToken)}");
        }

        // Graph checks both URLs right now (it calls them with ?validationToken=), so the API must be reachable.
        using var create = await client.PostAsync(
            $"{GraphBase}/subscriptions",
            Json(new
            {
                changeType = "created",
                notificationUrl,
                lifecycleNotificationUrl = lifecycleUrl,
                resource = "me/mailFolders('Inbox')/messages",
                expirationDateTime = expiration.ToString("o"),
                clientState = token,
            }),
            cancellationToken);
        var createBody = await create.Content.ReadAsStringAsync(cancellationToken);
        if (!create.IsSuccessStatusCode)
            throw new InvalidOperationException($"Outlook new-mail alerts could not be turned on ({(int)create.StatusCode}): {GraphError(createBody)}");

        using var doc = JsonDocument.Parse(createBody);
        var id = doc.RootElement.GetProperty("id").GetString() ?? "";
        var expires = doc.RootElement.TryGetProperty("expirationDateTime", out var e)
            && DateTime.TryParse(e.GetString(), null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var parsed)
                ? parsed
                : expiration;
        _logger.LogInformation(
            "Outlook subscription {SubscriptionId} created for mailbox {MailboxId} until {ExpirationUtc}.",
            id, mailboxId, expires);
        return new OutlookPushEnableResult(id, expires);
    }

    /// <summary>This app's subscriptions for the signed-in mailbox that point at this mailbox's notify URL.</summary>
    private static async Task<List<(string Id, string NotificationUrl, DateTime ExpirationUtc)>> FindAsync(
        HttpClient client, Guid mailboxId, CancellationToken cancellationToken)
    {
        var marker = $"/outlook/notify/";
        var mailboxPart = $"/{mailboxId:D}?";
        var found = new List<(string, string, DateTime)>();
        string? url = $"{GraphBase}/subscriptions";
        while (!string.IsNullOrWhiteSpace(url))
        {
            using var res = await client.GetAsync(url, cancellationToken);
            var body = await res.Content.ReadAsStringAsync(cancellationToken);
            if (!res.IsSuccessStatusCode)
                throw new InvalidOperationException($"Outlook subscriptions could not be listed ({(int)res.StatusCode}): {GraphError(body)}");

            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("value", out var items))
            {
                foreach (var item in items.EnumerateArray())
                {
                    var notify = item.TryGetProperty("notificationUrl", out var n) ? n.GetString() ?? "" : "";
                    if (!notify.Contains(marker, StringComparison.OrdinalIgnoreCase)
                        || !notify.Contains(mailboxPart, StringComparison.OrdinalIgnoreCase))
                        continue;
                    var id = item.TryGetProperty("id", out var i) ? i.GetString() : null;
                    if (string.IsNullOrWhiteSpace(id))
                        continue;
                    var expires = item.TryGetProperty("expirationDateTime", out var e)
                        && DateTime.TryParse(e.GetString(), null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var parsed)
                            ? parsed
                            : DateTime.MinValue;
                    found.Add((id, notify, expires));
                }
            }

            url = doc.RootElement.TryGetProperty("@odata.nextLink", out var next) ? next.GetString() : null;
        }

        return found;
    }

    private static (List<string> ClientStates, List<string> Events) ParseNotifications(string body)
    {
        var states = new List<string>();
        var events = new List<string>();
        if (string.IsNullOrWhiteSpace(body))
            return (states, events);

        using var doc = JsonDocument.Parse(body);
        if (!doc.RootElement.TryGetProperty("value", out var items) || items.ValueKind != JsonValueKind.Array)
            return (states, events);

        foreach (var item in items.EnumerateArray())
        {
            if (item.TryGetProperty("clientState", out var cs) && cs.ValueKind == JsonValueKind.String)
                states.Add(cs.GetString() ?? "");
            if (item.TryGetProperty("lifecycleEvent", out var le) && le.ValueKind == JsonValueKind.String)
                events.Add(le.GetString() ?? "");
        }

        return (states, events);
    }

    private HttpClient CreateClient(string accessToken)
    {
        var client = _httpClientFactory.CreateClient(nameof(OutlookPushService));
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        return client;
    }

    private static StringContent Json(object value) =>
        new(JsonSerializer.Serialize(value), Encoding.UTF8, "application/json");

    private static string GraphError(string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("error", out var err) && err.TryGetProperty("message", out var msg))
                return msg.GetString() ?? body;
        }
        catch (JsonException)
        {
            // not JSON: use the raw text
        }

        return body.Length > 300 ? body[..300] : body;
    }

    private string? VerificationToken()
    {
        var token = _options.Value.VerificationToken?.Trim();
        return string.IsNullOrWhiteSpace(token) ? _configuration["GmailPush:VerificationToken"]?.Trim() : token;
    }

    private string? PublicBaseUrl()
    {
        var configured = _options.Value.PublicBaseUrl?.Trim().TrimEnd('/');
        if (!string.IsNullOrWhiteSpace(configured))
            return configured;
        return Uri.TryCreate(_ingestOptions.Value.WorkflowWebhookUrl, UriKind.Absolute, out var webhook)
            ? webhook.GetLeftPart(UriPartial.Authority)
            : null;
    }
}
