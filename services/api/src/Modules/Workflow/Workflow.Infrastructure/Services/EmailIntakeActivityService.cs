using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.RegularExpressions;
using Azure;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Microsoft.Extensions.Logging;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Reads the <c>status.json</c> files under <c>email-intake/{workflowId}/{yyyy}/{MM}/{dd}/</c> for the days in the
/// requested range (in the tenant's blob container, or the local folder when blob storage is off). Read only.
/// </summary>
public sealed partial class EmailIntakeActivityService : IEmailIntakeActivityService
{
    private const int ParallelReads = 16;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private readonly EmailIntakeStatusStore _store;
    private readonly ILogger<EmailIntakeActivityService> _logger;

    public EmailIntakeActivityService(EmailIntakeStatusStore store, ILogger<EmailIntakeActivityService> logger)
    {
        _store = store;
        _logger = logger;
    }

    public async Task<IReadOnlyList<EmailIntakeActivityItem>> ListAsync(
        Guid tenantId,
        Guid? workflowId,
        DateTime fromUtc,
        DateTime toUtc,
        string? tenantConnectionString = null,
        CancellationToken cancellationToken = default)
    {
        if (toUtc < fromUtc)
            throw new InvalidOperationException("The end of the range is before its start.");
        if ((toUtc.Date - fromUtc.Date).TotalDays >= IEmailIntakeActivityService.MaxDays)
            throw new InvalidOperationException($"Choose a range of at most {IEmailIntakeActivityService.MaxDays} days.");

        var roots = workflowId is { } one
            ? new List<string> { Root(one) }
            : await FindWorkflowRootsAsync(tenantId, cancellationToken);
        var dayPrefixes = new List<string>();
        foreach (var root in roots)
        {
            for (var day = fromUtc.Date; day <= toUtc.Date; day = day.AddDays(1))
                dayPrefixes.Add($"{root}{day:yyyy}/{day:MM}/{day:dd}/");
        }

        var statusPaths = await FindStatusFilesAsync(tenantId, dayPrefixes, cancellationToken);
        var items = new ConcurrentBag<EmailIntakeActivityItem>();
        await Parallel.ForEachAsync(
            statusPaths,
            new ParallelOptions { MaxDegreeOfParallelism = ParallelReads, CancellationToken = cancellationToken },
            async (path, token) =>
            {
                var status = await ReadStatusAsync(tenantId, path, token);
                if (status == null || status.ReceivedAtUtc < fromUtc || status.ReceivedAtUtc > toUtc)
                    return;
                items.Add(ToItem(path, status));
            });

        var list = items.OrderByDescending(i => i.ReceivedAtUtc).ToList();
        if (string.IsNullOrWhiteSpace(tenantConnectionString))
            return list;

        var numbers = await FindRequestNumbersAsync(tenantConnectionString, list, cancellationToken);
        return list
            .Select(item => item.Requests is { Count: > 0 } requests
                ? item with
                {
                    Requests = requests
                        .Select(r => r with { RequestNo = numbers.GetValueOrDefault(r.InstanceId) })
                        .ToList(),
                }
                : item)
            .ToList();
    }

    /// <summary>
    /// Request numbers of the tickets in <paramref name="items"/>, read from each workflow's instance table
    /// (<c>workflow.workflow_instances_{first 8 of the workflow id}</c>). Read only; a table that cannot be read
    /// just leaves its numbers empty.
    /// </summary>
    private async Task<Dictionary<Guid, string?>> FindRequestNumbersAsync(
        string connectionString,
        IReadOnlyList<EmailIntakeActivityItem> items,
        CancellationToken cancellationToken)
    {
        var numbers = new Dictionary<Guid, string?>();
        var byWorkflow = items
            .Where(i => i.WorkflowId != Guid.Empty && i.Requests is { Count: > 0 })
            .GroupBy(i => i.WorkflowId)
            .Select(g => (WorkflowId: g.Key, Ids: g.SelectMany(i => i.Requests!).Select(r => r.InstanceId).Distinct().ToArray()))
            .ToList();
        if (byWorkflow.Count == 0)
            return numbers;

        try
        {
            await using var connection = new NpgsqlConnection(connectionString);
            await connection.OpenAsync(cancellationToken);
            foreach (var (workflowId, ids) in byWorkflow)
            {
                // The suffix is built from a Guid, so it is only hex characters.
                var table = $"workflow.workflow_instances_{workflowId.ToString("N")[..8]}";
                try
                {
                    await using var cmd = new NpgsqlCommand(
                        $"SELECT id, reference_number FROM {table} WHERE id = ANY(@Ids)", connection);
                    cmd.Parameters.AddWithValue("@Ids", ids);
                    await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
                    while (await reader.ReadAsync(cancellationToken))
                        numbers[reader.GetGuid(0)] = reader.IsDBNull(1) ? null : reader.GetString(1);
                }
                catch (PostgresException ex)
                {
                    _logger.LogWarning(ex, "Email activity: request numbers of workflow {WorkflowId} could not be read.", workflowId);
                }
            }
        }
        catch (Exception ex) when (ex is NpgsqlException or InvalidOperationException)
        {
            _logger.LogWarning(ex, "Email activity: request numbers could not be read.");
        }

        return numbers;
    }

