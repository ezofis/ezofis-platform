using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using MimeKit;
using MimeKit.Utils;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Email Intake for a signed-in mailbox (Mail Connect page): each new email is downloaded as the
/// full original .eml, kept in the tenant's blob container under <c>email-intake/</c> with its real
/// attachments (inline logo/signature images are left out), then handed to
/// <see cref="WorkflowEmailDispatcher"/>, which starts tickets by the workflow's email settings
/// (each email or each attachment) and never starts the same email twice.
/// </summary>
public sealed class EmailIntakeEmlService
{
    /// <summary>Same limit as the per-workflow webhook.</summary>
    public const int MaxEmlBytes = WorkflowEmailWebhookRules.MaxEmlBytes;

    private readonly IConnectorOAuthService _oauth;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IConfiguration _configuration;
    private readonly WorkflowEmailDispatcher _dispatcher;
    private readonly IOptions<EmailIngestOptions> _options;
    private readonly EmailIntakeStatusStore _status;
    private readonly IEmailIntakeActivityService _activity;
    private readonly ILogger<EmailIntakeEmlService> _logger;

    public EmailIntakeEmlService(
        IConnectorOAuthService oauth,
        IHttpClientFactory httpClientFactory,
        IConfiguration configuration,
        WorkflowEmailDispatcher dispatcher,
        IOptions<EmailIngestOptions> options,
        EmailIntakeStatusStore status,
        IEmailIntakeActivityService activity,
        ILogger<EmailIntakeEmlService> logger)
    {
        _status = status;
        _activity = activity;
        _options = options;
        _oauth = oauth;
        _httpClientFactory = httpClientFactory;
        _configuration = configuration;
        _dispatcher = dispatcher;
        _logger = logger;
    }

