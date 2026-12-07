using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Hangfire;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Jobs;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Workflow.Infrastructure.Services;

public sealed class WatchFoxWebhookService : IWatchFoxWebhookService
{
    private const string DefaultWatchFoxBaseUrl = "https://watchfox.run";

    /// <summary>WatchFox server address: WatchFox:BaseUrl, or https://watchfox.run when not set (e.g. http://127.0.0.1:8787 locally).</summary>
    private string BaseUrl() =>
        (_options.Value.BaseUrl?.Trim() is { Length: > 0 } configured ? configured : DefaultWatchFoxBaseUrl).TrimEnd('/');

    private readonly IOptions<WatchFoxOptions> _options;
    private readonly IOptions<EmailIngestOptions> _emailIngest;
    private readonly IHttpClientFactory _http;
    private readonly ITenantConnectionStringResolver _connectionStrings;
    private readonly WatchFoxWatchStore _store;
    private readonly WorkflowEmailDispatcher _dispatcher;
    private readonly ILogger<WatchFoxWebhookService> _logger;

    public WatchFoxWebhookService(
        IOptions<WatchFoxOptions> options,
        IOptions<EmailIngestOptions> emailIngest,
        IHttpClientFactory http,
        ITenantConnectionStringResolver connectionStrings,
        WatchFoxWatchStore store,
        WorkflowEmailDispatcher dispatcher,
        ILogger<WatchFoxWebhookService> logger)
    {
        _options = options;
        _emailIngest = emailIngest;
        _http = http;
        _connectionStrings = connectionStrings;
        _store = store;
        _dispatcher = dispatcher;
        _logger = logger;
    }

    public Task AcceptAsync(string rawBody, string? signatureHeader, CancellationToken cancellationToken = default)
    {
        var options = _options.Value;
        var secret = options.WebhookSecret?.Trim();
        if (string.IsNullOrWhiteSpace(secret) || !SignatureMatches(secret, rawBody, signatureHeader))
            throw new UnauthorizedAccessException("WatchFox signature is invalid.");

        using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(rawBody) ? "{}" : rawBody);
        var root = doc.RootElement;
        var eventType = ReadString(root, "type");
        if (!string.Equals(eventType, "email.matched", StringComparison.OrdinalIgnoreCase))
        {
            _logger.LogInformation("WatchFox event {EventType} ignored.", eventType ?? "(none)");
            return Task.CompletedTask;
        }

        var isInvoice = IsInvoice(root);
        var isEnquiry = IsEnquiry(root);
        if (!isInvoice && !isEnquiry)
        {
            _logger.LogInformation("WatchFox event {EventId} is not an invoice or enquiry. No ticket started.", ReadString(root, "id"));
            return Task.CompletedTask;
        }

        var tenantId = ReadMetaGuid(root, "tenantId", "tenant_id") ?? ParseGuid(options.TenantId);
        var workflowId = ReadMetaGuid(root, "workflowId", "workflow_id") ?? ParseGuid(options.WorkflowId);
        if (isInvoice && (tenantId == null || workflowId == null))
            throw new InvalidOperationException("WatchFox tenantId and workflowId are not configured.");

        if (!root.TryGetProperty("email", out var email) || email.ValueKind != JsonValueKind.Object)
        {
            _logger.LogInformation("WatchFox invoice event has no email object.");
            return Task.CompletedTask;
        }

        var eventId = ReadString(root, "id") ?? Guid.NewGuid().ToString("N");
        var from = ParseMailbox(ReadString(email, "from"));
        var subject = ReadString(email, "subject");
        var messageId = ReadString(email, "message_id") ?? ReadString(email, "id");
        long? received = email.TryGetProperty("received", out var receivedElement) && receivedElement.TryGetInt64(out var unix)
            ? unix
            : null;

        var queued = isInvoice
            ? QueueInvoiceAttachments(email, eventId, tenantId!.Value, workflowId!.Value, from, subject, received, messageId)
            : 0;

        if (isInvoice && queued == 0)
            _logger.LogInformation("WatchFox invoice event {EventId} has no document attachment. No ticket started.", eventId);
        else if (isInvoice)
            _logger.LogInformation("WatchFox invoice event {EventId} queued {Count} ticket start(s).", eventId, queued);

        if (isEnquiry)
            QueueEnquiry(options, root, email, eventId, tenantId, from, subject, messageId);

