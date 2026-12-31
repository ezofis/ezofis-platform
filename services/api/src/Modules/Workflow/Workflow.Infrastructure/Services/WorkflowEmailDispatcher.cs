using Hangfire;
using Microsoft.Extensions.Logging;
using MimeKit;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Jobs;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>One attachment with its bytes (webhook-only .eml) or a WatchFox download link.</summary>
public sealed record IncomingEmailAttachment(EmailAttachmentInfo Info, byte[]? Content, string? DownloadUrl)
{
    /// <summary>Email Intake: where this attachment is saved in the tenant container (<c>email-intake/…/attachments/…</c>).</summary>
    public string? BlobPath { get; init; }
}

/// <summary>An email that reached a workflow's email webhook, from WatchFox or a client's own tool.</summary>
public sealed record IncomingEmail(
    Guid TenantId,
    Guid WorkflowId,
    string Source,
    string EventKey,
    byte[]? Eml,
    string? EmlUrl,
    string EmlFileName,
    string? From,
    string? Subject,
    string? MessageId,
    long? ReceivedUnix,
    Guid? ActorUserId,
    IReadOnlyList<IncomingEmailAttachment> Attachments,
    /// <summary>Email Intake: the email's <c>status.json</c>; each ticket job records its outcome there.</summary>
    string? StatusPath = null,
    /// <summary>Email Intake: where the .eml itself is saved in the tenant container.</summary>
    string? EmlBlobPath = null);

/// <summary>
/// Turns one incoming email into tickets using the workflow's email settings: one ticket with the
/// .eml, or one ticket per attachment (MJB keeps its own invoice job). Only queues jobs.
/// The old single WatchFox URL does not come through here.
/// </summary>
public sealed class WorkflowEmailDispatcher
{
    private readonly IWorkflowEmailSettingsService _settings;
    private readonly IWorkflowJsonStorageService _workflowJson;
    private readonly ILayaEmailClassifier _laya;
    private readonly ILogger<WorkflowEmailDispatcher> _logger;

    public WorkflowEmailDispatcher(
        IWorkflowEmailSettingsService settings,
        IWorkflowJsonStorageService workflowJson,
        ILayaEmailClassifier laya,
        ILogger<WorkflowEmailDispatcher> logger)
    {
        _settings = settings;
        _workflowJson = workflowJson;
        _laya = laya;
        _logger = logger;
    }

    /// <returns>How many ticket starts were queued.</returns>
    public async Task<int> DispatchAsync(IncomingEmail email, CancellationToken cancellationToken = default)
    {
        var (settings, plan) = await PlanAsync(email, cancellationToken);
        return Queue(email, settings, plan);
    }

    /// <summary>The workflow's email settings and the tickets they give for this email. Queues nothing.</summary>
    public async Task<(WorkflowEmailSettings Settings, EmailTicketPlan Plan)> PlanAsync(
        IncomingEmail email,
        CancellationToken cancellationToken = default)
    {
        var settings = await _settings.GetAsync(email.TenantId, email.WorkflowId, cancellationToken);
        var plan = WorkflowEmailTicketRules.Plan(settings, email.Attachments.Select(a => a.Info).ToList());
        if (!plan.StartEmailTicket && plan.AttachmentTickets.Count == 0)
            return (settings, plan);

        // "Which emails to pick up?" and the AI categories on the Gmail / Outlook step.
        var filter = EmailFilterRules.Read(await _workflowJson.GetWorkflowJsonAsync(email.WorkflowId, cancellationToken));
        if (filter.IsEmpty)
            return (settings, plan);

        var decision = await FilterAsync(email, filter, cancellationToken);
        _logger.LogInformation(
            "Email {EventKey} for workflow {WorkflowId}: email filter {Result} ({Reason}).",
            email.EventKey,
            email.WorkflowId,
            decision.PickUp ? "passed" : "skipped it",
            decision.Reason);
        return decision.PickUp
            ? (settings, plan with { Reason = $"{plan.Reason}; {decision.Reason}" })
            : (settings, new EmailTicketPlan(false, [], decision.Reason));
    }

    private async Task<EmailFilterDecision> FilterAsync(IncomingEmail email, EmailFilter filter, CancellationToken cancellationToken)
    {
        var facts = ReadFacts(email);
        var words = EmailFilterRules.WordResult(filter, facts);
        if (words == false)
            return EmailFilterRules.Decide(filter, words, new Dictionary<string, double>());

        var questions = EmailFilterRules.Questions(filter, words, facts);
        var scores = questions.Count == 0
            ? new Dictionary<string, double>()
            : await _laya.ScoreAsync(facts.Subject, facts.Body, facts.From, questions, cancellationToken);
        var decision = EmailFilterRules.Decide(filter, words, scores, facts);
        if (!decision.PickUp || !filter.ChecksJunk)
            return decision;
        var junk = await JunkReasonAsync(email, facts, cancellationToken);
        return junk == null ? decision : new EmailFilterDecision(false, junk, null);
    }

