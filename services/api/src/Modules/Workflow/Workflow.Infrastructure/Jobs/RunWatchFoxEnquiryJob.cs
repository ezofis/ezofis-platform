using System.Net.Http.Headers;
using System.Text.Json;
using Hangfire;
using Hangfire.Server;
using MediatR;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.Commands.StartWorkflow;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Jobs;

public sealed class RunWatchFoxEnquiryJob
{
    private readonly IServiceScopeFactory _scopes;
    private readonly ITenantConnectionStringResolver _connectionStrings;
    private readonly IHttpClientFactory _http;
    private readonly IOptions<WatchFoxOptions> _options;
    private readonly IConfiguration _configuration;
    private readonly EmailIntakeStatusStore _status;
    private readonly ILogger<RunWatchFoxEnquiryJob> _logger;

    public RunWatchFoxEnquiryJob(
        IServiceScopeFactory scopes,
        ITenantConnectionStringResolver connectionStrings,
        IHttpClientFactory http,
        IOptions<WatchFoxOptions> options,
        IConfiguration configuration,
        EmailIntakeStatusStore status,
        ILogger<RunWatchFoxEnquiryJob> logger)
    {
        _status = status;
        _scopes = scopes;
        _connectionStrings = connectionStrings;
        _http = http;
        _options = options;
        _configuration = configuration;
        _logger = logger;
    }