    /// <summary>Downloads the email, archives it and queues its tickets. Returns how many ticket starts were queued.</summary>
    public async Task<int> IngestAsync(
        Guid tenantId,
        EmailIngestMailboxDto mailbox,
        string providerMessageId,
        Guid? actorUserId,
        CancellationToken cancellationToken = default)
    {
        var provider = (mailbox.ConnectorProviderCode ?? string.Empty).Trim().ToUpperInvariant();
        var eml = await DownloadEmlAsync(provider, mailbox.ConnectorId, providerMessageId, cancellationToken);
        if (eml.Length > MaxEmlBytes)
            throw new InvalidOperationException("The email is larger than 25 MB.");

        var headers = WorkflowEmailDispatcher.ReadHeaders(eml);
        var attachments = WorkflowEmailDispatcher.ReadAttachments(eml);
        var receivedUtc = ReadDateUtc(eml) ?? DateTime.UtcNow;
        var messageId = headers.MessageId ?? WorkflowEmailWebhookRules.ReadHeader(eml, "Message-ID");

        var folder = ArchiveFolder(mailbox.WorkflowId, receivedUtc, providerMessageId);
        var statusPath = EmailIntakeStatusStore.PathFor(folder);
        var saved = await ArchiveAsync(tenantId, folder, eml, attachments, cancellationToken);
        if (saved.Saved)
            attachments = WithBlobPaths(attachments, saved.Attachments);

        // status.json next to email.eml: what came in and, as it happens, what became of it.
        var status = new EmailIntakeStatus
        {
            ReceivedAtUtc = receivedUtc,
            Source = provider == "OUTLOOK" ? "outlook" : provider == "IMAP" ? "imap" : "gmail",
            Mailbox = mailbox.ExternalAccountEmail,
            MailboxId = mailbox.Id,
            WorkflowId = mailbox.WorkflowId,
            Email = new EmailIntakeStatusEmail
            {
                From = headers.From,
                Subject = headers.Subject,
                MessageId = messageId,
                ProviderMessageId = providerMessageId,
                Attachments = attachments.Select(a => new EmailIntakeStatusAttachment
                {
                    FileName = a.Info.FileName,
                    ContentType = a.Info.ContentType,
                    SizeBytes = a.Info.Size,
                    Inline = a.Info.Inline,
                }).ToList(),
            },
            Files = saved,
        };
        status.Log(saved.Saved
            ? $"Email received and saved with {saved.Attachments.Count} attachment(s)."
            : "Email received; saving the files failed (see the API log).");

        if (!_options.Value.IntakeStartTickets)
        {
            status.Status = EmailIntakeStatus.SavedOnly;
            status.Summary = "Tickets are turned off (EmailIngest:IntakeStartTickets=false).";
            status.Log(status.Summary);
            await _status.SaveAsync(tenantId, statusPath, status, cancellationToken);
            _logger.LogInformation(
                "Email intake: saved message {MessageId}; tickets are off (EmailIngest:IntakeStartTickets=false).",
                providerMessageId);
            return 0;
        }

        // Sign-in and security notices from the mailbox's own provider (e.g. Google "Security alert" after
        // connecting) are never business emails: keep them in the archive, but start no ticket.
        if (IsAccountNotice(headers.From))
        {
            status.Status = EmailIntakeStatus.Skipped;
            status.Summary = "No ticket: account security notice from the mail provider.";
            status.Log(status.Summary);
            await _status.SaveAsync(tenantId, statusPath, status, cancellationToken);
            _logger.LogInformation(
                "Email intake: message {MessageId} from {From} is an account notice; no ticket.",
                providerMessageId,
                headers.From);
            return 0;
        }

        // Same event key as the webhook path, so one email reaching the workflow both ways starts once.
        var email = new IncomingEmail(
            TenantId: tenantId,
            WorkflowId: mailbox.WorkflowId,
            Source: status.Source,
            EventKey: WorkflowEmailWebhookRules.EventKey(mailbox.WorkflowId, messageId, eml),
            Eml: eml,
            EmlUrl: null,
            EmlFileName: EmlFileName(headers.Subject),
            From: headers.From,
            Subject: headers.Subject,
            MessageId: messageId,
            ReceivedUnix: new DateTimeOffset(receivedUtc).ToUnixTimeSeconds(),
            ActorUserId: actorUserId,
            Attachments: attachments,
            StatusPath: statusPath,
            EmlBlobPath: saved.Saved ? saved.Eml : null);

        try
        {
            var (settings, plan) = await _dispatcher.PlanAsync(email, cancellationToken);
            var attachmentMode = string.Equals(settings.TicketMode, WorkflowEmailTicketRules.ModeAttachment, StringComparison.OrdinalIgnoreCase);
            status.Rule = new EmailIntakeStatusRule
            {
                TicketFor = attachmentMode ? "Each attachment" : "Each email",
                FileTypes = attachmentMode ? settings.AttachmentTypes.ToList() : [],
                NoMatchingFile = attachmentMode ? "Skip" : null,
                AttachEmail = attachmentMode && settings.AttachEmail,
            };
            status.Decision = plan.Reason;
            status.Tickets = WorkflowEmailDispatcher.PlannedTickets(email, plan)
                .Select(t => new EmailIntakeStatusTicket { Key = t.Key, File = t.File, UpdatedAtUtc = DateTime.UtcNow })
                .ToList();
            if (status.Tickets.Count == 0)
            {
                status.Status = EmailIntakeStatus.Skipped;
                status.Summary = $"No ticket: {plan.Reason}.";
            }
            else
            {
                status.Recompute();
            }
            status.Log(status.Tickets.Count == 0
                ? status.Summary!
                : $"{status.Tickets.Count} ticket(s) queued ({plan.Reason}).");

            // Written before the jobs are queued, so each job finds the file to record its outcome in.
            await _status.SaveAsync(tenantId, statusPath, status, cancellationToken);
            return _dispatcher.Queue(email, settings, plan);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            status.Status = EmailIntakeStatus.Failed;
            status.Error = ex.Message;
            status.Summary = "The email could not be turned into tickets.";
            status.Log($"Failed: {ex.Message}");
            await _status.SaveAsync(tenantId, statusPath, status, cancellationToken);
            throw;
        }
    }

