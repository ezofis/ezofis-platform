using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

[ApiController]
[Route("api/email-ingest")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class EmailIngestController : ControllerBase
{
    private readonly IServiceProvider _services;
    private readonly IGmailPushService _gmailPush;
    private readonly IWatchFoxWebhookService _watchFox;

    public EmailIngestController(
        IServiceProvider services,
        IGmailPushService gmailPush,
        IWatchFoxWebhookService watchFox)
    {
        _services = services;
        _gmailPush = gmailPush;
        _watchFox = watchFox;
    }

    /// <summary>
    /// Mailbox actions need the tenant database. The anonymous Gmail push does not,
    /// so this stays lazy and is not opened while Pub/Sub calls /gmail/push.
    /// </summary>
    private IEmailIngestService EmailIngest => _services.GetRequiredService<IEmailIngestService>();

    /// <summary>Tenant of the signed-in user (JWT <c>tid</c> or <c>X-Tenant-Id</c>). Not used by anonymous calls.</summary>
    private Guid? CurrentTenantId => _services.GetRequiredService<ITenantContext>().TenantId;

    private Guid? CurrentUserId => _services.GetRequiredService<ICurrentUserProvider>().GetUserId();

    private IWorkflowEmailWebhookService EmailWebhook => _services.GetRequiredService<IWorkflowEmailWebhookService>();

    private IWorkflowEmailSettingsService EmailSettings => _services.GetRequiredService<IWorkflowEmailSettingsService>();

    private IOutlookPushService OutlookPush => _services.GetRequiredService<IOutlookPushService>();

    /// <summary>Google Pub/Sub push. When mail arrives, poll the linked mailbox and start the workflow.</summary>
    [AllowAnonymous]
    [HttpPost("gmail/push")]
    public async Task<IActionResult> GmailPush([FromQuery] string? token, CancellationToken cancellationToken)
    {
        using var reader = new StreamReader(Request.Body);
        var body = await reader.ReadToEndAsync(cancellationToken);
        var headerToken = Request.Headers["X-Gmail-Push-Token"].FirstOrDefault();
        var pushToken = string.IsNullOrWhiteSpace(token) ? headerToken : token;

        // Pub/Sub waits only a few seconds, then drops the call and cancels the request. Reading the
        // mailbox can take longer, so answer at once and do the work in its own scope. A failed run is
        // picked up by the next alert: unread emails stay unread until they are handled.
        var scopeFactory = _services.GetRequiredService<IServiceScopeFactory>();
        var logger = _services.GetRequiredService<ILogger<EmailIngestController>>();
        _ = Task.Run(async () =>
        {
            using var scope = scopeFactory.CreateScope();
            try
            {
                await scope.ServiceProvider.GetRequiredService<IGmailPushService>()
                    .HandlePushAsync(body, pushToken, CancellationToken.None);
            }
            catch (UnauthorizedAccessException)
            {
                logger.LogWarning("Gmail push rejected: invalid verification token.");
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Gmail push processing failed.");
            }
        });
        return Ok(new { accepted = true });
    }

    /// <summary>
    /// Microsoft Graph change notification for one Outlook mailbox (new email in its inbox). Graph first checks the
    /// URL with <c>?validationToken=</c>, which must be echoed back as plain text.
    /// </summary>
    [AllowAnonymous]
    [HttpPost("outlook/notify/{tenantId:guid}/{mailboxId:guid}")]
    public Task<IActionResult> OutlookNotify(
        Guid tenantId,
        Guid mailboxId,
        [FromQuery] string? token,
        [FromQuery] string? validationToken,
        CancellationToken cancellationToken) =>
        HandleOutlookAsync(tenantId, mailboxId, token, validationToken, lifecycle: false, cancellationToken);

    /// <summary>Microsoft Graph lifecycle notification (renew, removed, missed) for one Outlook mailbox.</summary>
    [AllowAnonymous]
    [HttpPost("outlook/lifecycle/{tenantId:guid}/{mailboxId:guid}")]
    public Task<IActionResult> OutlookLifecycle(
        Guid tenantId,
        Guid mailboxId,
        [FromQuery] string? token,
        [FromQuery] string? validationToken,
        CancellationToken cancellationToken) =>
        HandleOutlookAsync(tenantId, mailboxId, token, validationToken, lifecycle: true, cancellationToken);

    private async Task<IActionResult> HandleOutlookAsync(
        Guid tenantId,
        Guid mailboxId,
        string? token,
        string? validationToken,
        bool lifecycle,
        CancellationToken cancellationToken)
    {
        if (!string.IsNullOrEmpty(validationToken))
            return Content(validationToken, "text/plain");

        using var reader = new StreamReader(Request.Body);
        var body = await reader.ReadToEndAsync(cancellationToken);

        // Graph expects an answer within a few seconds: accept at once and check the mailbox in its own scope.
        var scopeFactory = _services.GetRequiredService<IServiceScopeFactory>();
        var logger = _services.GetRequiredService<ILogger<EmailIngestController>>();
        _ = Task.Run(async () =>
        {
            using var scope = scopeFactory.CreateScope();
            try
            {
                await scope.ServiceProvider.GetRequiredService<IOutlookPushService>()
                    .HandleNotificationAsync(tenantId, mailboxId, body, token, lifecycle, CancellationToken.None);
            }
            catch (UnauthorizedAccessException ex)
            {
                logger.LogWarning("Outlook notification rejected: {Reason}", ex.Message);
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Outlook notification processing failed for mailbox {MailboxId}.", mailboxId);
            }
        });
        return Accepted();
    }

    /// <summary>
    /// WatchFox webhook. Invoice matches queue an MJB ticket.
    /// Enquiries matches, or a multipart <c>.eml</c> file, start workflow
    /// <c>1325cf43-3902-426d-800f-ffde5bbfe0da</c> with that file on
    /// <c>POST /api/workflows/{{id}}/start</c>.
    /// </summary>
    [AllowAnonymous]
    [HttpPost("watchfox")]
    [DisableRequestSizeLimit]
    [RequestFormLimits(MultipartBodyLengthLimit = 104_857_600)]
    public async Task<IActionResult> WatchFox(CancellationToken cancellationToken)
    {
        var signature = Request.Headers["X-WatchFox-Signature"].FirstOrDefault();
        try
        {
            if (Request.HasFormContentType)
            {
                var file = Request.Form.Files.GetFile("file")
                    ?? Request.Form.Files.GetFile("eml")
                    ?? Request.Form.Files.FirstOrDefault();
                if (file == null || file.Length == 0)
                    return BadRequest(new { error = "Enquiry webhook requires the .eml form file." });

                await using var ms = new MemoryStream();
                await file.CopyToAsync(ms, cancellationToken);
                var payload = Request.Form["payload"].FirstOrDefault();
                await _watchFox.AcceptEnquiryFileAsync(
                    ms.ToArray(),
                    file.FileName,
                    file.ContentType,
                    signature,
                    payload,
                    cancellationToken);
            }
            else
            {
                using var reader = new StreamReader(Request.Body);
                var body = await reader.ReadToEndAsync(cancellationToken);
                await _watchFox.AcceptAsync(body, signature, cancellationToken);
            }

            return Ok(new { accepted = true });
        }
        catch (UnauthorizedAccessException)
        {
            return Unauthorized();
        }
        catch (InvalidOperationException ex)
        {
            return StatusCode(StatusCodes.Status500InternalServerError, new { error = ex.Message });
        }
    }

    /// <summary>
    /// One UI call. Open the returned <c>url</c>. After Office 365 sign-in the API creates the
    /// enquiry watch and sends the browser to <c>redirectUrl</c> with <c>connectionId</c> and <c>watchId</c>.
    /// Branding defaults come from host WatchFox settings; optional body fields override them for this link.
    /// </summary>
    /// <remarks>
    /// <c>provider</c> is <c>outlook</c> (default) or <c>gmail</c>. <c>types</c> are the WatchFox
    /// types to catch (default <c>["enquiry"]</c>). The watch posts to
    /// <c>/api/email-ingest/webhook/{tenantId}/{workflowId}</c>.
    /// </remarks>
    [HttpPost("watchfox/connect")]
    public async Task<IActionResult> ConnectMailbox(
        [FromBody] WatchFoxConnectRequest request,
        CancellationToken cancellationToken)
    {
        var tenantId = CurrentTenantId ?? request.TenantId;
        if (request.TenantId != Guid.Empty && request.TenantId != tenantId)
            return BadRequest(new { error = "tenantId does not match the signed-in tenant." });

        try
        {
            var branding = new WatchFoxConnectBranding(
                request.AppName,
                request.LogoUrl,
                request.AccentColor,
                request.SupportEmail,
                request.HidePoweredBy);
            var link = await _watchFox.CreateConnectLinkAsync(
                new WatchFoxConnectRequestArgs(
                    tenantId,
                    request.WorkflowId,
                    request.Provider,
                    request.Types,
                    request.RedirectUrl,
                    CurrentUserId,
                    branding),
                cancellationToken);
            return Ok(link);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>WatchFox browser return (Outlook or Gmail). Creates the watch, then opens the UI page.</summary>
    [AllowAnonymous]
    [HttpGet("watchfox/connected")]
    public async Task<IActionResult> MailboxConnected(
        [FromQuery] string? status,
        [FromQuery(Name = "connection_id")] string? connectionId,
        [FromQuery] string? email,
        [FromQuery] string? state,
        [FromQuery(Name = "r")] string? returnUrl,
        CancellationToken cancellationToken)
    {
        var back = await _watchFox.CompleteConnectAsync(status, connectionId, email, state, returnUrl, cancellationToken);
        return Redirect(back);
    }

    /// <summary>
    /// Per-workflow email webhook. Every workflow has its own URL in this format, and the email
    /// starts <paramref name="workflowId"/> with its .eml. Two ways in:
    /// WatchFox (signed with <c>X-WatchFox-Signature</c>), or a client's own tool with the workflow's
    /// key in <c>X-Webhook-Key</c>, sending the .eml as multipart <c>file</c>, a <c>message/rfc822</c>
    /// body, or JSON <c>{ "eml_base64": "…" }</c>.
    /// </summary>
    [AllowAnonymous]
    [HttpPost("webhook/{tenantId:guid}/{workflowId:guid}")]
    [RequestSizeLimit(40_000_000)]
    [RequestFormLimits(MultipartBodyLengthLimit = 40_000_000)]
    public async Task<IActionResult> WorkflowWebhook(
        Guid tenantId,
        Guid workflowId,
        CancellationToken cancellationToken)
    {
        var signature = Request.Headers["X-WatchFox-Signature"].FirstOrDefault();
        try
        {
            if (!string.IsNullOrWhiteSpace(signature))
            {
                using var reader = new StreamReader(Request.Body);
                var body = await reader.ReadToEndAsync(cancellationToken);
                await _watchFox.AcceptForWorkflowAsync(body, signature, tenantId, workflowId, cancellationToken);
                return Ok(new { accepted = true });
            }

            var key = Request.Headers["X-Webhook-Key"].FirstOrDefault();
            string? json = null;
            byte[]? file = null;
            string? fileName = null;
            if (Request.HasFormContentType)
            {
                // An empty form still goes to the service, so the key is checked before the body.
                var form = await Request.ReadFormAsync(cancellationToken);
                var upload = form.Files.GetFile("file") ?? form.Files.GetFile("eml") ?? form.Files.FirstOrDefault();
                if (upload is { Length: > 0 })
                {
                    await using var ms = new MemoryStream();
                    await upload.CopyToAsync(ms, cancellationToken);
                    file = ms.ToArray();
                    fileName = upload.FileName;
                }
            }
            else if (Request.ContentType?.Contains("rfc822", StringComparison.OrdinalIgnoreCase) == true)
            {
                await using var ms = new MemoryStream();
                await Request.Body.CopyToAsync(ms, cancellationToken);
                file = ms.ToArray();
            }
            else
            {
                using var reader = new StreamReader(Request.Body);
                json = await reader.ReadToEndAsync(cancellationToken);
            }

            await EmailWebhook.AcceptAsync(tenantId, workflowId, key, json, file, fileName, cancellationToken);
            return Ok(new { accepted = true });
        }
        catch (UnauthorizedAccessException)
        {
            return Unauthorized();
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>The workflow's webhook URL and whether a key is set (the key itself is never shown again).</summary>
    [HttpGet("webhook/workflows/{workflowId:guid}")]
    public Task<IActionResult> WorkflowWebhookInfo(Guid workflowId, CancellationToken cancellationToken) =>
        RunForTenant(tenantId => EmailWebhook.GetAsync(tenantId, workflowId, cancellationToken));

    /// <summary>Creates or replaces the workflow's webhook key. The response has the key once.</summary>
    [HttpPost("webhook/workflows/{workflowId:guid}/key")]
    public Task<IActionResult> CreateWorkflowWebhookKey(Guid workflowId, CancellationToken cancellationToken) =>
        RunForTenant(tenantId => EmailWebhook.CreateKeyAsync(tenantId, workflowId, CurrentUserId, cancellationToken));

    /// <summary>
    /// How an email reaching this workflow turns into tickets (per email or per attachment).
    /// Defaults when nothing is saved: MJB per attachment, other workflows per email.
    /// </summary>
    [HttpGet("workflows/{workflowId:guid}/email-settings")]
    public Task<IActionResult> WorkflowEmailSettings(Guid workflowId, CancellationToken cancellationToken) =>
        RunForTenant(tenantId => EmailSettings.GetAsync(tenantId, workflowId, cancellationToken));

    /// <summary>Saves the workflow's email ticket settings. Fields left out keep their current value.</summary>
    [HttpPut("workflows/{workflowId:guid}/email-settings")]
    public Task<IActionResult> SaveWorkflowEmailSettings(
        Guid workflowId,
        [FromBody] WorkflowEmailSettingsInput request,
        CancellationToken cancellationToken) =>
        RunForTenant(tenantId => EmailSettings.SaveAsync(tenantId, workflowId, request, CurrentUserId, cancellationToken));

    /// <summary>Turns the workflow's webhook key off.</summary>
    [HttpDelete("webhook/workflows/{workflowId:guid}/key")]
    public Task<IActionResult> DisableWorkflowWebhookKey(Guid workflowId, CancellationToken cancellationToken) =>
        RunForTenant(tenantId => EmailWebhook.DisableAsync(tenantId, workflowId, CurrentUserId, cancellationToken));

    /// <summary>Types for the "what to catch" picker: WatchFox presets plus the account's custom types.</summary>
    [HttpGet("watchfox/types")]
    public async Task<IActionResult> WatchFoxTypes(CancellationToken cancellationToken) =>
        Ok(await _watchFox.GetTypesAsync(cancellationToken));

    /// <summary>This workflow's webhook URL and the mailboxes watching it.</summary>
    [HttpGet("watchfox/workflows/{workflowId:guid}/watches")]
    public Task<IActionResult> WorkflowWatches(Guid workflowId, CancellationToken cancellationToken) =>
        RunForTenant(tenantId => _watchFox.ListWorkflowWatchesAsync(tenantId, workflowId, cancellationToken));

    /// <summary>Change the types a saved watch catches.</summary>
    [HttpPatch("watchfox/watches/{id:guid}")]
    public Task<IActionResult> UpdateWatch(
        Guid id,
        [FromBody] WatchFoxUpdateWatchRequest request,
        CancellationToken cancellationToken) =>
        RunForTenant(tenantId => _watchFox.UpdateWatchTypesAsync(tenantId, id, request.Types, CurrentUserId, cancellationToken));

    [HttpPost("watchfox/watches/{id:guid}/pause")]
    public Task<IActionResult> PauseWatch(Guid id, CancellationToken cancellationToken) =>
        RunForTenant(tenantId => _watchFox.PauseWatchAsync(tenantId, id, CurrentUserId, cancellationToken));

    [HttpPost("watchfox/watches/{id:guid}/resume")]
    public Task<IActionResult> ResumeWatch(
        Guid id,
        [FromBody] WatchFoxResumeWatchRequest? request,
        CancellationToken cancellationToken) =>
        RunForTenant(tenantId => _watchFox.ResumeWatchAsync(tenantId, id, request?.CatchUp ?? false, CurrentUserId, cancellationToken));

    /// <summary>Sign-in link for a mailbox that needs attention.</summary>
    [HttpPost("watchfox/watches/{id:guid}/reconnect")]
    public Task<IActionResult> ReconnectWatch(
        Guid id,
        [FromBody] WatchFoxReconnectRequest? request,
        CancellationToken cancellationToken) =>
        RunForTenant(tenantId => _watchFox.CreateReconnectLinkAsync(tenantId, id, request?.RedirectUrl, cancellationToken));

    [HttpDelete("watchfox/watches/{id:guid}")]
    public Task<IActionResult> DeleteWatch(Guid id, CancellationToken cancellationToken) =>
        RunForTenant(async tenantId =>
        {
            await _watchFox.DeleteWatchAsync(tenantId, id, CurrentUserId, cancellationToken);
            return new { deleted = true };
        });

    private async Task<IActionResult> RunForTenant<T>(Func<Guid, Task<T>> action)
    {
        if (CurrentTenantId is not { } tenantId || tenantId == Guid.Empty)
            return BadRequest(new { error = "Tenant is required." });
        try
        {
            return Ok(await action(tenantId));
        }
        catch (KeyNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// After Office 365 sign-in, start the Enquiries watch for <c>connectionId</c> (<c>cn_...</c>).
    /// The connect button does this itself. This remains for a direct call.
    /// </summary>
    [HttpPost("watchfox/watches")]
    public async Task<IActionResult> StartEnquiryWatch(
        [FromBody] WatchFoxStartWatchRequest request,
        CancellationToken cancellationToken)
    {
        try
        {
            var watch = await _watchFox.CreateEnquiryWatchAsync(
                request.ConnectionId,
                request.TenantId,
                request.WorkflowId,
                cancellationToken);
            return Ok(watch);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Mail Connect: after the user signed in with Gmail (or Outlook), link that mailbox to the
    /// workflow for Email Intake (whole emails as .eml) and, for Gmail, start the new-mail watch.
    /// Calling it again for the same mailbox and workflow just turns it back on.
    /// </summary>
    /// <summary>
    /// Signs in to an IMAP mailbox and saves it as a connection. The builder then links it with
    /// <c>POST intake/mailboxes</c>, like a Gmail or Microsoft 365 one.
    /// </summary>
    [HttpPost("intake/imap")]
    public async Task<IActionResult> ConnectImapMailbox(
        [FromBody] ImapConnectRequest request,
        CancellationToken cancellationToken)
    {
        var email = request.Email?.Trim() ?? string.Empty;
        var host = request.Host?.Trim() ?? string.Empty;
        var username = string.IsNullOrWhiteSpace(request.Username) ? email : request.Username.Trim();
        if (CurrentTenantId is not { } tenantId || tenantId == Guid.Empty)
            return BadRequest(new { error = "Tenant is required." });
        if (!email.Contains('@') || host.Length == 0 || string.IsNullOrEmpty(request.Password))
            return BadRequest(new { error = "Email, password and IMAP server are required." });

        try
        {
            var connectorId = await _services.GetRequiredService<IConnectorOAuthService>()
                .ConnectImapAsync(
                    email, username, request.Password, host, request.Port ?? 993, request.ForSelf ?? false, cancellationToken);
            return Ok(new { connectorId, email });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [HttpPost("intake/mailboxes")]
    public async Task<IActionResult> ConnectIntakeMailbox(
        [FromBody] EmailIntakeConnectRequest request,
        CancellationToken cancellationToken)
    {
        if (CurrentTenantId is not { } tenantId || tenantId == Guid.Empty)
            return BadRequest(new { error = "Tenant is required." });
        if (request.ConnectorId == Guid.Empty || request.WorkflowId == Guid.Empty)
            return BadRequest(new { error = "connectorId and workflowId are required." });

        try
        {
            // A disconnected (revoked or deleted) mailbox is not linked again: the builder's Save and the node can still
            // hold its id, and linking it would bring back a mailbox the user removed, shown as Live while it cannot
            // read mail. A new sign-in makes the connection Connected again, so "Add mailbox" still works.
            var requested = await _services.GetRequiredService<IConnectorService>()
                .GetByIdAsync(request.ConnectorId, cancellationToken);
            if (requested == null
                || requested.IsDeleted
                || string.Equals(requested.OAuthStatus, "Revoked", StringComparison.OrdinalIgnoreCase))
            {
                return Conflict(new { error = "This mailbox is disconnected. Add it again to read its mail." });
            }

            var mailboxes = await EmailIngest.ListMailboxesAsync(cancellationToken);
            if (UserMailbox.IsPrivate(requested.ConfigJson))
            {
                if (requested.CreatedBy != CurrentUserId)
                    return NotFound();
                var json = await _services.GetRequiredService<IWorkflowJsonStorageService>()
                    .GetWorkflowJsonAsync(request.WorkflowId, cancellationToken);
                if (!UserMailbox.Allows(json, requested.CreatedBy))
                    return StatusCode(StatusCodes.Status403Forbidden, new { error = "This workflow does not let you connect your mailbox." });

                // Linking merges copies of one address, so a user's sign-in must not replace someone else's link.
                var address = requested.ExternalAccountEmail?.Trim();
                if (!string.IsNullOrEmpty(address)
                    && mailboxes.Any(m => m.WorkflowId == request.WorkflowId
                        && m.ConnectorId != request.ConnectorId
                        && string.Equals(m.ExternalAccountEmail?.Trim(), address, StringComparison.OrdinalIgnoreCase)))
                {
                    return Conflict(new { error = "This mailbox is already watched by this workflow." });
                }
            }
            var existing = mailboxes
                .FirstOrDefault(m => m.ConnectorId == request.ConnectorId && m.WorkflowId == request.WorkflowId);
            if (existing == null)
            {
                // The same address already on this workflow (a new sign-in of a mailbox it has, for example the AP
                // setup's default): update that mailbox to the new sign-in rather than adding a row and removing the
                // old one, so the mailbox stays and two calls at once don't both add and remove rows.
                var connector = await _services.GetRequiredService<IConnectorService>()
                    .GetByIdAsync(request.ConnectorId, cancellationToken);
                var email = connector?.ExternalAccountEmail?.Trim();
                if (!string.IsNullOrEmpty(email))
                {
                    existing = mailboxes
                        .Where(m => m.WorkflowId == request.WorkflowId
                            && EmailIngestMasterSources.IsEmailIntake(m.MasterSource)
                            && string.Equals(m.ConnectorProviderCode, connector!.ProviderCode, StringComparison.OrdinalIgnoreCase)
                            && string.Equals(m.ExternalAccountEmail?.Trim(), email, StringComparison.OrdinalIgnoreCase))
                        .OrderBy(m => m.CreatedAtUtc)
                        .FirstOrDefault();
                }
            }
            // The same mailbox linked the older way (invoice intake, saved by the AP setup or the builder's Save before
            // they used Email intake) is switched to Email intake, so it shows under Connected mailboxes. Its PO master
            // form / connector stay on the mailbox.
            var upsert = new EmailIngestMailboxUpsertRequest(
                request.ConnectorId,
                request.WorkflowId,
                IsEnabled: true,
                PollIntervalMinutes: 0,
                MasterSource: EmailIngestMasterSources.EmailIntake,
                MasterFormId: existing?.MasterFormId,
                MasterConnectorId: existing?.MasterConnectorId);
            var mailbox = existing == null
                ? await EmailIngest.CreateMailboxAsync(upsert, cancellationToken)
                : await EmailIngest.UpdateMailboxAsync(existing.Id, upsert, cancellationToken) ?? existing;

            // Signing in again with an address this workflow already has: the mailbox already there stays (for
            // example the AP setup's default) and moves to the new connection, so the list shows each address once
            // and every email is read once for this workflow. It goes only when the user disconnects it.
            mailbox = await RemoveOlderCopiesAsync(tenantId, mailbox, request.ConnectorId, cancellationToken);

            DateTime? pushExpirationUtc = null;
            var pushEnabled = false;
            string? pushError = null;
            try
            {
                if (string.Equals(mailbox.ConnectorProviderCode, "GMAIL", StringComparison.OrdinalIgnoreCase))
                {
                    var push = await _gmailPush.EnableAsync(request.ConnectorId, cancellationToken);
                    pushEnabled = true;
                    pushExpirationUtc = push.ExpirationUtc;
                }
                else if (string.Equals(mailbox.ConnectorProviderCode, "OUTLOOK", StringComparison.OrdinalIgnoreCase))
                {
                    var push = await OutlookPush.EnsureAsync(tenantId, mailbox.Id, request.ConnectorId, cancellationToken);
                    pushEnabled = true;
                    pushExpirationUtc = push.ExpirationUtc;
                }
            }
            catch (InvalidOperationException ex)
            {
                // The mailbox is saved; the page shows that new-mail alerts are not on yet.
                pushError = ex.Message;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // For example a database timeout: still saved, and Connect again turns the alerts on later.
                pushError = "New-mail alerts could not be turned on right now. Please use Connect again in a minute.";
                _services.GetRequiredService<ILogger<EmailIngestController>>()
                    .LogWarning(ex, "Email intake: turning on new-mail alerts failed for mailbox {MailboxId}", mailbox.Id);
            }

            // Kept on the mailbox, so its card says it needs attention until alerts are on (a later Connect clears it).
            if (mailbox.ConnectorProviderCode is { } code
                && (code.Equals("GMAIL", StringComparison.OrdinalIgnoreCase) || code.Equals("OUTLOOK", StringComparison.OrdinalIgnoreCase)))
            {
                var mailboxError = pushEnabled ? null : $"New-mail alerts are off: {pushError}";
                await EmailIngest.SetMailboxErrorAsync(mailbox.Id, mailboxError, cancellationToken);
                mailbox = mailbox with { LastError = mailboxError };
            }

            return Ok(new
            {
                mailbox,
                pushEnabled,
                pushExpirationUtc,
                pushError,
            });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// A user's own mailbox is shown to (and removable by) its owner, and to administrators so they can stop it.
    /// Other mailboxes are unchanged.
    /// </summary>
    private async Task<IReadOnlyList<EmailIngestMailboxDto>> VisibleMailboxesAsync(
        IReadOnlyList<EmailIngestMailboxDto> items,
        CancellationToken cancellationToken)
    {
        if (items.Count == 0
            || (await _services.GetRequiredService<IAuthorizationService>()
                .AuthorizeAsync(User, AuthorizationPolicies.Admin)).Succeeded)
        {
            return items;
        }

        var connectors = _services.GetRequiredService<IConnectorService>();
        var visible = new List<EmailIngestMailboxDto>();
        foreach (var item in items)
        {
            var connector = await connectors.GetByIdAsync(item.ConnectorId, cancellationToken);
            if (connector == null || !UserMailbox.IsPrivate(connector.ConfigJson) || connector.CreatedBy == CurrentUserId)
                visible.Add(item);
        }

        return visible;
    }

    /// <summary>
    /// Keeps one Email Intake mailbox per provider and address on this workflow: the first one stays and takes
    /// <paramref name="connectorId"/> (the new sign-in), and <paramref name="latest"/> and other copies go.
    /// Returns the mailbox that stays. Other workflows that use the same address are not touched.
    /// </summary>
    private async Task<EmailIngestMailboxDto> RemoveOlderCopiesAsync(
        Guid tenantId,
        EmailIngestMailboxDto latest,
        Guid connectorId,
        CancellationToken cancellationToken)
    {
        var email = latest.ExternalAccountEmail?.Trim();
        if (string.IsNullOrEmpty(email))
            return latest;

        var sameAddress = (await EmailIngest.ListMailboxesAsync(cancellationToken))
            .Where(m => m.Id != latest.Id
                && m.WorkflowId == latest.WorkflowId
                && EmailIngestMasterSources.IsEmailIntake(m.MasterSource)
                && string.Equals(m.ConnectorProviderCode, latest.ConnectorProviderCode, StringComparison.OrdinalIgnoreCase)
                && string.Equals(m.ExternalAccountEmail?.Trim(), email, StringComparison.OrdinalIgnoreCase))
            .OrderBy(m => m.CreatedAtUtc)
            .ToList();

        // The first mailbox with this address stays and takes the new connection; the new row and any other
        // copies go.
        var kept = latest;
        var copies = new List<EmailIngestMailboxDto>();
        if (sameAddress.Count > 0)
        {
            var first = sameAddress[0];
            kept = await EmailIngest.UpdateMailboxAsync(
                    first.Id,
                    new EmailIngestMailboxUpsertRequest(
                        connectorId,
                        first.WorkflowId,
                        IsEnabled: true,
                        first.PollIntervalMinutes,
                        first.QueryFilter,
                        EmailIngestMasterSources.EmailIntake,
                        first.MasterFormId,
                        first.MasterConnectorId,
                        first.AttachmentExtensions),
                    cancellationToken)
                ?? first;
            copies.AddRange(sameAddress.Skip(1));
            copies.Add(latest);
        }

        foreach (var copy in copies)
        {
            try
            {
                if (string.Equals(copy.ConnectorProviderCode, "OUTLOOK", StringComparison.OrdinalIgnoreCase))
                    await OutlookPush.DeleteAsync(tenantId, copy.Id, copy.ConnectorId, cancellationToken);
                await EmailIngest.DeleteMailboxAsync(copy.Id, cancellationToken);
            }
            catch (InvalidOperationException)
            {
                // A copy that can't be removed now stays; the new connection still works.
            }
        }

        // The same address linked the older way (invoice intake) through another connection: switch it off, or every
        // email would start tickets twice in this workflow. It is kept (not deleted) with its PO master settings.
        var olderLinks = (await EmailIngest.ListMailboxesAsync(cancellationToken))
            .Where(m => m.Id != kept.Id
                && m.WorkflowId == kept.WorkflowId
                && m.IsEnabled
                && !EmailIngestMasterSources.IsEmailIntake(m.MasterSource)
                && string.Equals(m.ExternalAccountEmail?.Trim(), email, StringComparison.OrdinalIgnoreCase))
            .ToList();

        foreach (var old in olderLinks)
        {
            try
            {
                await EmailIngest.UpdateMailboxAsync(
                    old.Id,
                    new EmailIngestMailboxUpsertRequest(
                        old.ConnectorId,
                        old.WorkflowId,
                        IsEnabled: false,
                        old.PollIntervalMinutes,
                        old.QueryFilter,
                        old.MasterSource,
                        old.MasterFormId,
                        old.MasterConnectorId,
                        old.AttachmentExtensions),
                    cancellationToken);
            }
            catch (InvalidOperationException)
            {
                // Left on if it can't be changed now; the new connection still works.
            }
        }

        return kept;
    }

    private IEmailIntakeActivityService ActivityReport => _services.GetRequiredService<IEmailIntakeActivityService>();

    /// <summary>This request's tenant database, used to look up the request numbers of the tickets.</summary>
    private string? TenantConnectionString =>
        _services.GetService<SaaSApp.MultiTenancy.ITenantConnectionProvider>()?.ConnectionString;

    /// <summary>
    /// Admin report: what happened to each email that reached this workflow between <paramref name="fromUtc"/> and
    /// <paramref name="toUtc"/> (at most 31 days), read from the status file next to each email.
    /// </summary>
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [HttpGet("workflows/{workflowId:guid}/activity")]
    [ProducesResponseType(typeof(IReadOnlyList<EmailIntakeActivityItem>), StatusCodes.Status200OK)]
    public Task<IActionResult> EmailActivity(
        Guid workflowId,
        [FromQuery] DateTime fromUtc,
        [FromQuery] DateTime toUtc,
        CancellationToken cancellationToken) =>
        RunForTenant(tenantId => ActivityReport.ListAsync(
            tenantId,
            workflowId,
            DateTime.SpecifyKind(fromUtc.ToUniversalTime(), DateTimeKind.Utc),
            DateTime.SpecifyKind(toUtc.ToUniversalTime(), DateTimeKind.Utc),
            TenantConnectionString,
            cancellationToken));

    /// <summary>
    /// Admin report (Settings › Email intake log): every workflow, or one when <paramref name="workflowId"/> is
    /// given, between <paramref name="fromUtc"/> and <paramref name="toUtc"/> (at most 31 days).
    /// </summary>
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [HttpGet("activity")]
    [ProducesResponseType(typeof(IReadOnlyList<EmailIntakeActivityItem>), StatusCodes.Status200OK)]
    public Task<IActionResult> EmailActivityAll(
        [FromQuery] DateTime fromUtc,
        [FromQuery] DateTime toUtc,
        [FromQuery] Guid? workflowId,
        CancellationToken cancellationToken) =>
        RunForTenant(tenantId => ActivityReport.ListAsync(
            tenantId,
            workflowId is { } id && id != Guid.Empty ? id : null,
            DateTime.SpecifyKind(fromUtc.ToUniversalTime(), DateTimeKind.Utc),
            DateTime.SpecifyKind(toUtc.ToUniversalTime(), DateTimeKind.Utc),
            TenantConnectionString,
            cancellationToken));

    /// <summary>Admin report: the full status file of one email.</summary>
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [HttpGet("workflows/{workflowId:guid}/activity/detail")]
    public async Task<IActionResult> EmailActivityDetail(
        Guid workflowId,
        [FromQuery] string folder,
        CancellationToken cancellationToken)
    {
        if (CurrentTenantId is not { } tenantId || tenantId == Guid.Empty)
            return BadRequest(new { error = "Tenant is required." });
        try
        {
            var json = await ActivityReport.GetDetailJsonAsync(tenantId, workflowId, folder, cancellationToken);
            return json == null ? NotFound(new { error = "This email's record was not found." }) : Content(json, "application/json");
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Admin report: download the original email (.eml).</summary>
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [HttpGet("workflows/{workflowId:guid}/activity/eml")]
    public async Task<IActionResult> EmailActivityEml(
        Guid workflowId,
        [FromQuery] string folder,
        CancellationToken cancellationToken)
    {
        if (CurrentTenantId is not { } tenantId || tenantId == Guid.Empty)
            return BadRequest(new { error = "Tenant is required." });
        try
        {
            var bytes = await ActivityReport.GetEmlAsync(tenantId, workflowId, folder, cancellationToken);
            return bytes == null
                ? NotFound(new { error = "The email file was not found." })
                : File(bytes, "message/rfc822", "email.eml");
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Admin report: Reprocess a failed email. Starts its tickets again from the saved .eml; tickets that were
    /// already created are kept.
    /// </summary>
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [HttpPost("workflows/{workflowId:guid}/activity/reprocess")]
    public Task<IActionResult> ReprocessEmail(
        Guid workflowId,
        [FromQuery] string folder,
        CancellationToken cancellationToken) =>
        RunForTenant(async tenantId => new
        {
            queued = await _services.GetRequiredService<SaaSApp.Workflow.Infrastructure.Services.EmailIntakeEmlService>()
                .ReprocessAsync(tenantId, workflowId, folder, CurrentUserId, cancellationToken)
        });

    /// <summary>Request body of <see cref="TuneEmailCategory"/>.</summary>
    public sealed record TuneEmailCategoryRequest(string? Label, string? Description);

    /// <summary>
    /// Prepares a custom email category for the Gmail / Outlook step (about half a minute): sample emails are written and
    /// scored, and the best question, threshold and exclusions are returned. Nothing is saved; the step saves the result.
    /// </summary>
    [HttpPost("categories/tune")]
    public async Task<IActionResult> TuneEmailCategory([FromBody] TuneEmailCategoryRequest body, CancellationToken cancellationToken)
    {
        var label = (body?.Label ?? string.Empty).Trim();
        var description = (body?.Description ?? string.Empty).Trim();
        if (label.Length is 0 or > 60 || description.Length is < 10 or > 500)
            return BadRequest(new { error = "Give the category a name (up to 60 characters) and describe it in a sentence (10 to 500 characters)." });

        var tenant = _services.GetRequiredService<ITenantContext>().TenantId;
        var classifier = _services.GetRequiredService<SaaSApp.Workflow.Infrastructure.Services.ILayaEmailClassifier>();
        try
        {
            var result = await classifier.TuneCategoryAsync(label, description, tenant, cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Email Intake mailboxes (Mail Connect), optionally for one workflow.</summary>
    [HttpGet("intake/mailboxes")]
    [ProducesResponseType(typeof(IReadOnlyList<EmailIngestMailboxDto>), StatusCodes.Status200OK)]
    public async Task<IActionResult> ListIntakeMailboxes(
        [FromQuery] Guid? workflowId,
        CancellationToken cancellationToken)
    {
        var items = (await EmailIngest.ListMailboxesAsync(cancellationToken))
            .Where(m => EmailIngestMasterSources.IsEmailIntake(m.MasterSource)
                && (workflowId is not { } id || m.WorkflowId == id))
            .ToList();
        return Ok(await VisibleMailboxesAsync(items, cancellationToken));
    }

    /// <summary>The mailboxes the signed-in user connected for themselves on this workflow.</summary>
    [HttpGet("intake/mailboxes/mine")]
    [ProducesResponseType(typeof(IReadOnlyList<EmailIngestMailboxDto>), StatusCodes.Status200OK)]
    public async Task<IActionResult> ListMyMailboxes(
        [FromQuery] Guid workflowId,
        CancellationToken cancellationToken)
    {
        var connectors = _services.GetRequiredService<IConnectorService>();
        var mine = new List<EmailIngestMailboxDto>();
        foreach (var item in (await EmailIngest.ListMailboxesAsync(cancellationToken))
            .Where(m => m.WorkflowId == workflowId && EmailIngestMasterSources.IsEmailIntake(m.MasterSource)))
        {
            var connector = await connectors.GetByIdAsync(item.ConnectorId, cancellationToken);
            if (connector != null && UserMailbox.IsPrivate(connector.ConfigJson) && connector.CreatedBy == CurrentUserId)
                mine.Add(item);
        }

        return Ok(mine);
    }

    [HttpGet("mailboxes")]
    [ProducesResponseType(typeof(IReadOnlyList<EmailIngestMailboxDto>), StatusCodes.Status200OK)]
    public async Task<IActionResult> List(CancellationToken cancellationToken)
    {
        var items = await EmailIngest.ListMailboxesAsync(cancellationToken);
        return Ok(await VisibleMailboxesAsync(items, cancellationToken));
    }

    [HttpGet("mailboxes/{id:guid}")]
    [ProducesResponseType(typeof(EmailIngestMailboxDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Get(Guid id, CancellationToken cancellationToken)
    {
        var item = await EmailIngest.GetMailboxAsync(id, cancellationToken);
        return item == null || (await VisibleMailboxesAsync([item], cancellationToken)).Count == 0
            ? NotFound()
            : Ok(item);
    }

    [HttpPost("mailboxes")]
    [ProducesResponseType(typeof(EmailIngestMailboxDto), StatusCodes.Status201Created)]
    public async Task<IActionResult> Create([FromBody] EmailIngestMailboxUpsertRequest request, CancellationToken cancellationToken)
    {
        // A user's own mailbox is linked only by them, through intake/mailboxes.
        var requested = await _services.GetRequiredService<IConnectorService>()
            .GetByIdAsync(request.ConnectorId, cancellationToken);
        if (requested != null && UserMailbox.IsPrivate(requested.ConfigJson))
            return NotFound();

        try
        {
            var created = await EmailIngest.CreateMailboxAsync(request, cancellationToken);
            return CreatedAtAction(nameof(Get), new { id = created.Id }, created);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [HttpPut("mailboxes/{id:guid}")]
    [ProducesResponseType(typeof(EmailIngestMailboxDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Update(Guid id, [FromBody] EmailIngestMailboxUpsertRequest request, CancellationToken cancellationToken)
    {
        try
        {
            var updated = await EmailIngest.UpdateMailboxAsync(id, request, cancellationToken);
            return updated == null ? NotFound() : Ok(updated);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [HttpDelete("mailboxes/{id:guid}")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken cancellationToken)
    {
        // Outlook: each mailbox has its own Graph subscription, so removing it never affects other workflows.
        var existing = await EmailIngest.GetMailboxAsync(id, cancellationToken);
        if (existing != null && (await VisibleMailboxesAsync([existing], cancellationToken)).Count == 0)
            return NotFound();
        if (existing != null
            && CurrentTenantId is { } tenantId
            && string.Equals(existing.ConnectorProviderCode, "OUTLOOK", StringComparison.OrdinalIgnoreCase)
            && EmailIngestMasterSources.IsEmailIntake(existing.MasterSource))
        {
            await OutlookPush.DeleteAsync(tenantId, existing.Id, existing.ConnectorId, cancellationToken);
        }

        var ok = await EmailIngest.DeleteMailboxAsync(id, cancellationToken);
        return ok ? NoContent() : NotFound();
    }

    /// <summary>Manual poll for one mailbox (Swagger / UI "Poll now").</summary>
    [HttpPost("mailboxes/{id:guid}/poll")]
    [ProducesResponseType(typeof(EmailIngestPollResultDto), StatusCodes.Status200OK)]
    public async Task<IActionResult> Poll(Guid id, CancellationToken cancellationToken)
    {
        try
        {
            var result = await EmailIngest.PollMailboxAsync(id, cancellationToken);
            return Ok(result);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }
}

public sealed record WatchFoxConnectRequest(
    Guid TenantId,
    Guid WorkflowId,
    string? RedirectUrl = null,
    string? AppName = null,
    string? LogoUrl = null,
    string? AccentColor = null,
    string? SupportEmail = null,
    bool? HidePoweredBy = null,
    string? Provider = null,
    IReadOnlyList<string>? Types = null);

public sealed record WatchFoxUpdateWatchRequest(IReadOnlyList<string>? Types);

public sealed record WatchFoxResumeWatchRequest(bool CatchUp = false);

public sealed record WatchFoxReconnectRequest(string? RedirectUrl = null);

public sealed record WatchFoxStartWatchRequest(string ConnectionId, Guid TenantId, Guid WorkflowId);

public sealed record EmailIntakeConnectRequest(Guid ConnectorId, Guid WorkflowId);

public sealed record ImapConnectRequest(string? Email, string? Password, string? Host, int? Port = 993, string? Username = null, bool? ForSelf = null);