    public async Task<string?> GetDetailJsonAsync(
        Guid tenantId,
        Guid workflowId,
        string folder,
        CancellationToken cancellationToken = default)
    {
        var bytes = await ReadAsync(tenantId, EmailIntakeStatusStore.PathFor(CheckFolder(workflowId, folder)), cancellationToken);
        return bytes == null ? null : System.Text.Encoding.UTF8.GetString(bytes);
    }

    public async Task<byte[]?> GetEmlAsync(
        Guid tenantId,
        Guid workflowId,
        string folder,
        CancellationToken cancellationToken = default)
    {
        var checkedFolder = CheckFolder(workflowId, folder);
        var status = await ReadStatusAsync(tenantId, EmailIntakeStatusStore.PathFor(checkedFolder), cancellationToken);
        // Only a file inside this email's own folder is ever read.
        var emlPath = status?.Files.Eml is { } eml && eml.StartsWith(checkedFolder + "/", StringComparison.Ordinal) && !eml.Contains("..")
            ? eml
            : $"{checkedFolder}/email.eml";
        return await ReadAsync(tenantId, emlPath, cancellationToken);
    }

    private static string Root(Guid workflowId) => $"email-intake/{workflowId:N}/";

    /// <summary>Every workflow folder under <c>email-intake/</c> (one per workflow that has received email).</summary>
    private async Task<List<string>> FindWorkflowRootsAsync(Guid tenantId, CancellationToken cancellationToken)
    {
        var roots = new List<string>();
        var container = _store.TenantContainer(tenantId);
        if (container == null)
        {
            var folder = Path.Combine(_store.LocalTenantRoot(tenantId), "email-intake");
            if (Directory.Exists(folder))
            {
                roots.AddRange(Directory.GetDirectories(folder)
                    .Select(Path.GetFileName)
                    .Where(name => name != null && Guid.TryParseExact(name, "N", out _))
                    .Select(name => $"email-intake/{name}/"));
            }

            return roots;
        }

        try
        {
            await foreach (var item in container.GetBlobsByHierarchyAsync(
                BlobTraits.None, BlobStates.None, "/", "email-intake/", cancellationToken))
            {
                if (item.IsPrefix && Guid.TryParseExact(item.Prefix["email-intake/".Length..].TrimEnd('/'), "N", out _))
                    roots.Add(item.Prefix);
            }
        }
        catch (RequestFailedException ex) when (ex.Status == 404)
        {
            // No container yet.
        }

        return roots;
    }

    /// <summary>The workflow id in an email folder (<c>email-intake/{workflowId:N}/…</c>).</summary>
    private static Guid WorkflowIdOf(string folder) =>
        Guid.TryParseExact(folder.Split('/') is { Length: > 1 } parts ? parts[1] : string.Empty, "N", out var id)
            ? id
            : Guid.Empty;

    /// <summary>The folder must be one email's folder of this workflow: no other workflow, no "..".</summary>
    private static string CheckFolder(Guid workflowId, string folder)
    {
        var value = (folder ?? string.Empty).Trim().TrimEnd('/');
        if (!value.StartsWith(Root(workflowId), StringComparison.Ordinal)
            || value.Contains("..", StringComparison.Ordinal)
            || !SafeFolder().IsMatch(value))
            throw new InvalidOperationException("Unknown email.");
        return value;
    }