    /// <summary>
    /// Reprocess button of the Email activity report: starts the tickets of a failed email again from its saved
    /// .eml. Tickets that were already created are kept (each ticket starts only once). Returns how many tickets
    /// were queued again.
    /// </summary>
    public async Task<int> ReprocessAsync(
        Guid tenantId,
        Guid workflowId,
        string folder,
        Guid? actorUserId,
        CancellationToken cancellationToken = default)
    {
        var detail = await _activity.GetDetailJsonAsync(tenantId, workflowId, folder, cancellationToken)
            ?? throw new KeyNotFoundException("This email's record was not found.");
        var status = JsonSerializer.Deserialize<EmailIntakeStatus>(detail, StatusJson)
            ?? throw new InvalidOperationException("This email's record could not be read.");
        if (status.Status is not (EmailIntakeStatus.Failed or EmailIntakeStatus.PartlyFailed))
            throw new InvalidOperationException("Only an email that failed can be reprocessed.");
        if (!_options.Value.IntakeStartTickets)
            throw new InvalidOperationException("Tickets are turned off (EmailIngest:IntakeStartTickets=false).");
        var eml = await _activity.GetEmlAsync(tenantId, workflowId, folder, cancellationToken)
            ?? throw new KeyNotFoundException("The email file was not found.");

        var headers = WorkflowEmailDispatcher.ReadHeaders(eml);
        var messageId = status.Email.MessageId
            ?? headers.MessageId
            ?? WorkflowEmailWebhookRules.ReadHeader(eml, "Message-ID");
        var statusPath = EmailIntakeStatusStore.PathFor(folder.Trim().TrimEnd('/'));
        var receivedUtc = status.ReceivedAtUtc == default
            ? DateTime.UtcNow
            : DateTime.SpecifyKind(status.ReceivedAtUtc, DateTimeKind.Utc);
        var email = new IncomingEmail(
            TenantId: tenantId,
            WorkflowId: workflowId,
            Source: string.IsNullOrWhiteSpace(status.Source) ? "gmail" : status.Source,
            EventKey: WorkflowEmailWebhookRules.EventKey(workflowId, messageId, eml),
            Eml: eml,
            EmlUrl: null,
            EmlFileName: EmlFileName(headers.Subject),
            From: headers.From,
            Subject: headers.Subject,
            MessageId: messageId,
            ReceivedUnix: new DateTimeOffset(receivedUtc).ToUnixTimeSeconds(),
            ActorUserId: actorUserId,
            Attachments: WorkflowEmailDispatcher.ReadAttachments(eml),
            StatusPath: statusPath);

        var (settings, plan) = await _dispatcher.PlanAsync(email, cancellationToken);
        var planned = WorkflowEmailDispatcher.PlannedTickets(email, plan);
        var created = status.Tickets
            .Where(t => t.Status == EmailIntakeStatusTicket.CreatedState)
            .Select(t => t.Key)
            .ToHashSet(StringComparer.Ordinal);
        var again = planned.Count(t => !created.Contains(t.Key));
        if (again == 0)
            throw new InvalidOperationException("Every ticket of this email was already created.");

        await _status.UpdateAsync(tenantId, statusPath, current =>
        {
            current.Error = null;
            current.Decision = plan.Reason;
            foreach (var (key, file) in planned)
            {
                var ticket = current.Tickets.FirstOrDefault(t => t.Key == key);
                if (ticket == null)
                {
                    current.Tickets.Add(new EmailIntakeStatusTicket { Key = key, File = file, UpdatedAtUtc = DateTime.UtcNow });
                }
                else if (ticket.Status != EmailIntakeStatusTicket.CreatedState)
                {
                    ticket.Status = EmailIntakeStatusTicket.QueuedState;
                    ticket.Error = null;
                    ticket.UpdatedAtUtc = DateTime.UtcNow;
                }
            }

            current.Recompute();
            current.Log($"Reprocess requested: {again} ticket(s) queued again.");
        }, cancellationToken);

        // Tickets that were already created keep their claim, so their jobs start nothing.
        _dispatcher.Queue(email, settings, plan);
        _logger.LogInformation(
            "Email intake: reprocess of {Folder} queued {Count} ticket(s) again.", folder, again);
        return again;
    }

    private static readonly JsonSerializerOptions StatusJson = new(JsonSerializerDefaults.Web);

    /// <summary>Senders of Google / Microsoft account sign-in and security notices.</summary>
    private static readonly HashSet<string> AccountNoticeSenders = new(StringComparer.OrdinalIgnoreCase)
    {
        "no-reply@accounts.google.com",
        "account-security-noreply@accountprotection.microsoft.com",
    };