    // A ticket that could not be started is tried again after 1 and 5 minutes; then the email shows Reprocess.
    [AutomaticRetry(Attempts = MjbRetry.EmailTicketAttempts, DelaysInSeconds = new[] { 60, 300 })]
    [JobDisplayName("WatchFox enquiry")]
    public async Task Execute(WatchFoxEnquiryJobArgs args, PerformContext? context)
    {
        _ = context;
        // Trial ended (locked): the email is ignored, it never starts a ticket.
        if (await _scopes.SkipIfTenantLockedAsync(args.TenantId, _logger, "WatchFox enquiry job"))
            return;

        if (!await TryClaimAsync(args.EventKey))
        {
            _logger.LogInformation("WatchFox enquiry {EventKey} already started a ticket.", args.EventKey);
            return;
        }

        try
        {
            var bytes = args.Content is { Length: > 0 }
                ? args.Content
                : await DownloadAsync(args.DownloadUrl);
            if (bytes.Length == 0)
                throw new InvalidOperationException("WatchFox enquiry .eml was empty.");

            var connectionString = await _connectionStrings.GetConnectionStringAsync(args.TenantId)
                ?? throw new InvalidOperationException($"Tenant connection string not found for {args.TenantId:D}.");

            using var scope = _scopes.CreateScope();
            var services = scope.ServiceProvider;
            services.GetRequiredService<ITenantConnectionProvider>().SetConnectionString(connectionString);
            // Per-workflow watches start as the user who connected the mailbox.
            var actorUserId = args.ActorUserId is { } connectedBy && connectedBy != Guid.Empty
                ? connectedBy
                : await ResolveActorUserIdAsync(connectionString, args.TenantId);
            var jobContext = services.GetRequiredService<JobExecutionContext>();
            jobContext.Set(args.TenantId, actorUserId);
            try
            {
                var isEml = IsEml(args.FileName, args.ContentType);
                var fileName = string.IsNullOrWhiteSpace(args.FileName) ? "message.eml" : args.FileName;
                if (isEml && !fileName.EndsWith(".eml", StringComparison.OrdinalIgnoreCase))
                    fileName += ".eml";
                var contentType = string.IsNullOrWhiteSpace(args.ContentType)
                    ? (isEml ? "message/rfc822" : "application/octet-stream")
                    : args.ContentType;

                var envType = _configuration["WorkflowStart:EnvType"] ?? "trial";
                var mailContext = JsonSerializer.Serialize(new Dictionary<string, object?>
                {
                    ["source"] = string.IsNullOrWhiteSpace(args.Source) ? "watchfox" : args.Source,
                    ["from"] = args.FromEmail,
                    ["subject"] = args.Subject,
                    ["messageId"] = args.MessageId
                });

                // Attachment tickets can carry the original email next to their own file.
                var referenceEml = args.ReferenceEml is { Length: > 0 }
                    ? args.ReferenceEml
                    : string.IsNullOrWhiteSpace(args.ReferenceEmlUrl) ? null : await DownloadAsync(args.ReferenceEmlUrl);
                IReadOnlyList<StartWorkflowAttachmentPayload>? extras = referenceEml is { Length: > 0 }
                    ? [new StartWorkflowAttachmentPayload(referenceEml, "message.eml", "message/rfc822")]
                    : null;

                // Email form fields only for workflows without a repository (the MJB-style mail workflows);
                // workflows with a repository start exactly as before.
                var workflowForFields = await services.GetRequiredService<IWorkflowRepository>()
                    .GetByIdAsync(args.WorkflowId, CancellationToken.None);
                var emailFields = workflowForFields is { RepositoryId: null } ? EmailFormFields(args, fileName) : null;

                // The start handler also copies the files inside a .eml into their own attachments.
                var started = await services.GetRequiredService<IMediator>().Send(
                    new StartWorkflowCommand(
                        args.WorkflowId,
                        Context: mailContext,
                        EnvType: envType,
                        Attachment: new StartWorkflowAttachmentPayload(bytes, fileName, contentType),
                        // Like a manual upload: a ticket with a file runs the AP agent. The start handler queues it
                        // only when the workflow has an AP AGENT step, so other workflows are not affected.
                        TriggerApAgentPythonJob: bytes is { Length: > 0 },
                        // Fills the form's email fields when it has them (matched by label); other forms ignore them.
                        FormDataFields: emailFields,
                        ExtraAttachments: extras,
                        AttachmentBlobPath: args.BlobPath));

                _logger.LogInformation(
                    "Email {EventKey} started workflow {WorkflowId} instance {InstanceId} with {FileName}{WithEmail}.",
                    args.EventKey,
                    args.WorkflowId,
                    started.InstanceId,
                    fileName,
                    extras == null ? string.Empty : " and the original .eml");

                if (!string.IsNullOrWhiteSpace(args.StatusPath))
                    await _status.SetTicketAsync(
                        args.TenantId, args.StatusPath, args.EventKey, EmailIntakeStatusTicket.CreatedState, started.InstanceId, null);
            }
            finally
            {
                services.GetRequiredService<JobExecutionContext>().Clear();
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "WatchFox enquiry job failed for {EventKey}.", args.EventKey);
            await ReleaseClaimAsync(args.EventKey);
            // Hangfire retries the job; a later success replaces this with "Created".
            // While Hangfire still has a try left the ticket shows as waiting, so Reprocess is offered only at the end.
            var retriesLeft = (context?.GetJobParameter<int>("RetryCount") ?? MjbRetry.EmailTicketAttempts)
                < MjbRetry.EmailTicketAttempts;
            if (!string.IsNullOrWhiteSpace(args.StatusPath))
                await _status.SetTicketAsync(
                    args.TenantId,
                    args.StatusPath,
                    args.EventKey,
                    retriesLeft ? EmailIntakeStatusTicket.QueuedState : EmailIntakeStatusTicket.FailedState,
                    null,
                    retriesLeft ? $"{ex.Message} (trying again)" : ex.Message);
            throw;
        }
    }

    /// <summary>
    /// The email's details under the form labels an email workflow uses (with the spellings found on existing
    /// forms, such as "Recieved"). The start writes only the labels the workflow's form has.
    /// </summary>
    internal static Dictionary<string, string>? EmailFormFields(WatchFoxEnquiryJobArgs args, string fileName)
    {
        var receivedAt = args.ReceivedUnix is { } unix
            ? DateTimeOffset.FromUnixTimeSeconds(unix).UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ssZ", System.Globalization.CultureInfo.InvariantCulture)
            : null;
        var fields = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        void Put(string? value, params string[] labels)
        {
            if (string.IsNullOrWhiteSpace(value))
                return;
            foreach (var label in labels)
                fields[label] = value.Trim();
        }

        Put(args.Subject, "Email Subject");
        Put(args.FromEmail, "From Email");
        Put(receivedAt, "Email Received At", "Email Recieved At");
        Put(fileName, "Received Filename", "Recieved Filename");
        Put(args.MessageId, "Message ID");
        return fields.Count > 0 ? fields : null;
    }

