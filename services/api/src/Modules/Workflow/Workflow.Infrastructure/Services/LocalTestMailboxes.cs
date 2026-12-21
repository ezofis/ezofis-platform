using System.Text.Json;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// The mailboxes a laptop API connected in <see cref="EmailIngestOptions.LocalTestMode"/>: a small JSON file on the laptop,
/// never in the shared database, so dev cannot see which mailboxes are "local".
/// </summary>
public static class LocalTestMailboxes
{
    public sealed record Entry(Guid TenantId, Guid MailboxId);

    private static readonly object Gate = new();

    public static string PathOf(EmailIngestOptions options) =>
        string.IsNullOrWhiteSpace(options.LocalTestMailboxesFile)
            ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ezofis", "local-test-mailboxes.json")
            : options.LocalTestMailboxesFile;

    public static IReadOnlyList<Entry> Read(EmailIngestOptions options)
    {
        lock (Gate)
            return ReadUnlocked(PathOf(options));
    }

    public static void Add(EmailIngestOptions options, Guid tenantId, Guid mailboxId)
    {
        lock (Gate)
        {
            var path = PathOf(options);
            var list = ReadUnlocked(path).ToList();
            if (list.Any(e => e.TenantId == tenantId && e.MailboxId == mailboxId))
                return;
            list.Add(new Entry(tenantId, mailboxId));
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, JsonSerializer.Serialize(list, new JsonSerializerOptions { WriteIndented = true }));
        }
    }

    private static List<Entry> ReadUnlocked(string path)
    {
        try
        {
            return File.Exists(path)
                ? JsonSerializer.Deserialize<List<Entry>>(File.ReadAllText(path)) ?? []
                : [];
        }
        catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException)
        {
            return [];
        }
    }
}