    [GeneratedRegex(@"^email-intake/[0-9a-f]{32}/\d{4}/\d{2}/\d{2}/[A-Za-z0-9._@=+-]+$")]
    private static partial Regex SafeFolder();

    private async Task<List<string>> FindStatusFilesAsync(
        Guid tenantId,
        IReadOnlyList<string> dayPrefixes,
        CancellationToken cancellationToken)
    {
        var container = _store.TenantContainer(tenantId);
        if (container == null)
            return FindLocalStatusFiles(tenantId, dayPrefixes);

        var found = new ConcurrentBag<string>();
        try
        {
            await Parallel.ForEachAsync(
                dayPrefixes,
                new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = cancellationToken },
                async (prefix, token) =>
                {
                    await foreach (var blob in container.GetBlobsAsync(BlobTraits.None, BlobStates.None, prefix, token))
                    {
                        if (blob.Name.EndsWith("/" + EmailIntakeStatusStore.FileName, StringComparison.Ordinal))
                            found.Add(blob.Name);
                    }
                });
        }
        catch (RequestFailedException ex) when (ex.Status == 404)
        {
            // No container yet: nothing has been received.
        }

        return found.ToList();
    }

    private List<string> FindLocalStatusFiles(Guid tenantId, IReadOnlyList<string> dayPrefixes)
    {
        var root = _store.LocalTenantRoot(tenantId);
        var result = new List<string>();
        foreach (var prefix in dayPrefixes)
        {
            var folder = Path.Combine(root, prefix.Replace('/', Path.DirectorySeparatorChar));
            if (!Directory.Exists(folder))
                continue;
            result.AddRange(Directory
                .EnumerateFiles(folder, EmailIntakeStatusStore.FileName, SearchOption.AllDirectories)
                .Select(file => Path.GetRelativePath(root, file).Replace(Path.DirectorySeparatorChar, '/')));
        }

        return result;
    }

    private async Task<EmailIntakeStatus?> ReadStatusAsync(Guid tenantId, string path, CancellationToken cancellationToken)
    {
        var bytes = await ReadAsync(tenantId, path, cancellationToken);
        if (bytes == null)
            return null;
        try
        {
            return JsonSerializer.Deserialize<EmailIntakeStatus>(bytes, Json);
        }
        catch (JsonException ex)
        {
            _logger.LogWarning(ex, "Email activity: {Path} could not be read.", path);
            return null;
        }
    }

    private async Task<byte[]?> ReadAsync(Guid tenantId, string path, CancellationToken cancellationToken)
    {
        var container = _store.TenantContainer(tenantId);
        if (container != null)
        {
            try
            {
                var download = await container.GetBlobClient(path).DownloadContentAsync(cancellationToken);
                return download.Value.Content.ToArray();
            }
            catch (RequestFailedException ex) when (ex.Status == 404)
            {
                return null;
            }
        }

        var root = _store.LocalTenantRoot(tenantId);
        var fullPath = Path.GetFullPath(Path.Combine(root, path.Replace('/', Path.DirectorySeparatorChar)));
        if (!fullPath.StartsWith(root, StringComparison.OrdinalIgnoreCase) || !File.Exists(fullPath))
            return null;
        return await File.ReadAllBytesAsync(fullPath, cancellationToken);
    }

    private static EmailIntakeActivityItem ToItem(string statusPath, EmailIntakeStatus status)
    {
        var folder = statusPath[..^(EmailIntakeStatusStore.FileName.Length + 1)];
        var error = status.Error
            ?? status.Tickets.FirstOrDefault(t => t.Status == EmailIntakeStatusTicket.FailedState)?.Error;
        return new EmailIntakeActivityItem(
            folder,
            WorkflowIdOf(folder),
            status.ReceivedAtUtc,
            status.Email.From,
            status.Email.Subject,
            status.Mailbox,
            status.Source,
            status.Status,
            status.Decision,
            error,
            status.Email.Attachments.Count(a => !a.Inline),
            status.Tickets.Count(t => t.Status == EmailIntakeStatusTicket.CreatedState),
            status.Tickets.Count,
            status.Tickets
                .Where(t => t.Status == EmailIntakeStatusTicket.CreatedState && t.TicketId is { } id && id != Guid.Empty)
                .Select(t => t.TicketId!.Value)
                .Distinct()
                .Select(id => new EmailIntakeActivityRequest(id, null))
                .ToList());
    }
}