    /// <summary>True when the email is a Google / Microsoft account notice (not a business email).</summary>
    public static bool IsAccountNotice(string? from) =>
        !string.IsNullOrWhiteSpace(from) && AccountNoticeSenders.Contains(from.Trim());

    /// <summary>The full original email (RFC 822) from Gmail or Outlook.</summary>
    private async Task<byte[]> DownloadEmlAsync(
        string provider,
        Guid connectorId,
        string providerMessageId,
        CancellationToken cancellationToken)
    {
        if (provider == "IMAP")
            return await _oauth.GetImapMessageRawAsync(connectorId, providerMessageId, cancellationToken);

        var token = await _oauth.GetValidAccessTokenAsync(connectorId, cancellationToken);
        var client = _httpClientFactory.CreateClient(nameof(EmailIntakeEmlService));
        var id = Uri.EscapeDataString(providerMessageId);

        if (provider == "GMAIL")
        {
            using var request = new HttpRequestMessage(
                HttpMethod.Get,
                $"https://gmail.googleapis.com/gmail/v1/users/me/messages/{id}?format=raw");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var response = await client.SendAsync(request, cancellationToken);
            var body = await response.Content.ReadAsStringAsync(cancellationToken);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException($"Gmail raw download failed ({(int)response.StatusCode}).");
            return DecodeGmailRaw(body);
        }

        if (provider == "OUTLOOK")
        {
            using var request = new HttpRequestMessage(
                HttpMethod.Get,
                $"https://graph.microsoft.com/v1.0/me/messages/{id}/$value");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var response = await client.SendAsync(request, cancellationToken);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException($"Outlook MIME download failed ({(int)response.StatusCode}).");
            return await response.Content.ReadAsByteArrayAsync(cancellationToken);
        }

        throw new InvalidOperationException("Mailbox connector must be GMAIL or OUTLOOK.");
    }

    /// <summary>Gmail <c>format=raw</c> answer: <c>{ "raw": "&lt;base64url .eml&gt;" }</c>.</summary>
    public static byte[] DecodeGmailRaw(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var raw = doc.RootElement.TryGetProperty("raw", out var element) ? element.GetString() : null;
        if (string.IsNullOrWhiteSpace(raw))
            throw new InvalidOperationException("Gmail returned no raw email.");

        var padded = raw.Replace('-', '+').Replace('_', '/');
        switch (padded.Length % 4)
        {
            case 2: padded += "=="; break;
            case 3: padded += "="; break;
        }
        return Convert.FromBase64String(padded);
    }

