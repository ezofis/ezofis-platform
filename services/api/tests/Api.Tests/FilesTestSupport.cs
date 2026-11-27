using System.Text.Json;
using Azure.Storage.Blobs;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Services.Files;
using SaaSApp.BlobStorage;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Tests;

/// <summary>Fakes for the upload session and download link tests: in-memory rows, a local folder for bytes, a clock.</summary>
internal sealed class FilesHarness : IDisposable
{
    public static readonly Guid TenantA = Guid.Parse("aaaaaaaa-0000-4000-8000-000000000001");
    public static readonly Guid TenantB = Guid.Parse("bbbbbbbb-0000-4000-8000-000000000002");
    public static readonly Guid Alice = Guid.Parse("a11ce000-0000-4000-8000-000000000001");
    public static readonly Guid Bob = Guid.Parse("b0b00000-0000-4000-8000-000000000002");
    public const string Base = "https://app.example.com";

    public string Folder { get; } = Path.Combine(Path.GetTempPath(), "ezofis-files-tests", Guid.NewGuid().ToString("N"));
    public FilesOptions Options { get; } = new();
    public MutableClock Clock { get; } = new(new DateTimeOffset(2026, 11, 27, 10, 0, 0, TimeSpan.Zero));
    public InMemoryUploadStore Store { get; } = new();
    public RecordingFinisher Finisher { get; } = new();
    public TenantMap Tenants { get; } = new();
    public FileLinkTokens Tokens { get; }
    public UploadStagingStorage Storage { get; }
    public UploadSessionService Uploads { get; }

    public FilesHarness()
    {
        Options.LocalFolder = Folder;
        Options.LinkSigningKey = "not-a-real-value-files-tests-000000000000";
        var monitor = new StaticMonitor<FilesOptions>(Options);
        Tokens = new FileLinkTokens(monitor, new ConfigurationBuilder().Build(), Clock);
        Storage = new UploadStagingStorage(new NoBlobs(), monitor);
        Uploads = new UploadSessionService(Store, Storage, Finisher, Tokens, Tenants, monitor, NullLogger<UploadSessionService>.Instance, Clock);
    }

    public FilesCaller Caller(Guid? tenant = null, Guid? user = null, bool admin = false) =>
        new(tenant ?? TenantA, TenantMap.ConnectionOf(tenant ?? TenantA), user ?? Alice, "alice@example.com", admin, "via MCP (Claude Code, key …abcd)");

    public async Task<(Guid Id, string Token, JsonElement Body)> StartAsync(
        long size, string purpose = UploadPurposes.Repository, string? sha = null, FilesCaller? caller = null, string name = "invoice.pdf")
    {
        var outcome = await Uploads.StartAsync(caller ?? Caller(),
            new StartUploadRequest { FileName = name, SizeBytes = size, Purpose = purpose, Sha256 = sha }, Base, CancellationToken.None);
        Assert.Equal(201, outcome.Status);
        var body = Json(outcome);
        var url = body.GetProperty("put_url").GetString()!;
        return (body.GetProperty("upload_id").GetGuid(), url[(url.LastIndexOf('/') + 1)..], body);
    }

    public Task<FilesOutcome> PutAsync(string token, byte[] bytes, int? chunk = null, long? contentLength = null) =>
        Uploads.ReceiveAsync(token, chunk, new MemoryStream(bytes), contentLength, CancellationToken.None);

    public static JsonElement Json(FilesOutcome outcome) => JsonSerializer.SerializeToElement(outcome.Body);

    public static string Error(FilesOutcome outcome) => Json(outcome).GetProperty("error").GetString()!;

    public static byte[] Bytes(int n, byte seed = 7) => Enumerable.Range(0, n).Select(i => (byte)(i * 31 + seed)).ToArray();

    public static string Sha(byte[] bytes) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant();

    public int FilesOnDisk() => Directory.Exists(Folder) ? Directory.EnumerateFiles(Folder, "*", SearchOption.AllDirectories).Count() : 0;

    public void Dispose()
    {
        try
        {
            if (Directory.Exists(Folder))
                Directory.Delete(Folder, recursive: true);
        }
        catch (IOException)
        {
        }
    }
}

internal sealed class MutableClock(DateTimeOffset now) : TimeProvider
{
    public DateTimeOffset Now { get; set; } = now;
    public override DateTimeOffset GetUtcNow() => Now;
    public void Advance(TimeSpan by) => Now += by;
}

internal sealed class StaticMonitor<T>(T value) : IOptionsMonitor<T>
{
    public T CurrentValue => value;
    public T Get(string? name) => value;
    public IDisposable? OnChange(Action<T, string?> listener) => null;
}

internal sealed class NoBlobs : IEzofisBlobStorageService
{
    public bool IsConfigured => false;
    public BlobContainerClient GetTenantContainer(Guid tenantId, bool createIfNotExists = true) => throw new InvalidOperationException("no blobs in tests");
    public BlobClient GetBlobClient(Guid tenantId, string blobPath, bool createContainerIfNotExists = true) => throw new InvalidOperationException("no blobs in tests");
}

/// <summary>Each tenant has its own "database" (connection string); tenant B's rows are never visible from tenant A.</summary>
internal sealed class TenantMap : ITenantConnectionStringResolver
{
    public static string ConnectionOf(Guid tenant) => $"Host=fake;Database=tenant_{tenant:N}";

    public Task<string?> GetConnectionStringAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
        Task.FromResult<string?>(tenantId == FilesHarness.TenantA || tenantId == FilesHarness.TenantB ? ConnectionOf(tenantId) : null);
}

internal sealed class RecordingFinisher : IUploadTargetFinisher
{
    public List<(FilesCaller Caller, string Kind, byte[] Bytes, string FileName)> Calls { get; } = [];
    public FinishResult? Next { get; set; }