        return Task.CompletedTask;
    }

    public Task AcceptEnquiryFileAsync(
        byte[] eml,
        string fileName,
        string? contentType,
        string? signatureHeader,
        string? signedPayload,
        CancellationToken cancellationToken = default)
    {
        _ = cancellationToken;
        if (eml == null || eml.Length == 0)
            throw new InvalidOperationException("WatchFox enquiry .eml is empty.");

        var options = _options.Value;
        var secret = options.WebhookSecret?.Trim();
        var signed = string.IsNullOrWhiteSpace(signedPayload) ? Convert.ToBase64String(eml) : signedPayload;
        if (string.IsNullOrWhiteSpace(secret) || !SignatureMatches(secret, signed, signatureHeader))
            throw new UnauthorizedAccessException("WatchFox signature is invalid.");

        var tenantId = ParseGuid(options.TenantId);
        var workflowId = ParseGuid(options.EnquiryWorkflowId);
        if (tenantId == null || workflowId == null)
            throw new InvalidOperationException("WatchFox tenantId and EnquiryWorkflowId are not configured.");

        var safeName = string.IsNullOrWhiteSpace(fileName) ? "message.eml" : fileName.Trim();
        var args = new WatchFoxEnquiryJobArgs(
            EventKey: Truncate($"enquiry-file:{Guid.NewGuid():N}", 160),
            TenantId: tenantId.Value,
            WorkflowId: workflowId.Value,
            FileName: safeName,
            ContentType: string.IsNullOrWhiteSpace(contentType) ? "message/rfc822" : contentType,
            DownloadUrl: null,
            Content: eml,
            FromEmail: null,
            Subject: null,
            MessageId: null);
        BackgroundJob.Enqueue<RunWatchFoxEnquiryJob>(job => job.Execute(args, null));

        _logger.LogInformation("WatchFox enquiry file {FileName} queued for workflow {WorkflowId}.", safeName, workflowId);
        return Task.CompletedTask;
    }

    public async Task AcceptForWorkflowAsync(
        string rawBody,
        string? signatureHeader,
        Guid tenantId,
        Guid workflowId,
        CancellationToken cancellationToken = default)
    {
        if (tenantId == Guid.Empty || workflowId == Guid.Empty)
            throw new InvalidOperationException("tenantId and workflowId are required.");

        var options = _options.Value;
        var secret = options.WebhookSecret?.Trim();
        if (string.IsNullOrWhiteSpace(secret) || !SignatureMatches(secret, rawBody, signatureHeader))
            throw new UnauthorizedAccessException("WatchFox signature is invalid.");

        using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(rawBody) ? "{}" : rawBody);
        var root = doc.RootElement;
        var eventType = ReadString(root, "type");

        if (string.Equals(eventType, "connection.needs_attention", StringComparison.OrdinalIgnoreCase))
        {
            var connectionId = ReadString(root, "connection_id");
            if (string.IsNullOrWhiteSpace(connectionId))
                return;
            var cs = await RequireTenantConnectionAsync(tenantId);
            var changed = await _store.SetStatusByConnectionAsync(
                cs,
                connectionId,
                WatchFoxWatchRules.StatusNeedsAttention,
                ReadString(root, "reason"),
                cancellationToken);
            _logger.LogWarning(
                "WatchFox mailbox {ConnectionId} needs attention; {Count} watch(es) of workflow {WorkflowId} marked.",
                connectionId,
                changed,
                workflowId);
            return;
        }

        if (!string.Equals(eventType, "email.matched", StringComparison.OrdinalIgnoreCase))
        {
            _logger.LogInformation("WatchFox event {EventType} ignored.", eventType ?? "(none)");
            return;
        }

        if (root.TryGetProperty("test", out var test) && test.ValueKind == JsonValueKind.True)
        {
            _logger.LogInformation("WatchFox test event for workflow {WorkflowId} received. No ticket started.", workflowId);
            return;
        }

        var matched = WatchFoxWatchRules.MatchedTypes(root);
        if (matched.Count == 0)
        {
            _logger.LogInformation("WatchFox event {EventId} has no matched type. No ticket started.", ReadString(root, "id"));
            return;
        }

        if (!root.TryGetProperty("email", out var email) || email.ValueKind != JsonValueKind.Object)
        {
            _logger.LogInformation("WatchFox event {EventId} has no email object.", ReadString(root, "id"));
            return;
        }

        // The saved watch says who connected the mailbox; a removed watch starts nothing.
        Guid? actorUserId = null;
        var recordId = ReadMetaGuid(root, "watchRecordId", "watch_record_id");
        if (recordId != null)
        {
            var cs = await RequireTenantConnectionAsync(tenantId);
            var record = await _store.GetAsync(cs, recordId.Value, cancellationToken);
            if (record == null || record.WorkflowId != workflowId)
            {
                _logger.LogInformation(
                    "WatchFox event {EventId} is for removed watch {RecordId}. No ticket started.",
                    ReadString(root, "id"),
                    recordId);
                return;
            }

            actorUserId = record.CreatedBy;
        }

        var eventId = ReadString(root, "id") ?? Guid.NewGuid().ToString("N");
        var eml = FindEml(email);
        long? received = email.TryGetProperty("received", out var receivedElement) && receivedElement.TryGetInt64(out var unix)
            ? unix
            : null;

        // The workflow's email settings decide: one ticket with the .eml, or one per attachment.
        await _dispatcher.DispatchAsync(
            new IncomingEmail(
                TenantId: tenantId,
                WorkflowId: workflowId,
                Source: "watchfox",
                EventKey: Truncate($"enquiry:{eventId}", 160),
                Eml: eml?.Content,
                EmlUrl: eml?.Url,
                EmlFileName: eml?.FileName ?? "message.eml",
                From: ParseMailbox(ReadString(email, "from")),
                Subject: ReadString(email, "subject"),
                MessageId: ReadString(email, "message_id") ?? ReadString(email, "id"),
                ReceivedUnix: received,
                ActorUserId: actorUserId,
                Attachments: ReadAttachments(email)),
            cancellationToken);
    }

    /// <summary>The event's file attachments (not the .eml itself), with WatchFox links or inline content.</summary>
    private static IReadOnlyList<IncomingEmailAttachment> ReadAttachments(JsonElement email)
    {
        if (!email.TryGetProperty("attachments", out var attachments) || attachments.ValueKind != JsonValueKind.Array)
            return [];

        var list = new List<IncomingEmailAttachment>();
        foreach (var attachment in attachments.EnumerateArray())
        {
            var name = ReadString(attachment, "filename");
            var type = ReadString(attachment, "content_type");
            if ((name?.EndsWith(".eml", StringComparison.OrdinalIgnoreCase) ?? false)
                || (type?.Contains("rfc822", StringComparison.OrdinalIgnoreCase) ?? false))
                continue;

            var url = ReadString(attachment, "url");
            var content = DecodeBase64(ReadString(attachment, "content_base64"));
            if (string.IsNullOrWhiteSpace(url) && content is not { Length: > 0 })
                continue;

            long? size = attachment.TryGetProperty("size", out var sizeElement) && sizeElement.TryGetInt64(out var bytes)
                ? bytes
                : content?.Length;
            list.Add(new IncomingEmailAttachment(
                new EmailAttachmentInfo(ReadString(attachment, "id") ?? list.Count.ToString(), name, type, size, Inline: false),
                content,
                string.IsNullOrWhiteSpace(url) ? null : url));
        }

        return list;
    }

    private static byte[]? DecodeBase64(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;
        try
        {
            return Convert.FromBase64String(value.Trim());
        }
        catch (FormatException)
        {
            return null;
        }
    }

    public async Task<IReadOnlyList<WatchFoxTypeOption>> GetTypesAsync(CancellationToken cancellationToken = default)
    {
        var types = new List<WatchFoxTypeOption>();
        await AddTypesAsync(types, "/v1/presets", custom: false, cancellationToken);
        if (types.Count == 0)
            types.AddRange(WatchFoxWatchRules.BuiltInTypes.Select(t => new WatchFoxTypeOption(t.Id, t.Label, false)));
        await AddTypesAsync(types, "/v1/types", custom: true, cancellationToken);
        return types;
    }

    public async Task<WatchFoxWorkflowWatches> ListWorkflowWatchesAsync(
        Guid tenantId,
        Guid workflowId,
        CancellationToken cancellationToken = default)
    {
        if (tenantId == Guid.Empty || workflowId == Guid.Empty)
            throw new InvalidOperationException("tenantId and workflowId are required.");

        var cs = await RequireTenantConnectionAsync(tenantId);
        var watches = await _store.ListByWorkflowAsync(cs, workflowId, cancellationToken);
        watches = await SyncTypesFromWatchFoxAsync(cs, watches, cancellationToken);
        return new WatchFoxWorkflowWatches(
            WorkflowEmailWebhookRules.BuildWebhookUrl(_emailIngest.Value.WorkflowWebhookUrl, tenantId, workflowId),
            watches);
    }

    /// <summary>
    /// What WatchFox really watches is the truth: read each watch's types ("what") from WatchFox and correct our
    /// saved copy when they differ (for example after a change in the WatchFox dashboard). If WatchFox cannot be
    /// reached, the saved list is shown as it is.
    /// </summary>
    private async Task<IReadOnlyList<WatchFoxWatchRecord>> SyncTypesFromWatchFoxAsync(
        string cs,
        IReadOnlyList<WatchFoxWatchRecord> watches,
        CancellationToken cancellationToken)
    {
        if (watches.Count == 0)
            return watches;
        try
        {
            using var doc = await SendWatchFoxAsync(HttpMethod.Get, "/v1/watches", null, cancellationToken);
            var live = new Dictionary<string, List<string>>(StringComparer.Ordinal);
            foreach (var watch in Items(doc.RootElement))
            {
                var id = ReadString(watch, "id");
                if (!string.IsNullOrWhiteSpace(id))
                    live[id] = TypesOf(watch);
            }

            var synced = new List<WatchFoxWatchRecord>(watches.Count);
            foreach (var record in watches)
            {
                if (record.WatchId is { } watchId
                    && live.TryGetValue(watchId, out var types)
                    && types.Count > 0
                    && !types.OrderBy(t => t, StringComparer.OrdinalIgnoreCase)
                        .SequenceEqual(record.Types.OrderBy(t => t, StringComparer.OrdinalIgnoreCase), StringComparer.OrdinalIgnoreCase))
                {
                    synced.Add(await _store.UpdateTypesAsync(cs, record.Id, types, null, cancellationToken));
                    continue;
                }

                synced.Add(record);
            }

            return synced;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "WatchFox watch types could not be read; showing the saved types.");
            return watches;
        }
    }

    /// <summary>A watch's types from its "what" field: a string, or a list of strings or objects with an id.</summary>
    private static List<string> TypesOf(JsonElement watch)
    {
        var types = new List<string>();
        if (!watch.TryGetProperty("what", out var what))
            return types;
        if (what.ValueKind == JsonValueKind.String && what.GetString() is { Length: > 0 } single)
            types.Add(single);
        else if (what.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in what.EnumerateArray())
            {
                var name = item.ValueKind == JsonValueKind.String
                    ? item.GetString()
                    : ReadString(item, "id") ?? ReadString(item, "type") ?? ReadString(item, "name");
                if (!string.IsNullOrWhiteSpace(name))
                    types.Add(name.Trim());
            }
        }

        return types;
    }

    public async Task<WatchFoxConnectLinkResult> CreateConnectLinkAsync(
        WatchFoxConnectRequestArgs request,
        CancellationToken cancellationToken = default)
    {
        if (request.TenantId == Guid.Empty || request.WorkflowId == Guid.Empty)
            throw new InvalidOperationException("tenantId and workflowId are required.");

        var provider = WatchFoxWatchRules.NormalizeProvider(request.Provider);
        var types = WatchFoxWatchRules.NormalizeTypes(request.Types);
        var redirect = RequireHttpsRedirect(request.RedirectUrl);
        var webhookUrl = WorkflowEmailWebhookRules.BuildWebhookUrl(_emailIngest.Value.WorkflowWebhookUrl, request.TenantId, request.WorkflowId);

        var cs = await RequireTenantConnectionAsync(request.TenantId);
        var record = await _store.InsertPendingAsync(
            cs,
            request.WorkflowId,
            provider,
            types,
            webhookUrl,
            request.UserId,
            cancellationToken);

        var body = new Dictionary<string, object?>
        {
            ["provider"] = provider,
            ["redirect_url"] = ConnectCallbackUrl(redirect),
            ["state"] = WatchFoxWatchRules.EncodeState(request.TenantId, record.Id),
            ["metadata"] = WatchMetadata(request.TenantId, request.WorkflowId, record.Id)
        };
        ApplyBranding(body, request.Branding);
        return await RequestConnectLinkAsync(body, cancellationToken);
    }

    public async Task<string> CompleteConnectAsync(
        string? status,
        string? connectionId,
        string? email,
        string? state,
        string? returnUrl,
        CancellationToken cancellationToken = default)
    {
        if (!WatchFoxWatchRules.TryDecodeState(state, out var tenantId, out var recordId))
            return AppendQuery(NormalizeReturnUrl(returnUrl), new Dictionary<string, string?>
            {
                ["status"] = "error",
                ["error"] = "Mailbox connect state was missing."
            });

        var cs = await _connectionStrings.GetConnectionStringAsync(tenantId);
        var record = cs == null ? null : await _store.GetAsync(cs, recordId, cancellationToken);
        if (cs == null || record == null)
        {
            // A link made before saved watches existed: its state holds the workflow id.
            return await CompleteMicrosoftConnectAsync(status, connectionId, state, returnUrl, cancellationToken);
        }

        var redirect = NormalizeReturnUrl(returnUrl);
        if (!string.Equals(status, "connected", StringComparison.OrdinalIgnoreCase)
            || string.IsNullOrWhiteSpace(connectionId))
        {
            return AppendQuery(redirect, new Dictionary<string, string?>
            {
                ["status"] = status ?? "error",
                ["watchRecordId"] = record.Id.ToString("D"),
                ["error"] = "The mailbox was not connected."
            });
        }

        try
        {
            record = string.IsNullOrWhiteSpace(record.WatchId)
                ? await StartWatchAsync(cs, tenantId, record, connectionId, email, cancellationToken)
                : await _store.SetStatusAsync(cs, record.Id, WatchFoxWatchRules.StatusActive, null, null, cancellationToken);

            return AppendQuery(redirect, new Dictionary<string, string?>
            {
                ["status"] = "connected",
                ["provider"] = record.Provider,
                ["connectionId"] = record.ConnectionId,
                ["watchId"] = record.WatchId,
                ["watchRecordId"] = record.Id.ToString("D"),
                ["email"] = record.MailboxEmail,
                ["tenantId"] = tenantId.ToString("D"),
                ["workflowId"] = record.WorkflowId.ToString("D")
            });
        }
        catch (InvalidOperationException ex)
        {
            _logger.LogWarning(ex, "WatchFox watch {RecordId} was not created after mailbox connect.", record.Id);
            await _store.SetStatusAsync(cs, record.Id, WatchFoxWatchRules.StatusError, ex.Message, null, cancellationToken);
            return AppendQuery(redirect, new Dictionary<string, string?>
            {
                ["status"] = "error",
                ["connectionId"] = connectionId,
                ["watchRecordId"] = record.Id.ToString("D"),
                ["error"] = ex.Message
            });
        }
    }

    public async Task<WatchFoxWatchRecord> UpdateWatchTypesAsync(
        Guid tenantId,
        Guid id,
        IReadOnlyList<string>? types,
        Guid? userId,
        CancellationToken cancellationToken = default)
    {
        var (cs, record) = await RequireConnectedRecordAsync(tenantId, id, cancellationToken);
        var normalized = WatchFoxWatchRules.NormalizeTypes(types);
        var payload = JsonSerializer.Serialize(new { what = normalized });
        using var patched = await SendWatchFoxAsync(HttpMethod.Patch, $"/v1/watches/{record.WatchId}", payload, cancellationToken);
        return await _store.UpdateTypesAsync(cs, record.Id, normalized, userId, cancellationToken);
    }

    public async Task<WatchFoxWatchRecord> PauseWatchAsync(
        Guid tenantId,
        Guid id,
        Guid? userId,
        CancellationToken cancellationToken = default)
    {
        var (cs, record) = await RequireConnectedRecordAsync(tenantId, id, cancellationToken);
        using var paused = await SendWatchFoxAsync(HttpMethod.Post, $"/v1/watches/{record.WatchId}/pause", null, cancellationToken);
        return await _store.SetStatusAsync(cs, record.Id, WatchFoxWatchRules.StatusPaused, null, userId, cancellationToken);
    }

    public async Task<WatchFoxWatchRecord> ResumeWatchAsync(
        Guid tenantId,
        Guid id,
        bool catchUp,
        Guid? userId,
        CancellationToken cancellationToken = default)
    {
        var (cs, record) = await RequireConnectedRecordAsync(tenantId, id, cancellationToken);
        var payload = JsonSerializer.Serialize(new { catch_up = catchUp });
        using var resumed = await SendWatchFoxAsync(HttpMethod.Post, $"/v1/watches/{record.WatchId}/resume", payload, cancellationToken);
        return await _store.SetStatusAsync(cs, record.Id, WatchFoxWatchRules.StatusActive, null, userId, cancellationToken);
    }

    public async Task<WatchFoxConnectLinkResult> CreateReconnectLinkAsync(
        Guid tenantId,
        Guid id,
        string? redirectUrl,
        CancellationToken cancellationToken = default)
    {
        var (_, record) = await RequireConnectedRecordAsync(tenantId, id, cancellationToken);
        var body = new Dictionary<string, object?>
        {
            ["connection_id"] = record.ConnectionId,
            ["redirect_url"] = ConnectCallbackUrl(RequireHttpsRedirect(redirectUrl)),
            ["state"] = WatchFoxWatchRules.EncodeState(tenantId, record.Id)
        };
        ApplyBranding(body, null);
        return await RequestConnectLinkAsync(body, cancellationToken);
    }

    public async Task DeleteWatchAsync(Guid tenantId, Guid id, Guid? userId, CancellationToken cancellationToken = default)
    {
        var cs = await RequireTenantConnectionAsync(tenantId);
        var record = await _store.GetAsync(cs, id, cancellationToken)
            ?? throw new KeyNotFoundException("The mailbox watch was not found.");
        if (!string.IsNullOrWhiteSpace(record.WatchId))
        {
            using var deleted = await SendWatchFoxAsync(
                HttpMethod.Delete,
                $"/v1/watches/{record.WatchId}",
                null,
                cancellationToken,
                allowNotFound: true);
        }

        await _store.SoftDeleteAsync(cs, record.Id, userId, cancellationToken);
        _logger.LogInformation("WatchFox watch {WatchId} removed from workflow {WorkflowId}.", record.WatchId, record.WorkflowId);

        // Also disconnect the mailbox in WatchFox (its Source), unless another workflow still watches it.
        if (!string.IsNullOrWhiteSpace(record.ConnectionId)
            && await _store.CountOtherUsesOfConnectionAsync(cs, record.ConnectionId, record.Id, cancellationToken) == 0)
        {
            try
            {
                using var disconnected = await SendWatchFoxAsync(
                    HttpMethod.Delete,
                    $"/v1/connections/{record.ConnectionId}",
                    null,
                    cancellationToken,
                    allowNotFound: true);
                _logger.LogInformation("WatchFox mailbox {ConnectionId} disconnected (no workflow uses it now).", record.ConnectionId);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // The watch is already gone; the mailbox can still be removed in WatchFox by hand.
                _logger.LogWarning(ex, "WatchFox mailbox {ConnectionId} could not be disconnected.", record.ConnectionId);
            }
        }
    }

    private async Task<WatchFoxWatchRecord> StartWatchAsync(
        string cs,
        Guid tenantId,
        WatchFoxWatchRecord record,
        string connectionId,
        string? email,
        CancellationToken cancellationToken)
    {
        var connection = connectionId.Trim();
        if (!connection.StartsWith("cn_", StringComparison.Ordinal))
            throw new InvalidOperationException("WatchFox returned an unknown connection id.");

        var options = _options.Value;
        var secret = options.WebhookSecret?.Trim();
        if (string.IsNullOrWhiteSpace(secret))
            throw new InvalidOperationException("WatchFox:WebhookSecret is not configured.");

        var webhookUrl = WorkflowEmailWebhookRules.BuildWebhookUrl(_emailIngest.Value.WorkflowWebhookUrl, tenantId, record.WorkflowId);

        // Connecting the same mailbox (same connection or same address) to the same workflow again replaces its watch.
        foreach (var old in await _store.ListSameMailboxAsync(cs, record.WorkflowId, connection, record.Id, cancellationToken, email))
        {
            if (!string.IsNullOrWhiteSpace(old.WatchId))
            {
                using var deleted = await SendWatchFoxAsync(
                    HttpMethod.Delete,
                    $"/v1/watches/{old.WatchId}",
                    null,
                    cancellationToken,
                    allowNotFound: true);
            }

            await _store.SoftDeleteAsync(cs, old.Id, null, cancellationToken);
        }

        await DeleteUntrackedWatchesAsync(connection, webhookUrl, record.WorkflowId, cancellationToken);

        var payload = JsonSerializer.Serialize(new
        {
            connection_id = connection,
            what = record.Types,
            include = new[] { "eml" },
            webhook_url = webhookUrl,
            webhook_secret = secret,
            duplicates = NormalizeWatchMode(options.Duplicates, "skip"),
            follow_ups = NormalizeWatchMode(options.FollowUps, "skip"),
            follow_up_days = options.FollowUpDays is >= 1 and <= 60 ? options.FollowUpDays : 60,
            metadata = WatchMetadata(tenantId, record.WorkflowId, record.Id)
        });

        using var doc = await SendWatchFoxAsync(HttpMethod.Post, "/v1/watches", payload, cancellationToken);
        var watchId = ReadString(doc.RootElement, "id");
        if (string.IsNullOrWhiteSpace(watchId))
            throw new InvalidOperationException("WatchFox did not return a watch id.");

        _logger.LogInformation(
            "WatchFox watch {WatchId} started for connection {ConnectionId} workflow {WorkflowId} types {Types}.",
            watchId,
            connection,
            record.WorkflowId,
            string.Join(",", record.Types));

        return await _store.MarkConnectedAsync(cs, record.Id, connection, watchId, email, cancellationToken);
    }

    /// <summary>
    /// Watches on this mailbox that we do not track: an old one with this workflow's URL, or the
    /// single-URL FTL Enquiries watch this workflow used before (it would start every ticket twice).
    /// </summary>
    private async Task DeleteUntrackedWatchesAsync(
        string connectionId,
        string webhookUrl,
        Guid workflowId,
        CancellationToken cancellationToken)
    {
        var legacyUrl = (_options.Value.WebhookUrl?.Trim() is { Length: > 0 } configured
            ? configured
            : "https://cloud.ezofis.com/api/email-ingest/watchfox").TrimEnd('/');
        var isLegacyEnquiryWorkflow = ParseGuid(_options.Value.EnquiryWorkflowId) == workflowId;

        using var doc = await SendWatchFoxAsync(HttpMethod.Get, "/v1/watches", null, cancellationToken);
        foreach (var watch in Items(doc.RootElement))
        {
            if (!string.Equals(ReadString(watch, "connection_id"), connectionId, StringComparison.Ordinal))
                continue;

            var url = ReadString(watch, "webhook_url")?.Trim().TrimEnd('/');
            var sameUrl = string.Equals(url, webhookUrl, StringComparison.OrdinalIgnoreCase);
            var legacyEnquiry = isLegacyEnquiryWorkflow
                && string.Equals(url, legacyUrl, StringComparison.OrdinalIgnoreCase)
                && WatchesType(watch, "enquir");
            var watchId = ReadString(watch, "id");
            if ((!sameUrl && !legacyEnquiry) || string.IsNullOrWhiteSpace(watchId))
                continue;

            using var deleted = await SendWatchFoxAsync(
                HttpMethod.Delete,
                $"/v1/watches/{watchId}",
                null,
                cancellationToken,
                allowNotFound: true);
            _logger.LogInformation("Removed untracked WatchFox watch {WatchId} on connection {ConnectionId}.", watchId, connectionId);
        }
    }

    private async Task AddTypesAsync(
        List<WatchFoxTypeOption> types,
        string path,
        bool custom,
        CancellationToken cancellationToken)
    {
        try
        {
            using var doc = await SendWatchFoxAsync(HttpMethod.Get, path, null, cancellationToken);
            foreach (var item in Items(doc.RootElement))
            {
                var id = ReadString(item, "id");
                if (string.IsNullOrWhiteSpace(id) || types.Any(t => string.Equals(t.Id, id, StringComparison.OrdinalIgnoreCase)))
                    continue;
                var label = FirstNonEmpty(ReadString(item, "label"), ReadString(item, "name")) ?? id;
                types.Add(new WatchFoxTypeOption(id, label, custom));
            }
        }
        catch (Exception ex) when (ex is InvalidOperationException or HttpRequestException or JsonException)
        {
            _logger.LogWarning(ex, "WatchFox type list {Path} could not be read.", path);
        }
    }

    private async Task<(string ConnectionString, WatchFoxWatchRecord Record)> RequireConnectedRecordAsync(
        Guid tenantId,
        Guid id,
        CancellationToken cancellationToken)
    {
        var cs = await RequireTenantConnectionAsync(tenantId);
        var record = await _store.GetAsync(cs, id, cancellationToken)
            ?? throw new KeyNotFoundException("The mailbox watch was not found.");
        if (string.IsNullOrWhiteSpace(record.WatchId) || string.IsNullOrWhiteSpace(record.ConnectionId))
            throw new InvalidOperationException("This mailbox is not connected yet.");
        return (cs, record);
    }

    private async Task<string> RequireTenantConnectionAsync(Guid tenantId) =>
        await _connectionStrings.GetConnectionStringAsync(tenantId)
        ?? throw new InvalidOperationException($"Tenant connection string not found for {tenantId:D}.");

    private static Dictionary<string, string> WatchMetadata(Guid tenantId, Guid workflowId, Guid recordId) => new()
    {
        ["tenantId"] = tenantId.ToString("D"),
        ["workflowId"] = workflowId.ToString("D"),
        ["watchRecordId"] = recordId.ToString("D")
    };

    /// <summary>A JSON array, or the first array under <c>data</c>/<c>items</c>/<c>types</c>/<c>presets</c>/<c>watches</c>.</summary>
    private static IEnumerable<JsonElement> Items(JsonElement root)
    {
        if (root.ValueKind == JsonValueKind.Array)
            return root.EnumerateArray();
        if (root.ValueKind == JsonValueKind.Object)
        {
            foreach (var name in new[] { "data", "items", "types", "presets", "watches" })
            {
                if (root.TryGetProperty(name, out var list) && list.ValueKind == JsonValueKind.Array)
                    return list.EnumerateArray();
            }
        }

        return [];
    }

    private static bool WatchesType(JsonElement watch, string fragment)
    {
        if (!watch.TryGetProperty("what", out var what))
            return false;
        if (what.ValueKind == JsonValueKind.String)
            return what.GetString()?.Contains(fragment, StringComparison.OrdinalIgnoreCase) == true;
        if (what.ValueKind != JsonValueKind.Array)
            return false;
        foreach (var item in what.EnumerateArray())
        {
            var name = item.ValueKind == JsonValueKind.String ? item.GetString() : item.ToString();
            if (name?.Contains(fragment, StringComparison.OrdinalIgnoreCase) == true)
                return true;
        }

        return false;
    }

    public async Task<WatchFoxConnectLinkResult> CreateMicrosoftConnectLinkAsync(
        Guid tenantId,
        Guid workflowId,
        string? redirectUrl,
        CancellationToken cancellationToken = default,
        WatchFoxConnectBranding? branding = null)
    {
        if (tenantId == Guid.Empty || workflowId == Guid.Empty)
            throw new InvalidOperationException("tenantId and workflowId are required.");

        var redirect = RequireHttpsRedirect(redirectUrl);
        var body = new Dictionary<string, object?>
        {
            ["provider"] = WatchFoxWatchRules.ProviderOutlook,
            ["redirect_url"] = ConnectCallbackUrl(redirect),
            ["state"] = EncodeConnectState(tenantId, workflowId),
            ["metadata"] = new Dictionary<string, string>
            {
                ["tenantId"] = tenantId.ToString("D"),
                ["enquiryWorkflowId"] = workflowId.ToString("D")
            }
        };
        ApplyBranding(body, branding);
        return await RequestConnectLinkAsync(body, cancellationToken);
    }

    private static string RequireHttpsRedirect(string? redirectUrl)
    {
        var redirect = string.IsNullOrWhiteSpace(redirectUrl)
            ? "https://cloud.ezofis.com"
            : redirectUrl.Trim();
        if (!Uri.TryCreate(redirect, UriKind.Absolute, out var redirectUri) || !IsAllowedReturn(redirectUri))
            throw new InvalidOperationException("redirectUrl must be an https address.");
        return redirect;
    }

    /// <summary>
    /// Where the browser lands after the WatchFox sign-in: an https page, or this computer (http://localhost)
    /// when the app runs locally. WatchFox itself only ever calls our https callback.
    /// </summary>
    private static bool IsAllowedReturn(Uri uri) =>
        uri.Scheme == Uri.UriSchemeHttps || (uri.Scheme == Uri.UriSchemeHttp && uri.IsLoopback);

    /// <summary>Host WatchFox branding, with optional per-link overrides.</summary>
    private void ApplyBranding(Dictionary<string, object?> body, WatchFoxConnectBranding? branding)
    {
        var options = _options.Value;
        var appName = Truncate(FirstNonEmpty(branding?.AppName, options.AppName), 60);
        var logoUrl = Truncate(FirstNonEmpty(branding?.LogoUrl, options.LogoUrl), 400);
        var accentColor = NormalizeAccentColor(FirstNonEmpty(branding?.AccentColor, options.AccentColor));
        var supportEmail = FirstNonEmpty(branding?.SupportEmail, options.SupportEmail);
        var hidePoweredBy = branding?.HidePoweredBy ?? options.HidePoweredBy;

        if (!string.IsNullOrWhiteSpace(logoUrl)
            && (!Uri.TryCreate(logoUrl, UriKind.Absolute, out var logoUri) || logoUri.Scheme != Uri.UriSchemeHttps))
            throw new InvalidOperationException("logoUrl must be an https address.");

        if (!string.IsNullOrWhiteSpace(appName))
            body["app_name"] = appName;
        if (!string.IsNullOrWhiteSpace(logoUrl))
            body["logo_url"] = logoUrl;
        if (!string.IsNullOrWhiteSpace(accentColor))
            body["accent_color"] = accentColor;
        if (!string.IsNullOrWhiteSpace(supportEmail))
            body["support_email"] = supportEmail;
        if (hidePoweredBy)
            body["hide_powered_by"] = true;
    }

    private async Task<WatchFoxConnectLinkResult> RequestConnectLinkAsync(
        Dictionary<string, object?> body,
        CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Serialize(body);
        using var doc = await SendWatchFoxAsync(HttpMethod.Post, "/v1/connect-links", payload, cancellationToken);
        var url = ReadString(doc.RootElement, "url");
        if (string.IsNullOrWhiteSpace(url))
            throw new InvalidOperationException("WatchFox did not return a connect URL.");

        var expiresIn = 3600;
        if (doc.RootElement.TryGetProperty("expires_in", out var expires) && expires.TryGetInt32(out var seconds))
            expiresIn = seconds;

        return new WatchFoxConnectLinkResult(url, expiresIn);
    }

    public async Task<string> CompleteMicrosoftConnectAsync(
        string? status,
        string? connectionId,
        string? state,
        string? returnUrl,
        CancellationToken cancellationToken = default)
    {
        if (!TryDecodeConnectState(state, out var tenantId, out var workflowId))
            return AppendQuery(NormalizeReturnUrl(returnUrl), new Dictionary<string, string?>
            {
                ["status"] = "error",
                ["error"] = "Office 365 connect state was missing."
            });

        var redirect = NormalizeReturnUrl(returnUrl);

        if (!string.Equals(status, "connected", StringComparison.OrdinalIgnoreCase)
            || string.IsNullOrWhiteSpace(connectionId))
        {
            return AppendQuery(redirect, new Dictionary<string, string?>
            {
                ["status"] = status ?? "error",
                ["error"] = "Office 365 mailbox was not connected."
            });
        }

        try
        {
            var watch = await CreateEnquiryWatchAsync(connectionId, tenantId, workflowId, cancellationToken);
            return AppendQuery(redirect, new Dictionary<string, string?>
            {
                ["status"] = "connected",
                ["connectionId"] = watch.ConnectionId,
                ["watchId"] = watch.WatchId,
                ["tenantId"] = watch.TenantId.ToString("D"),
                ["workflowId"] = watch.WorkflowId.ToString("D")
            });
        }
        catch (InvalidOperationException ex)
        {
            _logger.LogWarning(ex, "WatchFox enquiry watch was not created after Office 365 connect.");
            return AppendQuery(redirect, new Dictionary<string, string?>
            {
                ["status"] = "error",
                ["connectionId"] = connectionId,
                ["error"] = ex.Message
            });
        }
    }

    public async Task<WatchFoxEnquiryWatchResult> CreateEnquiryWatchAsync(
        string connectionId,
        Guid tenantId,
        Guid workflowId,
        CancellationToken cancellationToken = default)
    {
        var connection = connectionId?.Trim() ?? string.Empty;
        if (!connection.StartsWith("cn_", StringComparison.Ordinal) || tenantId == Guid.Empty || workflowId == Guid.Empty)
            throw new InvalidOperationException("connectionId, tenantId, and workflowId are required.");

        var secret = _options.Value.WebhookSecret?.Trim();
        if (string.IsNullOrWhiteSpace(secret))
            throw new InvalidOperationException("WatchFox:WebhookSecret is not configured.");

        var webhookUrl = _options.Value.WebhookUrl?.Trim();
        if (string.IsNullOrWhiteSpace(webhookUrl))
            webhookUrl = "https://cloud.ezofis.com/api/email-ingest/watchfox";

        await DeleteEnquiryWatchesAsync(connection, cancellationToken);

        var options = _options.Value;
        var duplicates = NormalizeWatchMode(options.Duplicates, "skip");
        var followUps = NormalizeWatchMode(options.FollowUps, "skip");
        var followUpDays = options.FollowUpDays is >= 1 and <= 60 ? options.FollowUpDays : 60;

        var payload = JsonSerializer.Serialize(new
        {
            connection_id = connection,
            what = new[] { "enquiry" },
            include = new[] { "eml" },
            webhook_url = webhookUrl,
            webhook_secret = secret,
            // Same email in several mailboxes: first copy only.
            duplicates,
            // Replies in a conversation already caught: do not send again.
            follow_ups = followUps,
            // Conversation window (days).
            follow_up_days = followUpDays,
            metadata = new Dictionary<string, string>
            {
                ["tenantId"] = tenantId.ToString("D"),
                ["enquiryWorkflowId"] = workflowId.ToString("D")
            }
        });

        using var doc = await SendWatchFoxAsync(HttpMethod.Post, "/v1/watches", payload, cancellationToken);
        var watchId = ReadString(doc.RootElement, "id");
        if (string.IsNullOrWhiteSpace(watchId))
            throw new InvalidOperationException("WatchFox did not return a watch id.");

        _logger.LogInformation(
            "WatchFox enquiry watch {WatchId} started for connection {ConnectionId} workflow {WorkflowId}.",
            watchId,
            connection,
            workflowId);

        return new WatchFoxEnquiryWatchResult(watchId, connection, tenantId, workflowId);
    }

    private async Task DeleteEnquiryWatchesAsync(string connectionId, CancellationToken cancellationToken)
    {
        using var doc = await SendWatchFoxAsync(HttpMethod.Get, "/v1/watches", null, cancellationToken);
        if (doc.RootElement.ValueKind != JsonValueKind.Array)
            return;

        foreach (var watch in doc.RootElement.EnumerateArray())
        {
            var existingConnection = ReadString(watch, "connection_id");
            if (!string.Equals(existingConnection, connectionId, StringComparison.Ordinal))
                continue;

            var isEnquiry = false;
            if (watch.TryGetProperty("what", out var what) && what.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in what.EnumerateArray())
                {
                    var name = item.ValueKind == JsonValueKind.String ? item.GetString() : item.ToString();
                    if (!string.IsNullOrWhiteSpace(name)
                        && name.Contains("enquir", StringComparison.OrdinalIgnoreCase))
                    {
                        isEnquiry = true;
                        break;
                    }
                }
            }

            var watchId = ReadString(watch, "id");
            if (!isEnquiry || string.IsNullOrWhiteSpace(watchId))
                continue;

            using var deleted = await SendWatchFoxAsync(HttpMethod.Delete, $"/v1/watches/{watchId}", null, cancellationToken);
            _logger.LogInformation("Removed previous WatchFox enquiry watch {WatchId}.", watchId);
        }
    }

    private async Task<JsonDocument> SendWatchFoxAsync(
        HttpMethod method,
        string path,
        string? json,
        CancellationToken cancellationToken,
        bool allowNotFound = false)
    {
        var apiKey = _options.Value.ApiKey?.Trim();
        if (string.IsNullOrWhiteSpace(apiKey))
            throw new InvalidOperationException("WatchFox:ApiKey is not configured.");

        var client = _http.CreateClient(nameof(WatchFoxWebhookService));
        using var request = new HttpRequestMessage(method, BaseUrl() + path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
        if (json != null)
            request.Content = new StringContent(json, Encoding.UTF8, "application/json");

        using var response = await client.SendAsync(request, cancellationToken);
        var body = await response.Content.ReadAsStringAsync(cancellationToken);
        if (allowNotFound && response.StatusCode == System.Net.HttpStatusCode.NotFound)
            return JsonDocument.Parse("{}");
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException($"WatchFox returned {(int)response.StatusCode}: {Truncate(body, 300)}");

        return JsonDocument.Parse(string.IsNullOrWhiteSpace(body) ? "{}" : body);
    }

    private void QueueEnquiry(
        WatchFoxOptions options,
        JsonElement root,
        JsonElement email,
        string eventId,
        Guid? tenantId,
        string? from,
        string? subject,
        string? messageId)
    {
        var workflowId = ReadMetaGuid(root, "enquiryWorkflowId", "enquiry_workflow_id")
            ?? ParseGuid(options.EnquiryWorkflowId);
        if (tenantId == null || workflowId == null)
            throw new InvalidOperationException("WatchFox tenantId and EnquiryWorkflowId are not configured.");

        var eml = FindEml(email);
        if (eml == null)
        {
            _logger.LogInformation("WatchFox enquiry event {EventId} has no .eml. No ticket started.", eventId);
            return;
        }

        var args = new WatchFoxEnquiryJobArgs(
            EventKey: Truncate($"enquiry:{eventId}", 160),
            TenantId: tenantId.Value,
            WorkflowId: workflowId.Value,
            FileName: eml.Value.FileName,
            ContentType: eml.Value.ContentType,
            DownloadUrl: eml.Value.Url,
            Content: eml.Value.Content,
            FromEmail: from,
            Subject: subject,
            MessageId: messageId);
        BackgroundJob.Enqueue<RunWatchFoxEnquiryJob>(job => job.Execute(args, null));

        _logger.LogInformation(
            "WatchFox enquiry event {EventId} queued workflow {WorkflowId} start with {FileName}.",
            eventId,
            workflowId,
            eml.Value.FileName);
    }

    private int QueueInvoiceAttachments(
        JsonElement email,
        string eventId,
        Guid tenantId,
        Guid workflowId,
        string? from,
        string? subject,
        long? received,
        string? messageId)
    {
        if (!email.TryGetProperty("attachments", out var attachments) || attachments.ValueKind != JsonValueKind.Array)
            return 0;

        var queued = 0;
        foreach (var attachment in attachments.EnumerateArray())
        {
            if (!IsDocument(attachment))
                continue;

            var url = ReadString(attachment, "url");
            if (string.IsNullOrWhiteSpace(url))
                continue;

            var fileName = ReadString(attachment, "filename");
            if (string.IsNullOrWhiteSpace(fileName))
                fileName = "document.pdf";

            var attachmentId = ReadString(attachment, "id") ?? queued.ToString();
            var args = new WatchFoxInvoiceJobArgs(
                EventKey: Truncate($"{eventId}:{attachmentId}", 160),
                TenantId: tenantId,
                WorkflowId: workflowId,
                FileName: fileName,
                ContentType: ReadString(attachment, "content_type"),
                DownloadUrl: url,
                FromEmail: from,
                Subject: subject,
                ReceivedUnix: received,
                MessageId: messageId);

            BackgroundJob.Enqueue<RunWatchFoxInvoiceJob>(job => job.Execute(args, null));
            queued++;
        }

        return queued;
    }

    private static bool SignatureMatches(string secret, string rawBody, string? header)
    {
        if (string.IsNullOrWhiteSpace(header))
            return false;

        string? timestamp = null;
        string? signature = null;
        foreach (var piece in header.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var split = piece.IndexOf('=');
            if (split <= 0)
                continue;
            var key = piece[..split];
            var value = piece[(split + 1)..];
            if (key == "t")
                timestamp = value;
            else if (key == "v1")
                signature = value;
        }

        if (string.IsNullOrWhiteSpace(timestamp)
            || string.IsNullOrWhiteSpace(signature)
            || !long.TryParse(timestamp, out var unix))
            return false;

        var age = Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - unix);
        if (age > 300)
            return false;

        var prefix = Encoding.UTF8.GetBytes(timestamp + ".");
        var body = Encoding.UTF8.GetBytes(rawBody ?? string.Empty);
        var data = new byte[prefix.Length + body.Length];
        Buffer.BlockCopy(prefix, 0, data, 0, prefix.Length);
        Buffer.BlockCopy(body, 0, data, prefix.Length, body.Length);

        using var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(secret));
        var expected = Convert.ToHexString(hmac.ComputeHash(data)).ToLowerInvariant();
        var actual = signature.Trim().ToLowerInvariant();
        var expectedBytes = Encoding.UTF8.GetBytes(expected);
        var actualBytes = Encoding.UTF8.GetBytes(actual);
        return expectedBytes.Length == actualBytes.Length
            && CryptographicOperations.FixedTimeEquals(expectedBytes, actualBytes);
    }

    private static bool IsInvoice(JsonElement root)
    {
        if (root.TryGetProperty("matches", out var matches) && matches.ValueKind == JsonValueKind.Array)
        {
            foreach (var match in matches.EnumerateArray())
            {
                var what = ReadString(match, "what");
                if (!string.IsNullOrWhiteSpace(what)
                    && what.Contains("invoice", StringComparison.OrdinalIgnoreCase))
                    return true;
            }
        }

        return root.TryGetProperty("results", out var results)
            && results.ValueKind == JsonValueKind.Object
            && results.TryGetProperty("invoice", out var invoice)
            && invoice.TryGetProperty("matched", out var matched)
            && matched.ValueKind == JsonValueKind.True;
    }

    private static bool IsEnquiry(JsonElement root)
    {
        if (root.TryGetProperty("matches", out var matches) && matches.ValueKind == JsonValueKind.Array)
        {
            foreach (var match in matches.EnumerateArray())
            {
                var what = ReadString(match, "what");
                if (!string.IsNullOrWhiteSpace(what)
                    && what.Contains("enquir", StringComparison.OrdinalIgnoreCase))
                    return true;
            }
        }

        return root.TryGetProperty("results", out var results)
            && results.ValueKind == JsonValueKind.Object
            && results.TryGetProperty("enquiries", out var enquiries)
            && enquiries.TryGetProperty("matched", out var matched)
            && matched.ValueKind == JsonValueKind.True;
    }

    private static (string? Url, byte[]? Content, string FileName, string ContentType)? FindEml(JsonElement email)
    {
        foreach (var name in new[] { "eml_url", "emlUrl", "raw_url", "rawUrl", "source_url", "sourceUrl" })
        {
            var url = ReadString(email, name);
            if (!string.IsNullOrWhiteSpace(url))
                return (url, null, "message.eml", "message/rfc822");
        }

        var inline = DecodeEml(ReadString(email, "eml_base64") ?? ReadString(email, "eml"));
        if (inline is { Length: > 0 })
            return (null, inline, "message.eml", "message/rfc822");

        if (email.TryGetProperty("links", out var links) && links.ValueKind == JsonValueKind.Object)
        {
            var raw = ReadString(links, "raw");
            if (!string.IsNullOrWhiteSpace(raw))
                return (raw, null, "message.eml", "message/rfc822");
        }

        if (!email.TryGetProperty("attachments", out var attachments) || attachments.ValueKind != JsonValueKind.Array)
            return null;

        foreach (var attachment in attachments.EnumerateArray())
        {
            var name = ReadString(attachment, "filename") ?? string.Empty;
            var type = ReadString(attachment, "content_type") ?? string.Empty;
            var isEml = name.EndsWith(".eml", StringComparison.OrdinalIgnoreCase)
                || type.Contains("rfc822", StringComparison.OrdinalIgnoreCase)
                || type.Contains("message/rfc822", StringComparison.OrdinalIgnoreCase);
            if (!isEml)
                continue;

            var url = ReadString(attachment, "url");
            var content = DecodeEml(ReadString(attachment, "content") ?? ReadString(attachment, "data"));
            if (string.IsNullOrWhiteSpace(url) && content is not { Length: > 0 })
                continue;

            if (string.IsNullOrWhiteSpace(name))
                name = "message.eml";
            return (string.IsNullOrWhiteSpace(url) ? null : url, content, name, string.IsNullOrWhiteSpace(type) ? "message/rfc822" : type);
        }

        return null;
    }

    private static byte[]? DecodeEml(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;
        var trimmed = value.Trim();
        if (trimmed.StartsWith("From ", StringComparison.Ordinal) || trimmed.Contains("\nMIME-Version", StringComparison.OrdinalIgnoreCase))
            return Encoding.UTF8.GetBytes(trimmed);
        try
        {
            return Convert.FromBase64String(trimmed);
        }
        catch (FormatException)
        {
            return null;
        }
    }

    private static bool IsDocument(JsonElement attachment)
    {
        var name = ReadString(attachment, "filename") ?? string.Empty;
        var type = ReadString(attachment, "content_type") ?? string.Empty;
        if (type.Contains("pdf", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".tif", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".tiff", StringComparison.OrdinalIgnoreCase))
            return true;

        return string.IsNullOrWhiteSpace(name) && string.IsNullOrWhiteSpace(type);
    }

    private static Guid? ReadMetaGuid(JsonElement root, params string[] names)
    {
        if (!root.TryGetProperty("metadata", out var metadata) || metadata.ValueKind != JsonValueKind.Object)
            return null;

        foreach (var name in names)
        {
            var value = ReadString(metadata, name);
            var id = ParseGuid(value);
            if (id != null)
                return id;
        }

        return null;
    }

    private static Guid? ParseGuid(string? value) =>
        Guid.TryParse(value, out var id) && id != Guid.Empty ? id : null;

    private static string? ReadString(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out var value))
            return null;
        return value.ValueKind == JsonValueKind.String ? value.GetString() : value.ToString();
    }

    private static string? ParseMailbox(string? from)
    {
        if (string.IsNullOrWhiteSpace(from))
            return null;
        var start = from.LastIndexOf('<');
        var end = from.LastIndexOf('>');
        if (start >= 0 && end > start)
            return from[(start + 1)..end].Trim();
        return from.Trim();
    }

    private string ConnectCallbackUrl(string returnUrl)
    {
        var webhook = _options.Value.WebhookUrl?.Trim();
        if (string.IsNullOrWhiteSpace(webhook))
            webhook = "https://cloud.ezofis.com/api/email-ingest/watchfox";
        var callback = webhook.TrimEnd('/') + "/connected";
        return AppendQuery(callback, new Dictionary<string, string?> { ["r"] = returnUrl });
    }

    /// <summary>64 hex characters. WatchFox allows at most 200 characters of state.</summary>
    private static string EncodeConnectState(Guid tenantId, Guid workflowId) =>
        tenantId.ToString("N") + workflowId.ToString("N");

    private static bool TryDecodeConnectState(string? state, out Guid tenantId, out Guid workflowId)
    {
        tenantId = Guid.Empty;
        workflowId = Guid.Empty;
        if (string.IsNullOrWhiteSpace(state))
            return false;

        var compact = state.Trim();
        if (compact.Length != 64)
            return false;

        return Guid.TryParseExact(compact[..32], "N", out tenantId)
            && tenantId != Guid.Empty
            && Guid.TryParseExact(compact[32..], "N", out workflowId)
            && workflowId != Guid.Empty;
    }

    private static string NormalizeReturnUrl(string? returnUrl)
    {
        if (Uri.TryCreate(returnUrl, UriKind.Absolute, out var redirect) && IsAllowedReturn(redirect))
            return returnUrl!.Trim();
        return "https://cloud.ezofis.com";
    }

    private static string AppendQuery(string redirect, IReadOnlyDictionary<string, string?> query)
    {
        var parts = new List<string>();
        foreach (var pair in query)
        {
            if (string.IsNullOrWhiteSpace(pair.Value))
                continue;
            parts.Add($"{Uri.EscapeDataString(pair.Key)}={Uri.EscapeDataString(pair.Value)}");
        }

        if (parts.Count == 0)
            return redirect;

        var separator = redirect.Contains('?', StringComparison.Ordinal) ? "&" : "?";
        return redirect + separator + string.Join("&", parts);
    }

    private static string Truncate(string? value, int max)
    {
        if (string.IsNullOrWhiteSpace(value))
            return string.Empty;
        var trimmed = value.Trim();
        return trimmed.Length <= max ? trimmed : trimmed[..max];
    }

    private static string? FirstNonEmpty(params string?[] values)
    {
        foreach (var value in values)
        {
            if (!string.IsNullOrWhiteSpace(value))
                return value.Trim();
        }

        return null;
    }

    private static string? NormalizeAccentColor(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;

        var color = value.Trim();
        if (color.Length == 6 && color.All(Uri.IsHexDigit))
            color = "#" + color;
        if (color.Length == 7
            && color[0] == '#'
            && color[1..].All(Uri.IsHexDigit))
            return color.ToUpperInvariant();

        throw new InvalidOperationException("accentColor must be #RRGGBB.");
    }

    private static string NormalizeWatchMode(string? value, string fallback)
    {
        var mode = value?.Trim().ToLowerInvariant();
        return mode is "off" or "flag" or "skip" ? mode : fallback;
    }
}