    /// <summary>
    /// Keeps the .eml and its real attachments in the tenant container. Storage is optional:
    /// when it is not set (a laptop without a test account), the tickets still start.
    /// </summary>
    private async Task<EmailIntakeStatusFiles> ArchiveAsync(
        Guid tenantId,
        string folder,
        byte[] eml,
        IReadOnlyList<IncomingEmailAttachment> attachments,
        CancellationToken cancellationToken)
    {
        var files = new List<(string Path, byte[] Content, string? ContentType)>
        {
            ($"{folder}/email.eml", eml, "message/rfc822"),
        };
        var index = 0;
        foreach (var attachment in attachments)
        {
            if (attachment.Info.Inline || attachment.Content is not { Length: > 0 } content)
                continue;
            index++;
            files.Add((
                $"{folder}/attachments/{index}-{SafeFileName(attachment.Info.FileName, index)}",
                content,
                attachment.Info.ContentType));
        }

        var result = new EmailIntakeStatusFiles
        {
            Eml = files[0].Path,
            Attachments = files.Skip(1).Select(f => f.Path).ToList(),
        };
        try
        {
            var container = _status.TenantContainer(tenantId);
            if (container != null)
            {
                await container.CreateIfNotExistsAsync(cancellationToken: cancellationToken);
                foreach (var file in files)
                    await UploadAsync(container, file.Path, file.Content, file.ContentType, cancellationToken);
                _logger.LogInformation(
                    "Email intake archived {Folder} with {Count} attachment(s) in blob storage.", folder, index);
            }
            else
            {
                // No blob storage (a laptop): same local folder the ticket files use when blob is off.
                var root = _status.LocalTenantRoot(tenantId);
                foreach (var file in files)
                {
                    var fullPath = Path.GetFullPath(Path.Combine(root, file.Path.Replace('/', Path.DirectorySeparatorChar)));
                    if (!fullPath.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("Invalid archive path.");
                    Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
                    await File.WriteAllBytesAsync(fullPath, file.Content, cancellationToken);
                }
                _logger.LogInformation(
                    "Email intake archived {Folder} with {Count} attachment(s) on local disk under {Root}.",
                    folder,
                    index,
                    root);
            }
            result.Saved = true;
        }
        catch (Exception ex)
        {
            // The archive is a copy; a storage problem must not stop the tickets.
            _logger.LogWarning(ex, "Email intake: archiving the .eml failed for {Folder}.", folder);
        }

        return result;
    }

    private static async Task UploadAsync(
        BlobContainerClient container,
        string path,
        byte[] content,
        string? contentType,
        CancellationToken cancellationToken)
    {
        using var stream = new MemoryStream(content);
        await container.GetBlobClient(path).UploadAsync(
            stream,
            new BlobUploadOptions
            {
                HttpHeaders = new BlobHttpHeaders
                {
                    ContentType = string.IsNullOrWhiteSpace(contentType) ? "application/octet-stream" : contentType,
                },
            },
            cancellationToken);
    }

    /// <summary>
    /// Gives each saved attachment its blob path. <see cref="ArchiveAsync"/> saves the non-inline attachments
    /// that have content, in order, so the n-th such attachment is the n-th saved path.
    /// </summary>
    internal static IReadOnlyList<IncomingEmailAttachment> WithBlobPaths(
        IReadOnlyList<IncomingEmailAttachment> attachments,
        IReadOnlyList<string> savedPaths)
    {
        var result = new List<IncomingEmailAttachment>(attachments.Count);
        var next = 0;
        foreach (var attachment in attachments)
        {
            if (attachment.Info.Inline || attachment.Content is not { Length: > 0 } || next >= savedPaths.Count)
            {
                result.Add(attachment);
                continue;
            }

            result.Add(attachment with { BlobPath = savedPaths[next++] });
        }

        return result;
    }

    /// <summary><c>email-intake/{workflowId}/{yyyy}/{MM}/{dd}/{message}</c>, one folder per email.</summary>
    public static string ArchiveFolder(Guid workflowId, DateTime receivedUtc, string providerMessageId) =>
        $"email-intake/{workflowId:N}/{receivedUtc:yyyy}/{receivedUtc:MM}/{receivedUtc:dd}/{SafeKey(providerMessageId)}";

    /// <summary>Gmail ids are short hex and kept; long Outlook ids (with / + =) become a hash.</summary>
    public static string SafeKey(string providerMessageId)
    {
        var id = (providerMessageId ?? string.Empty).Trim();
        if (id.Length is > 0 and <= 64 && Regex.IsMatch(id, "^[A-Za-z0-9_-]+$"))
            return id;
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(id)))[..32].ToLowerInvariant();
    }

    public static string SafeFileName(string? fileName, int index)
    {
        var name = Path.GetFileName((fileName ?? string.Empty).Trim());
        name = Regex.Replace(name, @"[^A-Za-z0-9._ -]", "_").Trim(' ', '.');
        if (name.Length > 120)
            name = name[^120..];
        return string.IsNullOrWhiteSpace(name) ? $"attachment-{index}" : name;
    }

    /// <summary>A readable .eml name from the subject, e.g. <c>Invoice 1045.eml</c>.</summary>
    public static string EmlFileName(string? subject)
    {
        var name = SafeFileName(subject, 0);
        if (name == "attachment-0")
            return "email.eml";
        if (name.Length > 80)
            name = name[..80].Trim();
        return $"{name}.eml";
    }

    private static DateTime? ReadDateUtc(byte[] eml)
    {
        try
        {
            using var stream = new MemoryStream(eml);
            var headers = HeaderList.Load(stream);
            var raw = headers[HeaderId.Date];
            return !string.IsNullOrWhiteSpace(raw) && DateUtils.TryParse(raw, out DateTimeOffset date)
                ? date.UtcDateTime
                : null;
        }
        catch (FormatException)
        {
            return null;
        }
    }
}