    private static bool IsEml(string? fileName, string? contentType) =>
        string.IsNullOrWhiteSpace(fileName) && string.IsNullOrWhiteSpace(contentType)
        || (fileName?.EndsWith(".eml", StringComparison.OrdinalIgnoreCase) ?? false)
        || (contentType?.Contains("rfc822", StringComparison.OrdinalIgnoreCase) ?? false);

    private async Task<Guid> ResolveActorUserIdAsync(string connectionString, Guid tenantId)
    {
        var email = _configuration["TenantPilotUser:Email"]?.Trim();
        if (string.IsNullOrWhiteSpace(email))
            email = "pilot@ezofis.com";

        const string sql = """
            SELECT "Id"
            FROM users."Users"
            WHERE "TenantId" = @TenantId
              AND lower(btrim("Email")) = lower(btrim(@Email))
              AND "IsDeleted" = false
            LIMIT 1
            """;

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@Email", email);
        var id = await cmd.ExecuteScalarAsync();
        if (id is not Guid userId || userId == Guid.Empty)
            throw new InvalidOperationException($"WatchFox enquiry user {email} was not found in tenant {tenantId:D}.");

        return userId;
    }

    private async Task<byte[]> DownloadAsync(string? url)
    {
        if (string.IsNullOrWhiteSpace(url))
            throw new InvalidOperationException("WatchFox enquiry has no .eml download URL.");

        var apiKey = _options.Value.ApiKey?.Trim();
        if (string.IsNullOrWhiteSpace(apiKey))
            throw new InvalidOperationException("WatchFox:ApiKey is not configured.");

        var client = _http.CreateClient(nameof(WatchFoxWebhookService));
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
        using var response = await client.SendAsync(request);
        if (!response.IsSuccessStatusCode)
        {
            var body = await response.Content.ReadAsStringAsync();
            throw new InvalidOperationException(
                $"WatchFox .eml download returned {(int)response.StatusCode}: {Truncate(body, 300)}");
        }

        return await response.Content.ReadAsByteArrayAsync();
    }

    private async Task<bool> TryClaimAsync(string eventKey)
    {
        await using var connection = await OpenCatalogAsync();
        await EnsureTableAsync(connection);
        const string sql = """
            INSERT INTO catalog."WatchFoxEvent" ("EventKey", "ReceivedAtUtc")
            VALUES (@EventKey, now())
            ON CONFLICT ("EventKey") DO NOTHING;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@EventKey", eventKey);
        var inserted = await cmd.ExecuteNonQueryAsync();
        return inserted == 1;
    }

    private async Task ReleaseClaimAsync(string eventKey)
    {
        try
        {
            await using var connection = await OpenCatalogAsync();
            await using var cmd = new NpgsqlCommand(
                """DELETE FROM catalog."WatchFoxEvent" WHERE "EventKey" = @EventKey""",
                connection);
            cmd.Parameters.AddWithValue("@EventKey", eventKey);
            await cmd.ExecuteNonQueryAsync();
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Could not release WatchFox enquiry claim {EventKey}.", eventKey);
        }
    }

    private static async Task EnsureTableAsync(NpgsqlConnection connection)
    {
        const string sql = """
            CREATE TABLE IF NOT EXISTS catalog."WatchFoxEvent" (
                "EventKey" varchar(160) NOT NULL CONSTRAINT "PK_WatchFoxEvent" PRIMARY KEY,
                "ReceivedAtUtc" timestamptz NOT NULL
            );
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        await cmd.ExecuteNonQueryAsync();
    }

    private async Task<NpgsqlConnection> OpenCatalogAsync()
    {
        var raw = _configuration.GetConnectionString("DefaultConnection")
            ?? throw new InvalidOperationException("Catalog connection string is not configured.");
        var connection = new NpgsqlConnection(raw);
        await connection.OpenAsync();
        return connection;
    }

    private static string Truncate(string value, int max) =>
        value.Length <= max ? value : value[..max];
}