    /// <summary>
    /// Why the email is junk, or null. When EZOFIS Decide cannot answer, the email is let through: the check is on by default,
    /// so an outage must not stop every mail workflow.
    /// </summary>
    private async Task<string?> JunkReasonAsync(IncomingEmail email, EmailFacts facts, CancellationToken cancellationToken)
    {
        try
        {
            return EmailFilterRules.JunkReason(
                await _laya.ScoreAsync(facts.Subject, facts.Body, facts.From, EmailFilterRules.JunkQuestions(), cancellationToken));
        }
        catch (InvalidOperationException ex)
        {
            _logger.LogWarning(
                "Email {EventKey} for workflow {WorkflowId}: junk check not available, email let through ({Error}).",
                email.EventKey, email.WorkflowId, ex.Message);
            return null;
        }
    }

    /// <summary>From, To, Subject, plain-text body and attachment names of the email (body empty without an .eml).</summary>
    public static EmailFacts ReadFacts(IncomingEmail email)
    {
        string? to = null;
        string? body = null;
        if (email.Eml is { Length: > 0 })
        {
            try
            {
                using var stream = new MemoryStream(email.Eml);
                var message = MimeMessage.Load(stream);
                to = string.Join(", ", message.To.Mailboxes.Select(m => m.Address));
                body = message.TextBody;
                if (string.IsNullOrWhiteSpace(body) && !string.IsNullOrWhiteSpace(message.HtmlBody))
                    body = HtmlToText(message.HtmlBody);
            }
            catch (Exception ex) when (ex is FormatException or InvalidOperationException)
            {
                // Unreadable .eml: the rules still see from, subject and attachment names.
            }
        }

        var names = email.Attachments
            .Where(a => !a.Info.Inline)
            .Select(a => a.Info.FileName ?? string.Empty)
            .Where(n => n.Length > 0)
            .ToList();
        return new EmailFacts(email.From, to, email.Subject, body, names);
    }

