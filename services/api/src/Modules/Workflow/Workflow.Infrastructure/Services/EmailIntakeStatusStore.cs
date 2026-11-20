using System.Text.Json;
using System.Text.Json.Serialization;
using Azure;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// What happened to one email that came in through a signed-in mailbox: written as <c>status.json</c> next to its
/// <c>email.eml</c> in the tenant's blob container (or the local folder when blob storage is off), and updated as
/// the email moves on: received, tickets queued, each ticket created or failed.
/// </summary>
public sealed class EmailIntakeStatus
{
    public const string Received = "Received";
    public const string SavedOnly = "Saved only (tickets are off)";
    public const string Skipped = "Skipped (no ticket)";
    public const string Queued = "Tickets queued";
    public const string Created = "Tickets created";
    public const string PartlyFailed = "Some tickets failed";
    public const string Failed = "Failed";

    public string Status { get; set; } = Received;
    public string? Summary { get; set; }
    public DateTime ReceivedAtUtc { get; set; }
    public DateTime UpdatedAtUtc { get; set; }
    public string? Source { get; set; }
    public string? Mailbox { get; set; }
    public Guid MailboxId { get; set; }
    public Guid WorkflowId { get; set; }
    public EmailIntakeStatusEmail Email { get; set; } = new();
    public EmailIntakeStatusFiles Files { get; set; } = new();
    public EmailIntakeStatusRule? Rule { get; set; }
    public string? Decision { get; set; }
    public string? Error { get; set; }
    public List<EmailIntakeStatusTicket> Tickets { get; set; } = [];
    public List<EmailIntakeStatusEvent> History { get; set; } = [];

    public void Log(string message)
    {
        UpdatedAtUtc = DateTime.UtcNow;
        History.Add(new EmailIntakeStatusEvent { AtUtc = UpdatedAtUtc, Message = message });
    }

    /// <summary>Overall status and summary from the tickets, once tickets were planned.</summary>
    public void Recompute()
    {
        if (Tickets.Count == 0)
            return;
        var created = Tickets.Count(t => t.Status == EmailIntakeStatusTicket.CreatedState);
        var failed = Tickets.Count(t => t.Status == EmailIntakeStatusTicket.FailedState);
        var waiting = Tickets.Count - created - failed;
        Status = waiting > 0 ? Queued
            : failed == 0 ? Created
            : created == 0 ? Failed
            : PartlyFailed;
        Summary = $"{created} of {Tickets.Count} ticket(s) created" +
            (failed > 0 ? $", {failed} failed" : string.Empty) +
            (waiting > 0 ? $", {waiting} waiting" : string.Empty) + ".";
    }
}

public sealed class EmailIntakeStatusEmail
{
    public string? From { get; set; }
    public string? Subject { get; set; }
    public string? MessageId { get; set; }
    public string? ProviderMessageId { get; set; }
    public List<EmailIntakeStatusAttachment> Attachments { get; set; } = [];
}

public sealed class EmailIntakeStatusAttachment
{
    public string? FileName { get; set; }
    public string? ContentType { get; set; }
    public long? SizeBytes { get; set; }
    /// <summary>Inline images (logos, signatures) are not saved and never become tickets.</summary>
    public bool Inline { get; set; }
}

public sealed class EmailIntakeStatusFiles
{
    public string? Eml { get; set; }
    public List<string> Attachments { get; set; } = [];
    public bool Saved { get; set; }
}

public sealed class EmailIntakeStatusRule
{
    public string? TicketFor { get; set; }
    public List<string> FileTypes { get; set; } = [];
    public string? NoMatchingFile { get; set; }
    public bool AttachEmail { get; set; }
}

public sealed class EmailIntakeStatusTicket
{
    public const string QueuedState = "Queued";
    public const string CreatedState = "Created";
    public const string FailedState = "Failed";

    public string Key { get; set; } = "";
    public string? File { get; set; }
    public string Status { get; set; } = QueuedState;
    public Guid? TicketId { get; set; }
    public string? Error { get; set; }
    public DateTime UpdatedAtUtc { get; set; }
}

public sealed class EmailIntakeStatusEvent
{
    public DateTime AtUtc { get; set; }
    public string Message { get; set; } = "";
}

/// <summary>
/// Reads and writes <see cref="EmailIntakeStatus"/> files. Several ticket jobs of one email may update the same
/// file at once, so blob updates use the ETag and retry. Never throws: the status file is a record, and a storage
/// problem must not stop tickets.
/// </summary>
public sealed class EmailIntakeStatusStore
{
    public const string FileName = "status.json";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private static readonly SemaphoreSlim LocalLock = new(1, 1);

    private readonly IConfiguration _configuration;
    private readonly ILogger<EmailIntakeStatusStore> _logger;

    public EmailIntakeStatusStore(IConfiguration configuration, ILogger<EmailIntakeStatusStore> logger)
    {
        _configuration = configuration;
        _logger = logger;
    }

    public static string PathFor(string folder) => $"{folder}/{FileName}";