    public async Task<FinishResult> FinishAsync(FilesCaller caller, string kind, JsonElement target, UploadedFile file, CancellationToken ct)
    {
        using var copy = new MemoryStream();
        await file.Content.CopyToAsync(copy, ct);
        Calls.Add((caller, kind, copy.ToArray(), file.FileName));
        return Next ?? FinishResult.Done(new Dictionary<string, object?> { ["item_id"] = Guid.Parse("11111111-2222-4333-8444-555555555555") });
    }
}

/// <summary>Same rules as <see cref="PostgresUploadSessionStore"/>, rows kept per connection string.</summary>
internal sealed class InMemoryUploadStore : IUploadSessionStore
{
    private readonly Dictionary<string, Dictionary<Guid, UploadSession>> _db = new();
    public List<DownloadLinkUse> Downloads { get; } = [];

    private Dictionary<Guid, UploadSession> Rows(string connection) =>
        _db.TryGetValue(connection, out var rows) ? rows : _db[connection] = new Dictionary<Guid, UploadSession>();

    public UploadSession? Peek(string connection, Guid id) => Rows(connection).GetValueOrDefault(id);

    public Task EnsureSchemaAsync(Guid tenantId, string connection, CancellationToken ct) => Task.CompletedTask;

    public Task InsertAsync(string connection, UploadSession session, CancellationToken ct)
    {
        Rows(connection)[session.Id] = session;
        return Task.CompletedTask;
    }

    public Task<UploadSession?> GetAsync(string connection, Guid id, CancellationToken ct) => Task.FromResult(Rows(connection).GetValueOrDefault(id));

    public Task<int> CountOpenAsync(string connection, Guid userId, DateTime nowUtc, CancellationToken ct) =>
        Task.FromResult(Rows(connection).Values.Count(s => s.UserId == userId && UploadStates.Open.Contains(s.State) && s.ExpiresAtUtc > nowUtc));

    public Task<bool> TryMoveAsync(string connection, Guid id, IReadOnlyCollection<string> from, string to, DateTime nowUtc, CancellationToken ct) =>
        Task.FromResult(Update(connection, id, s => from.Contains(s.State) && s.ExpiresAtUtc > nowUtc, s => s with { State = to }));

    public Task CancelAsync(string connection, Guid id, DateTime nowUtc, CancellationToken ct)
    {
        Update(connection, id, s => UploadStates.Open.Contains(s.State), s => s with { State = UploadStates.Cancelled });
        return Task.CompletedTask;
    }

    public Task<bool> MarkReceivedAsync(string connection, Guid id, long receivedBytes, bool? sha256Ok, DateTime nowUtc, CancellationToken ct) =>
        Task.FromResult(Update(connection, id, s => s.State == UploadStates.Receiving,
            s => s with { State = UploadStates.Received, ReceivedBytes = receivedBytes, Sha256Ok = sha256Ok, ReceivedAtUtc = nowUtc }));

    public Task RejectAsync(string connection, Guid id, string problem, DateTime nowUtc, CancellationToken ct)
    {
        Update(connection, id, s => UploadStates.Open.Contains(s.State), s => s with { State = UploadStates.Rejected, Problem = problem });
        return Task.CompletedTask;
    }

    public Task<bool> MarkFinishedAsync(string connection, Guid id, string resultJson, DateTime expiresAtUtc, DateTime nowUtc, CancellationToken ct) =>
        Task.FromResult(Update(connection, id, s => s.State == "finishing",
            s => s with { State = UploadStates.Finished, ResultJson = resultJson, FinishedAtUtc = nowUtc, ExpiresAtUtc = expiresAtUtc }));

    public Task<bool> MarkUsedAsync(string connection, Guid id, string usedBy, DateTime nowUtc, CancellationToken ct) =>
        Task.FromResult(Update(connection, id, s => s.State == UploadStates.Finished && s.UsedAtUtc is null && s.ExpiresAtUtc > nowUtc,
            s => s with { UsedAtUtc = nowUtc, UsedBy = usedBy }));

    public Task MarkBytesRemovedAsync(string connection, Guid id, DateTime nowUtc, CancellationToken ct)
    {
        Update(connection, id, _ => true, s => s with
        {
            BytesRemovedAtUtc = nowUtc,
            State = UploadStates.Open.Contains(s.State) ? UploadStates.Expired : s.State,
        });
        return Task.CompletedTask;
    }

    public Task<IReadOnlyList<UploadSession>> ListSweepableAsync(string connection, DateTime nowUtc, int limit, CancellationToken ct) =>
        Task.FromResult<IReadOnlyList<UploadSession>>(Rows(connection).Values
            .Where(s => s.BytesRemovedAtUtc is null
                && ((s.ExpiresAtUtc < nowUtc && s.State != "finishing")
                    || s.State is UploadStates.Cancelled or UploadStates.Rejected
                    || (s.State == UploadStates.Finished && UploadPurposes.TargetKindOf(s.Purpose) != UploadPurposes.Staged)))
            .Take(limit).ToList());

    public Task<int> DeleteOldAsync(string connection, DateTime beforeUtc, CancellationToken ct) => Task.FromResult(0);

    public Task RecordDownloadAsync(string connection, DownloadLinkUse use, CancellationToken ct)
    {
        Downloads.Add(use);
        return Task.CompletedTask;
    }

    private bool Update(string connection, Guid id, Func<UploadSession, bool> when, Func<UploadSession, UploadSession> change)
    {
        var rows = Rows(connection);
        if (!rows.TryGetValue(id, out var s) || !when(s))
            return false;
        rows[id] = change(s);
        return true;
    }
}