    private static string HtmlToText(string html)
    {
        var text = System.Text.RegularExpressions.Regex.Replace(html, @"<(script|style)[^>]*>[\s\S]*?</\1>", " ", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        text = System.Text.RegularExpressions.Regex.Replace(text, @"<(br|/p|/div|/tr|/li)[^>]*>", "\n", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        text = System.Text.RegularExpressions.Regex.Replace(text, "<[^>]+>", " ");
        return System.Net.WebUtility.HtmlDecode(text);
    }

    /// <summary>The tickets <paramref name="plan"/> starts, as (job key, file name), in queue order.</summary>
    public static IReadOnlyList<(string Key, string File)> PlannedTickets(IncomingEmail email, EmailTicketPlan plan)
    {
        var list = new List<(string, string)>();
        if (plan.StartEmailTicket)
            list.Add((email.EventKey, email.EmlFileName));
        for (var i = 0; i < plan.AttachmentTickets.Count; i++)
        {
            var info = plan.AttachmentTickets[i];
            list.Add((AttachmentEventKey(email.EventKey, info.Id), WorkflowEmailTicketRules.FileNameFor(info, i)));
        }
        return list;
    }

    /// <summary>Queues the ticket jobs of <paramref name="plan"/>. Returns how many were queued.</summary>
    public int Queue(IncomingEmail email, WorkflowEmailSettings settings, EmailTicketPlan plan)
    {
        if (plan.StartEmailTicket)
            QueueEmailTicket(email);

        var isMjb = MjbUsAgent.IsThisWorkflow(email.WorkflowId, email.TenantId);
        for (var i = 0; i < plan.AttachmentTickets.Count; i++)
        {
            var info = plan.AttachmentTickets[i];
            var attachment = email.Attachments.First(a => a.Info.Id == info.Id);
            if (isMjb)
                QueueMjbAttachmentTicket(email, attachment, i);
            else
                QueueAttachmentTicket(email, attachment, i, settings.AttachEmail);
        }

        var queued = (plan.StartEmailTicket ? 1 : 0) + plan.AttachmentTickets.Count;
        _logger.LogInformation(
            "Email {EventKey} for workflow {WorkflowId} ({Source}): {Reason}; {Count} ticket start(s) queued.",
            email.EventKey,
            email.WorkflowId,
            email.Source,
            plan.Reason,
            queued);
        return queued;
    }

    /// <summary>Attachments of a raw .eml, using the same parts the .eml extraction looks at.</summary>
    public static IReadOnlyList<IncomingEmailAttachment> ReadAttachments(byte[] eml)
    {
        MimeMessage message;
        try
        {
            using var stream = new MemoryStream(eml);
            message = MimeMessage.Load(stream);
        }
        catch (FormatException)
        {
            return [];
        }

        var list = new List<IncomingEmailAttachment>();
        foreach (var entity in message.BodyParts)
        {
            if (entity is not MimePart part || part.Content == null)
                continue;
            var named = part.IsAttachment || !string.IsNullOrWhiteSpace(part.FileName);
            var mime = part.ContentType?.MimeType;
            if (!named && mime is not ("application/pdf" or "image/png" or "image/jpeg" or "image/jpg" or "image/tiff"))
                continue;

            using var content = new MemoryStream();
            part.Content.DecodeTo(content);
            var bytes = content.ToArray();
            var disposition = part.ContentDisposition?.Disposition;
            var inline = string.Equals(disposition, ContentDisposition.Inline, StringComparison.OrdinalIgnoreCase)
                || (string.IsNullOrWhiteSpace(disposition) && !string.IsNullOrWhiteSpace(part.ContentId));

            list.Add(new IncomingEmailAttachment(
                new EmailAttachmentInfo(list.Count.ToString(), part.FileName, mime, bytes.Length, inline),
                bytes,
                null));
        }

        return list;
    }

    /// <summary>The sender's address from the .eml (<c>Buyer &lt;buyer@example.com&gt;</c> → <c>buyer@example.com</c>).</summary>
    public static (string? From, string? Subject, string? MessageId) ReadHeaders(byte[] eml)
    {
        try
        {
            using var stream = new MemoryStream(eml);
            var headers = HeaderList.Load(stream);
            return (CleanAddress(headers[HeaderId.From]), headers[HeaderId.Subject], headers[HeaderId.MessageId]);
        }
        catch (FormatException)
        {
            return (null, null, null);
        }
    }

    /// <summary><c>Buyer &lt;buyer@example.com&gt;</c> → <c>buyer@example.com</c>; null when it is not an address.</summary>
    public static string? CleanAddress(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;
        return InternetAddressList.TryParse(value.Trim(), out var list)
            ? list.Mailboxes.FirstOrDefault()?.Address
            : null;
    }

    private void QueueEmailTicket(IncomingEmail email)
    {
        var args = new WatchFoxEnquiryJobArgs(
            EventKey: email.EventKey,
            TenantId: email.TenantId,
            WorkflowId: email.WorkflowId,
            FileName: email.EmlFileName,
            ContentType: "message/rfc822",
            DownloadUrl: email.EmlUrl,
            Content: email.Eml,
            FromEmail: email.From,
            Subject: email.Subject,
            MessageId: email.MessageId,
            ActorUserId: email.ActorUserId,
            Source: email.Source,
            StatusPath: email.StatusPath,
            BlobPath: email.EmlBlobPath,
            ReceivedUnix: email.ReceivedUnix);
        if (args.Content is not { Length: > 0 } && string.IsNullOrWhiteSpace(args.DownloadUrl))
        {
            _logger.LogInformation("Email {EventKey} has no .eml. No ticket started.", email.EventKey);
            return;
        }

        BackgroundJob.Enqueue<RunWatchFoxEnquiryJob>(job => job.Execute(args, null));
    }

    private static void QueueAttachmentTicket(IncomingEmail email, IncomingEmailAttachment attachment, int index, bool attachEmail)
    {
        var args = new WatchFoxEnquiryJobArgs(
            EventKey: AttachmentEventKey(email.EventKey, attachment.Info.Id),
            TenantId: email.TenantId,
            WorkflowId: email.WorkflowId,
            FileName: WorkflowEmailTicketRules.FileNameFor(attachment.Info, index),
            ContentType: attachment.Info.ContentType,
            DownloadUrl: attachment.DownloadUrl,
            Content: attachment.Content,
            FromEmail: email.From,
            Subject: email.Subject,
            MessageId: email.MessageId,
            ActorUserId: email.ActorUserId,
            Source: email.Source,
            ReferenceEml: attachEmail ? email.Eml : null,
            ReferenceEmlUrl: attachEmail && email.Eml is not { Length: > 0 } ? email.EmlUrl : null,
            StatusPath: email.StatusPath,
            BlobPath: attachment.BlobPath,
            ReceivedUnix: email.ReceivedUnix);
        BackgroundJob.Enqueue<RunWatchFoxEnquiryJob>(job => job.Execute(args, null));
    }

    /// <summary>The MJB invoice job, the same job the old WatchFox URL uses for invoice attachments.</summary>
    private static void QueueMjbAttachmentTicket(IncomingEmail email, IncomingEmailAttachment attachment, int index)
    {
        var args = new WatchFoxInvoiceJobArgs(
            EventKey: AttachmentEventKey(email.EventKey, attachment.Info.Id),
            TenantId: email.TenantId,
            WorkflowId: email.WorkflowId,
            FileName: WorkflowEmailTicketRules.FileNameFor(attachment.Info, index),
            ContentType: attachment.Info.ContentType,
            DownloadUrl: attachment.DownloadUrl,
            FromEmail: email.From,
            Subject: email.Subject,
            ReceivedUnix: email.ReceivedUnix,
            MessageId: email.MessageId,
            Content: attachment.Content,
            StatusPath: email.StatusPath);
        BackgroundJob.Enqueue<RunWatchFoxInvoiceJob>(job => job.Execute(args, null));
    }

    /// <summary>One key per attachment. The email part is cut first, so the attachment id always survives.</summary>
    public static string AttachmentEventKey(string eventKey, string attachmentId)
    {
        var suffix = $":a{attachmentId}";
        var room = 160 - suffix.Length;
        return (eventKey.Length <= room ? eventKey : eventKey[..room]) + suffix;
    }
}