    /// <summary>Writes the whole status file (creates or replaces it).</summary>
    public async Task SaveAsync(Guid tenantId, string statusPath, EmailIntakeStatus status, CancellationToken cancellationToken = default)
    {
        try
        {
            var bytes = JsonSerializer.SerializeToUtf8Bytes(status, Json);
            var container = TenantContainer(tenantId);
            if (container != null)
            {
                await container.CreateIfNotExistsAsync(cancellationToken: cancellationToken);
                using var stream = new MemoryStream(bytes);
                await container.GetBlobClient(statusPath).UploadAsync(
                    stream,
                    new BlobUploadOptions { HttpHeaders = new BlobHttpHeaders { ContentType = "application/json" } },
                    cancellationToken);
                return;
            }

            await LocalLock.WaitAsync(cancellationToken);
            try
            {
                var fullPath = LocalPath(tenantId, statusPath);
                Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
                await File.WriteAllBytesAsync(fullPath, bytes, cancellationToken);
            }
            finally
            {
                LocalLock.Release();
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Email intake: could not write {StatusPath}.", statusPath);
        }
    }

    /// <summary>Reads the file, applies <paramref name="change"/> and writes it back (retrying when another job wrote first).</summary>
    public async Task UpdateAsync(
        Guid tenantId,
        string statusPath,
        Action<EmailIntakeStatus> change,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var container = TenantContainer(tenantId);
            if (container == null)
            {
                await LocalLock.WaitAsync(cancellationToken);
                try
                {
                    var fullPath = LocalPath(tenantId, statusPath);
                    if (!File.Exists(fullPath))
                        return;
                    var current = JsonSerializer.Deserialize<EmailIntakeStatus>(
                        await File.ReadAllBytesAsync(fullPath, cancellationToken), Json) ?? new EmailIntakeStatus();
                    change(current);
                    await File.WriteAllBytesAsync(fullPath, JsonSerializer.SerializeToUtf8Bytes(current, Json), cancellationToken);
                }
                finally
                {
                    LocalLock.Release();
                }
                return;
            }

            var blob = container.GetBlobClient(statusPath);
            for (var attempt = 1; attempt <= 6; attempt++)
            {
                Response<BlobDownloadResult> download;
                try
                {
                    download = await blob.DownloadContentAsync(cancellationToken);
                }
                catch (RequestFailedException ex) when (ex.Status == 404)
                {
                    _logger.LogInformation("Email intake: {StatusPath} not found; status not updated.", statusPath);
                    return;
                }

                var current = JsonSerializer.Deserialize<EmailIntakeStatus>(download.Value.Content.ToArray(), Json)
                    ?? new EmailIntakeStatus();
                change(current);

                try
                {
                    using var stream = new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(current, Json));
                    await blob.UploadAsync(
                        stream,
                        new BlobUploadOptions
                        {
                            HttpHeaders = new BlobHttpHeaders { ContentType = "application/json" },
                            Conditions = new BlobRequestConditions { IfMatch = download.Value.Details.ETag },
                        },
                        cancellationToken);
                    return;
                }
                catch (RequestFailedException ex) when (ex.Status is 409 or 412)
                {
                    // Another ticket job of the same email wrote first: read again and reapply.
                    await Task.Delay(TimeSpan.FromMilliseconds(150 * attempt), cancellationToken);
                }
            }

            _logger.LogWarning("Email intake: {StatusPath} kept changing; this update was dropped.", statusPath);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Email intake: could not update {StatusPath}.", statusPath);
        }
    }

    /// <summary>Records one ticket's outcome and recomputes the overall status.</summary>
    public Task SetTicketAsync(
        Guid tenantId,
        string statusPath,
        string ticketKey,
        string state,
        Guid? ticketId,
        string? error,
        CancellationToken cancellationToken = default) =>
        UpdateAsync(tenantId, statusPath, status =>
        {
            var ticket = status.Tickets.FirstOrDefault(t => t.Key == ticketKey);
            if (ticket == null)
            {
                ticket = new EmailIntakeStatusTicket { Key = ticketKey };
                status.Tickets.Add(ticket);
            }

            ticket.Status = state;
            ticket.TicketId = ticketId ?? ticket.TicketId;
            ticket.Error = state == EmailIntakeStatusTicket.FailedState ? error : null;
            ticket.UpdatedAtUtc = DateTime.UtcNow;
            status.Log(state == EmailIntakeStatusTicket.CreatedState
                ? $"Ticket created for {ticket.File ?? "the email"} ({ticketId:D})."
                : $"Ticket failed for {ticket.File ?? "the email"}: {error}");
            status.Recompute();
        }, cancellationToken);

    /// <summary>The tenant container (<c>{prefix}{tenantId:N}</c>), or null when blob storage is off.</summary>
    public BlobContainerClient? TenantContainer(Guid tenantId)
    {
        var connectionString = _configuration["EzofisBlobStorage:ConnectionString"];
        if (string.IsNullOrWhiteSpace(connectionString))
            return null;
        var prefix = _configuration["EzofisBlobStorage:ContainerPrefix"];
        var name = $"{(string.IsNullOrWhiteSpace(prefix) ? "ezts" : prefix.Trim())}{tenantId:N}".ToLowerInvariant();
        return new BlobServiceClient(connectionString).GetBlobContainerClient(name);
    }

    /// <summary>
    /// <c>{Repository:FileStorage:LocalRootPath}/{tenantId}</c>, the folder ticket files use when blob storage is off
    /// (default <c>%TEMP%/ezofis-repository</c>).
    /// </summary>
    public string LocalTenantRoot(Guid tenantId)
    {
        var configured = _configuration["Repository:FileStorage:LocalRootPath"];
        var root = Path.GetFullPath(string.IsNullOrWhiteSpace(configured)
            ? Path.Combine(Path.GetTempPath(), "ezofis-repository")
            : configured);
        return Path.GetFullPath(Path.Combine(root, tenantId.ToString("N"))) + Path.DirectorySeparatorChar;
    }

    private string LocalPath(Guid tenantId, string relativePath)
    {
        var root = LocalTenantRoot(tenantId);
        var fullPath = Path.GetFullPath(Path.Combine(root, relativePath.Replace('/', Path.DirectorySeparatorChar)));
        if (!fullPath.StartsWith(root, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Invalid status path.");
        return fullPath;
    }
}
