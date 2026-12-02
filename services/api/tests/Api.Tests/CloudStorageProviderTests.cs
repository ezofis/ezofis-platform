using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Web;
using Microsoft.Extensions.Configuration;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Storage;
using SaaSApp.Repository.Infrastructure.Storage.Cloud;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>
/// GCP / OneDrive / Google Drive providers against in-memory fakes of their HTTP APIs: the same save / read /
/// range / overwrite / copy / delete checks for each, plus each provider's own rules.
/// </summary>
public sealed class CloudStorageProviderTests
{
    private static readonly Guid TenantId = Guid.NewGuid();

    public static TheoryData<string> Providers => new() { "GCP", "ONEDRIVE", "GOOGLE_DRIVE" };

    [Theory]
    [MemberData(nameof(Providers))]
    public async Task SaveReadRangeOverwriteCopyDelete_BehaveTheSameOnEveryProvider(string code)
    {
        var (router, storage, _, _) = Create(code);
        var path = "archive/Invoices/ACME 2026/INV-001.pdf";
        var bytes = Enumerable.Range(0, 3000).Select(i => (byte)(i % 251)).ToArray();

        Assert.Equal(path, await router.SaveAsync(TenantId, Guid.NewGuid(), Guid.NewGuid(), "INV-001.pdf", new MemoryStream(bytes), storage, path));

        await using (var read = await router.OpenReadAsync(TenantId, path, storage))
        {
            Assert.True(read.CanSeek);
            Assert.Equal(bytes.Length, read.Length);
            Assert.Equal(bytes, await ReadAllAsync(read));
            read.Seek(2990, SeekOrigin.Begin);
            Assert.Equal(bytes[2990..], await ReadAllAsync(read));
        }

        Assert.Equal(bytes[100..140], await router.ReadRangeAsync(TenantId, path, storage, 100, 40));
        Assert.Equal(bytes[2990..], await router.ReadRangeAsync(TenantId, path, storage, 2990, 500));

        var replacement = Encoding.UTF8.GetBytes("second version");
        await router.SaveAsync(TenantId, Guid.NewGuid(), Guid.NewGuid(), "INV-001.pdf", new MemoryStream(replacement), storage, path);
        Assert.Equal(replacement, await router.ReadRangeAsync(TenantId, path, storage, 0, 100));

        var copy = "archive/Invoices/ACME 2026/INV-001_v2.pdf";
        Assert.Equal(copy, await router.CopyAsync(TenantId, path, copy, storage));
        Assert.Equal(replacement, await router.ReadRangeAsync(TenantId, copy, storage, 0, 100));

        await router.DeleteAsync(TenantId, path, storage);
        await Assert.ThrowsAsync<FileNotFoundException>(() => router.OpenReadAsync(TenantId, path, storage));
        Assert.Equal(replacement, await router.ReadRangeAsync(TenantId, copy, storage, 0, 100));

        // Deleting what is not there is fine (monitor clean-up is best-effort).
        await router.DeleteAsync(TenantId, path, storage);
    }

    [Theory]
    [MemberData(nameof(Providers))]
    public async Task ExpiredToken_IsRefreshedOnce_AndTheCallRetried(string code)
    {
        var (router, storage, fake, connectors) = Create(code, useServiceAccountForGcp: false);
        fake.RejectNextAuthorizedCall = true;

        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "a.txt", new MemoryStream([1, 2, 3]), storage, "archive/a.txt");

        Assert.Equal(1, connectors.Refreshes);
        Assert.Equal([1, 2, 3], await router.ReadRangeAsync(TenantId, "archive/a.txt", storage, 0, 10));
    }

    [Theory]
    [MemberData(nameof(Providers))]
    public async Task Throttling_IsRetried(string code)
    {
        var (router, storage, fake, _) = Create(code);
        fake.ThrottleNextCalls = 1;

        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "a.txt", new MemoryStream([9]), storage, "archive/a.txt");

        Assert.Equal([9], await router.ReadRangeAsync(TenantId, "archive/a.txt", storage, 0, 1));
    }

    [Fact]
    public async Task RevokedConsent_SurfacesAsReconnect()
    {
        var (router, storage, fake, connectors) = Create("ONEDRIVE");
        fake.AlwaysUnauthorized = true;
        connectors.RefreshFails = true;

        var ex = await Assert.ThrowsAsync<StorageAuthExpiredException>(() =>
            router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "a.txt", new MemoryStream([1]), storage, "archive/a.txt"));
        Assert.Contains("Reconnect OneDrive", ex.Message);
    }

    [Fact]
    public async Task OneDrive_LargeFile_UsesAnUploadSessionIn320KiBMultiples()
    {
        var (router, storage, fake, _) = Create("ONEDRIVE");
        var big = new byte[OneDriveStorageProvider.SimpleUploadLimit + OneDriveStorageProvider.SessionChunkSize + 12345];
        new Random(7).NextBytes(big);

        // A forward-only stream, as an upload from the browser is.
        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "big.pdf", new ForwardOnlyStream(big), storage, "archive/big.pdf");

        var chunks = ((FakeOneDrive)fake).SessionChunks;
        Assert.True(chunks.Count >= 2);
        Assert.All(chunks.SkipLast(1), c => Assert.Equal(0, c.Length % (320 * 1024)));
        Assert.Equal(big, await router.ReadRangeAsync(TenantId, "archive/big.pdf", storage, 0, big.Length));
        Assert.False(((FakeOneDrive)fake).SawAuthorizationOnPreSignedUrls);
    }

    [Fact]
    public async Task OneDrive_CleansNamesItRejects_TheSameWayOnReadAndWrite()
    {
        var (router, storage, fake, _) = Create("ONEDRIVE");
        var path = "archive/Q1: Invoices?/a*b|c.pdf";

        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "x.pdf", new MemoryStream([5]), storage, path);

        Assert.Contains("EZOFIS/archive/Q1_ Invoices_/a_b_c.pdf", ((FakeOneDrive)fake).Files.Keys);
        Assert.Equal([5], await router.ReadRangeAsync(TenantId, path, storage, 0, 1));
    }

    [Fact]
    public async Task GoogleDrive_Overwrite_UpdatesTheSameFile_AndFoldersAreCreatedOnce()
    {
        var (router, storage, fake, _) = Create("GOOGLE_DRIVE");
        var drive = (FakeGoogleDrive)fake;

        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "a.pdf", new MemoryStream([1]), storage, "archive/X/a.pdf");
        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "a.pdf", new MemoryStream([2]), storage, "archive/X/a.pdf");
        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "b.pdf", new MemoryStream([3]), storage, "archive/X/b.pdf");

        Assert.Equal(2, drive.Items.Values.Count(i => !i.IsFolder && !i.Trashed));
        Assert.Equal(1, drive.Items.Values.Count(i => i.IsFolder && i.Name == "X"));
        Assert.Equal(1, drive.Items.Values.Count(i => i.IsFolder && i.Name == "EZOFIS"));
        Assert.Equal([2], await router.ReadRangeAsync(TenantId, "archive/X/a.pdf", storage, 0, 1));
    }

    [Fact]
    public async Task GoogleDrive_Delete_MovesToTrash()
    {
        var (router, storage, fake, _) = Create("GOOGLE_DRIVE");
        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "a.pdf", new MemoryStream([1]), storage, "archive/a.pdf");

        await router.DeleteAsync(TenantId, "archive/a.pdf", storage);

        Assert.Single(((FakeGoogleDrive)fake).Items.Values, i => i.Name == "a.pdf" && i.Trashed);
    }

    /// <summary>
    /// The AP refile: the file is archived under Inbox placeholders, moved to its real folder after OCR, the old
    /// file deleted, then the folders it left empty are removed: OneDrive and Google Drive end up like blob / GCP,
    /// with no empty Inbox folder. A folder that still holds another file stays, as does archive/{repository}.
    /// </summary>
    [Theory]
    [MemberData(nameof(Providers))]
    public async Task Refile_LeavesNoEmptyInboxFolders_OnEveryProvider(string code)
    {
        var (router, storage, fake, _) = Create(code);
        const string inboxFile = "archive/AP/Inbox/Inbox/INV-001.pdf";
        const string waitingFile = "archive/AP/Inbox/Other/INV-002.pdf";
        const string filedPath = "archive/AP/Acme/2026/INV-001.pdf";

        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "INV-001.pdf", new MemoryStream([1]), storage, inboxFile);
        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "INV-002.pdf", new MemoryStream([2]), storage, waitingFile);

        await router.CopyAsync(TenantId, inboxFile, filedPath, storage);
        await router.DeleteAsync(TenantId, inboxFile, storage);
        await router.DeleteEmptyParentFoldersAsync(TenantId, inboxFile, maxLevels: 2, storage);

        Assert.Equal([1], await router.ReadRangeAsync(TenantId, filedPath, storage, 0, 1));
        Assert.Equal([2], await router.ReadRangeAsync(TenantId, waitingFile, storage, 0, 1));

        switch (fake)
        {
            case FakeOneDrive oneDrive:
                Assert.DoesNotContain("EZOFIS/archive/AP/Inbox/Inbox", oneDrive.Folders.Keys);
                Assert.Contains("EZOFIS/archive/AP/Inbox", oneDrive.Folders.Keys);
                Assert.Contains("EZOFIS/archive/AP", oneDrive.Folders.Keys);
                Assert.All(oneDrive.FolderDeleteIfMatch, Assert.NotNull);
                break;
            case FakeGoogleDrive drive:
                var inbox = drive.Items.Values.Where(i => i.IsFolder && i.Name == "Inbox").ToList();
                Assert.Equal(2, inbox.Count);
                Assert.Single(inbox, i => i.Trashed);
                Assert.Single(drive.Items.Values, i => i.IsFolder && i.Name == "AP" && !i.Trashed);
                break;
        }

        // The next invoice goes into Inbox/Inbox again: the folder is made anew, not reused from a stale cache.
        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "INV-003.pdf", new MemoryStream([3]), storage, "archive/AP/Inbox/Inbox/INV-003.pdf");
        Assert.Equal([3], await router.ReadRangeAsync(TenantId, "archive/AP/Inbox/Inbox/INV-003.pdf", storage, 0, 1));
        if (fake is FakeGoogleDrive again)
            Assert.Single(again.Items.Values, i => i.Name == "INV-003.pdf" && !i.Trashed && !again.Items[i.Parent].Trashed);
    }

    [Fact]
    public async Task OneDrive_FolderChangedAfterTheCheck_IsNotDeleted()
    {
        var (router, storage, fake, _) = Create("ONEDRIVE");
        var oneDrive = (FakeOneDrive)fake;
        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "a.pdf", new MemoryStream([1]), storage, "archive/AP/Inbox/a.pdf");
        await router.DeleteAsync(TenantId, "archive/AP/Inbox/a.pdf", storage);

        // Another upload lands in the folder between the emptiness check and the delete: the eTag no longer matches.
        oneDrive.ChangeFolderAfterNextCheck = true;
        await router.DeleteEmptyParentFoldersAsync(TenantId, "archive/AP/Inbox/a.pdf", maxLevels: 1, storage);

        Assert.Contains("EZOFIS/archive/AP/Inbox", oneDrive.Folders.Keys);
    }

    /// <summary>
    /// OCR filled the invoice number but no folder field: the file is renamed inside the same Inbox/Inbox folder.
    /// That folder (and those above it) must stay even when OneDrive's childCount still says 0, because a OneDrive
    /// folder delete takes the file with it.
    /// </summary>
    [Theory]
    [MemberData(nameof(Providers))]
    public async Task Refile_WithinTheSameFolder_KeepsTheFolderAndTheFile(string code)
    {
        var (router, storage, fake, _) = Create(code);
        if (fake is FakeOneDrive oneDrive)
            oneDrive.StaleChildCount = true;
        const string oldPath = "archive/AP/Inbox/Inbox/REQ-1.pdf";
        const string newPath = "archive/AP/Inbox/Inbox/INV-123.pdf";

        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "REQ-1.pdf", new MemoryStream([7]), storage, oldPath);
        await router.CopyAsync(TenantId, oldPath, newPath, storage);
        await router.DeleteAsync(TenantId, oldPath, storage);
        await router.DeleteEmptyParentFoldersAsync(TenantId, oldPath, maxLevels: 2, storage, keepPath: newPath);

        Assert.Equal([7], await router.ReadRangeAsync(TenantId, newPath, storage, 0, 1));
    }

    [Fact]
    public async Task OneDrive_StaleChildCount_DoesNotDeleteAFolderThatHasFiles()
    {
        var (router, storage, fake, _) = Create("ONEDRIVE");
        ((FakeOneDrive)fake).StaleChildCount = true;
        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "b.pdf", new MemoryStream([5]), storage, "archive/AP/Inbox/Inbox/b.pdf");

        // No keepPath: only the children listing stands between the folder and a recursive delete.
        await router.DeleteEmptyParentFoldersAsync(TenantId, "archive/AP/Inbox/Inbox/a.pdf", maxLevels: 2, storage);

        Assert.Equal([5], await router.ReadRangeAsync(TenantId, "archive/AP/Inbox/Inbox/b.pdf", storage, 0, 1));
    }

    [Theory]
    [InlineData("archive/AP/Inbox/Inbox/a.pdf", "archive/AP/Inbox/Inbox/b.pdf", new string[0])]
    [InlineData("archive/AP/Inbox/Inbox/a.pdf", "archive/ap/inbox/inbox/B.pdf", new string[0])]
    [InlineData("archive/AP/Inbox/Inbox/a.pdf", "archive/AP/Inbox/Acme/b.pdf", new[] { "archive/AP/Inbox/Inbox" })]
    [InlineData("archive/AP/Inbox/Inbox/a.pdf", "archive/AP/Acme/2026/b.pdf", new[] { "archive/AP/Inbox/Inbox", "archive/AP/Inbox" })]
    [InlineData("archive/AP/Inbox/Inbox/a.pdf", "archive/AP/Inbox/Inbox/Sub/b.pdf", new string[0])]
    public void RemovableParentFolders_NeverIncludeTheNewFilesFolders(string path, string keepPath, string[] expected)
    {
        Assert.Equal(expected, RepositoryFileStorageRouter.RemovableParentFolders(path, 5, keepPath));
    }

    [Theory]
    [InlineData("archive/AP/Inbox/Inbox/a.pdf", 2, new[] { "archive/AP/Inbox/Inbox", "archive/AP/Inbox" })]
    [InlineData("archive/AP/Inbox/Inbox/a.pdf", 9, new[] { "archive/AP/Inbox/Inbox", "archive/AP/Inbox" })]
    [InlineData("archive/AP/Inbox/Inbox/a.pdf", 1, new[] { "archive/AP/Inbox/Inbox" })]
    [InlineData("archive/AP/a.pdf", 3, new string[0])]
    [InlineData("archive/AP/Inbox/a.pdf", 0, new string[0])]
    public void RemovableParentFolders_StopAtTheRepositoryFolder(string path, int maxLevels, string[] expected)
    {
        Assert.Equal(expected, RepositoryFileStorageRouter.RemovableParentFolders(path, maxLevels));
    }

    [Fact]
    public async Task Gcs_EzofisAccount_SignsWithTheServerKey_WhenTheConnectorHasNoKey()
    {
        var gcs = new FakeGcs();
        var platform = new GcpPlatformAccount(new Microsoft.Extensions.Configuration.ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { [GcpPlatformAccount.SettingKey] = gcs.KeyJson })
            .Build());
        var connectors = new FakeConnectors("GCP", JsonSerializer.Serialize(new { bucket = "acme-docs", prefix = "ezofis", auth = "ezofis" }));
        var bindings = new StorageBindingResolver(new NoTenantConnection());
        var bindingId = Guid.NewGuid();
        bindings.Use(new StorageBinding(bindingId, "GCP", connectors.ConnectorId, null, null));
        var router = new RepositoryFileStorageRouter([new GcsStorageProvider(bindings, connectors, new FakeHttpClientFactory(gcs), platform)]);

        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "a.pdf", new MemoryStream([4]), new StorageRef("GCP", bindingId), "archive/a.pdf");

        Assert.Contains("ezofis/archive/a.pdf", gcs.Objects.Keys);
        Assert.Equal(0, connectors.TokenRequests); // neither an OAuth token nor a customer key
        Assert.Equal(FakeGcs.ClientEmail, platform.Email);
        var parts = Assert.Single(gcs.Assertions.Distinct()).Split('.');
        Assert.True(gcs.Rsa.VerifyData(
            Encoding.ASCII.GetBytes($"{parts[0]}.{parts[1]}"), FromBase64Url(parts[2]),
            HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void GcpPlatformAccount_ReadsRawOrBase64Key_AndIgnoresJunk(bool base64)
    {
        var key = new FakeGcs().KeyJson;
        var value = base64 ? Convert.ToBase64String(Encoding.UTF8.GetBytes(key)) : key;
        Assert.Equal(FakeGcs.ClientEmail, Account(value).Email);
        Assert.False(Account("not a key").IsConfigured);
        Assert.False(Account(null).IsConfigured);
        Assert.True(GcpPlatformAccount.IsUsedBy("""{"bucket":"b","auth":"EZOFIS"}"""));
        Assert.False(GcpPlatformAccount.IsUsedBy("""{"bucket":"b"}"""));

        static GcpPlatformAccount Account(string? setting) => new(new Microsoft.Extensions.Configuration.ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { [GcpPlatformAccount.SettingKey] = setting })
            .Build());
    }

    [Fact]
    public async Task Gcs_ServiceAccount_SignsAValidJwt_AndUsesBucketPrefix()
    {
        var (router, storage, fake, connectors) = Create("GCP");
        var gcs = (FakeGcs)fake;

        await router.SaveAsync(TenantId, Guid.Empty, Guid.Empty, "a.pdf", new MemoryStream([4]), storage, "archive/a.pdf");

        Assert.Contains("ezofis/archive/a.pdf", gcs.Objects.Keys);
        Assert.Equal(0, connectors.TokenRequests); // the key, not the connector's OAuth token
        var assertion = Assert.Single(gcs.Assertions.Distinct());
        var parts = assertion.Split('.');
        Assert.Equal(3, parts.Length);
        var ok = gcs.Rsa.VerifyData(
            Encoding.ASCII.GetBytes($"{parts[0]}.{parts[1]}"), FromBase64Url(parts[2]),
            HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        Assert.True(ok);
        using var claims = JsonDocument.Parse(FromBase64Url(parts[1]));
        Assert.Equal(FakeGcs.ClientEmail, claims.RootElement.GetProperty("iss").GetString());
        Assert.Contains("devstorage.read_write", claims.RootElement.GetProperty("scope").GetString());
    }

    [Fact]
    public async Task ConnectionTester_ReportsSuccessAndFailure()
    {
        var (router, _, fake, connectors) = Create("GCP", out var bindings);
        var tester = new StorageConnectionTester(router, bindings);

        Assert.True((await tester.TestAsync(TenantId, "GCP", connectors.ConnectorId)).Succeeded);
        Assert.Empty(((FakeGcs)fake).Objects); // the check file is removed again

        fake.FailUploads = HttpStatusCode.Forbidden;
        var failed = await tester.TestAsync(TenantId, "GCP", connectors.ConnectorId);
        Assert.False(failed.Succeeded);
        Assert.Contains("permission", failed.Error);
    }

    // ---------------------------------------------------------------- setup

    private static (RepositoryFileStorageRouter, StorageRef, FakeCloud, FakeConnectors) Create(string code, bool useServiceAccountForGcp = true) =>
        Create(code, out _, useServiceAccountForGcp);

    private static (RepositoryFileStorageRouter, StorageRef, FakeCloud, FakeConnectors) Create(
        string code, out StorageBindingResolver bindings, bool useServiceAccountForGcp = true)
    {
        FakeCloud fake = code switch
        {
            "GCP" => new FakeGcs(),
            "ONEDRIVE" => new FakeOneDrive(),
            _ => new FakeGoogleDrive()
        };
        var config = code == "GCP"
            ? JsonSerializer.Serialize(new
            {
                bucket = "acme-docs",
                prefix = "ezofis",
                serviceAccountKey = useServiceAccountForGcp ? ((FakeGcs)fake).KeyJson : null
            })
            : "{}";
        var connectors = new FakeConnectors(code, config);
        bindings = new StorageBindingResolver(new NoTenantConnection());
        var bindingId = Guid.NewGuid();
        bindings.Use(new StorageBinding(bindingId, code, connectors.ConnectorId, null, null));

        var factory = new FakeHttpClientFactory(fake);
        IStorageProvider provider = code switch
        {
            "GCP" => new GcsStorageProvider(bindings, connectors, factory),
            "ONEDRIVE" => new OneDriveStorageProvider(bindings, connectors, factory),
            _ => new GoogleDriveStorageProvider(bindings, connectors, factory)
        };
        return (new RepositoryFileStorageRouter([provider]), new StorageRef(code, bindingId), fake, connectors);
    }

    private static async Task<byte[]> ReadAllAsync(Stream stream)
    {
        using var copy = new MemoryStream();
        await stream.CopyToAsync(copy);
        return copy.ToArray();
    }

    private static byte[] FromBase64Url(string value)
    {
        var s = value.Replace('-', '+').Replace('_', '/');
        return Convert.FromBase64String(s.PadRight(s.Length + (4 - s.Length % 4) % 4, '='));
    }

    private sealed class NoTenantConnection : ITenantConnectionProvider
    {
        public string? ConnectionString => null;
        public void SetConnectionString(string connectionString) { }
    }

    private sealed class FakeConnectors(string code, string config) : IStorageConnectorAccess
    {
        public Guid ConnectorId { get; } = Guid.NewGuid();
        public int Refreshes { get; private set; }
        public int TokenRequests { get; private set; }
        public bool RefreshFails { get; set; }
        public string Token { get; private set; } = "token-1";

        public Task<StorageConnectorInfo> GetAsync(Guid connectorId, bool withAccessToken, CancellationToken cancellationToken = default)
        {
            if (withAccessToken) TokenRequests++;
            return Task.FromResult(new StorageConnectorInfo(connectorId, code, "Connected", config, withAccessToken ? Token : null, "user@example.test"));
        }

        public Task<string> RefreshAccessTokenAsync(Guid connectorId, CancellationToken cancellationToken = default)
        {
            Refreshes++;
            if (RefreshFails)
                throw new StorageAuthExpiredException(code, connectorId);
            Token = $"token-{Refreshes + 1}";
            return Task.FromResult(Token);
        }
    }

    private sealed class FakeHttpClientFactory(HttpMessageHandler handler) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
    }

    /// <summary>A browser upload: readable once, no length, no seeking.</summary>
    private sealed class ForwardOnlyStream(byte[] data) : Stream
    {
        private int _pos;
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override int Read(byte[] buffer, int offset, int count)
        {
            var n = Math.Min(count, data.Length - _pos);
            Array.Copy(data, _pos, buffer, offset, n);
            _pos += n;
            return n;
        }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    // ---------------------------------------------------------------- fakes

    internal abstract class FakeCloud : HttpMessageHandler
    {
        public bool RejectNextAuthorizedCall { get; set; }
        public bool AlwaysUnauthorized { get; set; }
        public int ThrottleNextCalls { get; set; }
        public HttpStatusCode? FailUploads { get; set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (ThrottleNextCalls > 0)
            {
                ThrottleNextCalls--;
                var throttled = new HttpResponseMessage(HttpStatusCode.TooManyRequests);
                throttled.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.Zero);
                return throttled;
            }

            if (request.Headers.Authorization != null && (AlwaysUnauthorized || RejectNextAuthorizedCall))
            {
                RejectNextAuthorizedCall = false;
                return new HttpResponseMessage(HttpStatusCode.Unauthorized) { Content = new StringContent("{\"error\":\"expired\"}") };
            }

            var body = request.Content == null ? [] : await request.Content.ReadAsByteArrayAsync(cancellationToken);
            return Handle(request, body);
        }

        protected abstract HttpResponseMessage Handle(HttpRequestMessage request, byte[] body);

        protected static HttpResponseMessage Json(object value, HttpStatusCode status = HttpStatusCode.OK) =>
            new(status) { Content = new StringContent(JsonSerializer.Serialize(value), Encoding.UTF8, "application/json") };

        protected static HttpResponseMessage NotFound() =>
            new(HttpStatusCode.NotFound) { Content = new StringContent("{\"error\":\"notFound\"}") };

        protected static HttpResponseMessage Range(HttpRequestMessage request, byte[] data)
        {
            if (request.Headers.Range?.Ranges.FirstOrDefault() is not { } r)
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(data) };
            var from = r.From ?? 0;
            if (from >= data.Length)
                return new HttpResponseMessage(HttpStatusCode.RequestedRangeNotSatisfiable);
            var to = Math.Min(r.To ?? data.Length - 1, data.Length - 1);
            return new HttpResponseMessage(HttpStatusCode.PartialContent)
            {
                Content = new ByteArrayContent(data[(int)from..(int)(to + 1)])
            };
        }
    }

    internal sealed class FakeGcs : FakeCloud
    {
        public const string ClientEmail = "ezofis@acme-project.iam.gserviceaccount.com";
        public RSA Rsa { get; } = RSA.Create(2048);
        public ConcurrentDictionary<string, byte[]> Objects { get; } = new();
        public List<string> Assertions { get; } = [];

        public string KeyJson => JsonSerializer.Serialize(new
        {
            type = "service_account",
            client_email = ClientEmail,
            private_key = Rsa.ExportPkcs8PrivateKeyPem(),
            token_uri = "https://oauth2.googleapis.com/token"
        });

        protected override HttpResponseMessage Handle(HttpRequestMessage request, byte[] body)
        {
            var uri = request.RequestUri!;
            if (uri.Host == "oauth2.googleapis.com")
            {
                var form = HttpUtility.ParseQueryString(Encoding.UTF8.GetString(body));
                Assertions.Add(form["assertion"]!);
                return Json(new { access_token = "sa-token", expires_in = 3600 });
            }

            var path = uri.AbsolutePath;
            var query = HttpUtility.ParseQueryString(uri.Query);
            if (path.StartsWith("/upload/storage/v1/b/acme-docs/o") && request.Method == HttpMethod.Post)
            {
                if (FailUploads is { } status)
                    return new HttpResponseMessage(status) { Content = new StringContent("{\"error\":\"denied\"}") };
                Objects[query["name"]!] = body;
                return Json(new { name = query["name"] });
            }

            var rewrite = Regex.Match(uri.AbsoluteUri, "/b/acme-docs/o/(?<src>[^/?]+)/rewriteTo/b/acme-docs/o/(?<dst>[^/?]+)");
            if (rewrite.Success)
            {
                var src = Uri.UnescapeDataString(rewrite.Groups["src"].Value);
                if (!Objects.TryGetValue(src, out var data)) return NotFound();
                Objects[Uri.UnescapeDataString(rewrite.Groups["dst"].Value)] = data;
                return Json(new { done = true });
            }

            var obj = Regex.Match(uri.AbsoluteUri, "/storage/v1/b/acme-docs/o/(?<name>[^/?]+)");
            if (!obj.Success) return NotFound();
            var name = Uri.UnescapeDataString(obj.Groups["name"].Value);

            if (request.Method == HttpMethod.Delete)
                return Objects.TryRemove(name, out _) ? new HttpResponseMessage(HttpStatusCode.NoContent) : NotFound();
            if (!Objects.TryGetValue(name, out var bytes)) return NotFound();
            return query["alt"] == "media" ? Range(request, bytes) : Json(new { size = bytes.Length.ToString() });
        }
    }

    internal sealed class FakeOneDrive : FakeCloud
    {
        public ConcurrentDictionary<string, byte[]> Files { get; } = new();
        /// <summary>Folders as OneDrive keeps them: created by a write below them, kept when emptied. Value = eTag version.</summary>
        public ConcurrentDictionary<string, int> Folders { get; } = new();
        public List<string?> FolderDeleteIfMatch { get; } = [];
        /// <summary>Simulates another upload into the folder right after the next folder lookup answered.</summary>
        public bool ChangeFolderAfterNextCheck { get; set; }
        /// <summary>Graph's childCount lagging after an upload: folders report 0 whatever they hold.</summary>
        public bool StaleChildCount { get; set; }
        public List<byte[]> SessionChunks { get; } = [];
        public bool SawAuthorizationOnPreSignedUrls { get; private set; }
        private readonly Dictionary<string, (string Path, MemoryStream Data)> _sessions = new();

        protected override HttpResponseMessage Handle(HttpRequestMessage request, byte[] body)
        {
            var uri = request.RequestUri!;
            if (uri.Host is "upload.test" or "download.test")
            {
                if (request.Headers.Authorization != null) SawAuthorizationOnPreSignedUrls = true;
                if (uri.Host == "download.test")
                {
                    var file = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/'));
                    return Files.TryGetValue(file, out var d) ? Range(request, d) : NotFound();
                }

                var session = _sessions[uri.AbsolutePath.Trim('/')];
                var range = request.Content!.Headers.ContentRange!;
                Assert.Equal(session.Data.Length, range.From);
                session.Data.Write(body);
                SessionChunks.Add(body);
                if (session.Data.Length == range.Length)
                {
                    PutFile(session.Path, session.Data.ToArray());
                    return Json(new { id = "item" }, HttpStatusCode.Created);
                }
                return Json(new { nextExpectedRanges = new[] { $"{session.Data.Length}-" } }, HttpStatusCode.Accepted);
            }

            // https://graph.microsoft.com/v1.0/me/drive/root:/{path}:/content  |  root:/{path}  |  root:/{path}:/createUploadSession
            var m = Regex.Match(uri.AbsoluteUri, "/me/drive/root:/(?<path>[^:?]+)(?<op>:/[a-zA-Z]+)?");
            if (!m.Success) return NotFound();
            var itemPath = Uri.UnescapeDataString(m.Groups["path"].Value);
            var op = m.Groups["op"].Value;

            if (op == ":/content" && request.Method == HttpMethod.Put)
            {
                PutFile(itemPath, body);
                return Json(new { id = "item" }, HttpStatusCode.Created);
            }

            if (op == ":/createUploadSession")
            {
                var id = Guid.NewGuid().ToString("N");
                _sessions[id] = (itemPath, new MemoryStream());
                return Json(new { uploadUrl = $"https://upload.test/{id}" });
            }

            if (op == ":/children" && request.Method == HttpMethod.Get)
            {
                if (!Folders.ContainsKey(itemPath)) return NotFound();
                var direct = Files.Keys.Concat(Folders.Keys)
                    .Where(k => k.StartsWith(itemPath + "/") && !k[(itemPath.Length + 1)..].Contains('/'))
                    .Select(k => new { id = k })
                    .Take(1);
                return Json(new { value = direct });
            }

            if (request.Method == HttpMethod.Delete && Folders.TryGetValue(itemPath, out var version))
            {
                var ifMatch = request.Headers.TryGetValues("If-Match", out var values) ? values.Single() : null;
                FolderDeleteIfMatch.Add(ifMatch);
                if (ifMatch != null && ifMatch != ETag(itemPath, version))
                    return new HttpResponseMessage(HttpStatusCode.PreconditionFailed);
                // Like OneDrive: a folder delete takes everything inside with it.
                foreach (var key in Folders.Keys.Where(k => k == itemPath || k.StartsWith(itemPath + "/")))
                    Folders.TryRemove(key, out _);
                foreach (var key in Files.Keys.Where(k => k.StartsWith(itemPath + "/")))
                    Files.TryRemove(key, out _);
                return new HttpResponseMessage(HttpStatusCode.NoContent);
            }

            if (request.Method == HttpMethod.Delete)
                return Files.TryRemove(itemPath, out _) ? new HttpResponseMessage(HttpStatusCode.NoContent) : NotFound();

            if (Folders.TryGetValue(itemPath, out var folderVersion))
            {
                var children = Files.Keys.Concat(Folders.Keys).Count(k => k.StartsWith(itemPath + "/") && !k[(itemPath.Length + 1)..].Contains('/'));
                var answer = Json(new Dictionary<string, object>
                {
                    ["eTag"] = ETag(itemPath, folderVersion),
                    ["folder"] = new { childCount = StaleChildCount ? 0 : children }
                });
                if (ChangeFolderAfterNextCheck)
                {
                    ChangeFolderAfterNextCheck = false;
                    Folders[itemPath] = folderVersion + 1;
                }
                return answer;
            }

            if (!Files.TryGetValue(itemPath, out var data)) return NotFound();
            return Json(new Dictionary<string, object>
            {
                ["size"] = data.Length,
                ["@microsoft.graph.downloadUrl"] = $"https://download.test/{Uri.EscapeDataString(itemPath)}"
            });
        }

        /// <summary>Stores the file and creates (or bumps the eTag of) every folder above it.</summary>
        public void PutFile(string path, byte[] data)
        {
            Files[path] = data;
            var segments = path.Split('/');
            for (var depth = 1; depth < segments.Length; depth++)
                Folders.AddOrUpdate(string.Join('/', segments[..depth]), 1, (_, v) => v + 1);
        }

        private static string ETag(string path, int version) => $"\"{{{path}}},{version}\"";
    }

    internal sealed class FakeGoogleDrive : FakeCloud
    {
        internal sealed class Item
        {
            public required string Id { get; init; }
            public required string Name { get; init; }
            public required string Parent { get; init; }
            public bool IsFolder { get; init; }
            public bool Trashed { get; set; }
            public byte[] Data { get; set; } = [];
        }

        public ConcurrentDictionary<string, Item> Items { get; } = new();
        private readonly Dictionary<string, (string? ExistingId, string? Name, string? Parent)> _sessions = new();

        protected override HttpResponseMessage Handle(HttpRequestMessage request, byte[] body)
        {
            var uri = request.RequestUri!;
            var query = HttpUtility.ParseQueryString(uri.Query);
            var path = uri.AbsolutePath;

            if (uri.Host == "session.test")
            {
                var s = _sessions[path.Trim('/')];
                Item item;
                if (s.ExistingId != null)
                {
                    item = Items[s.ExistingId];
                    item.Data = body;
                }
                else
                {
                    item = new Item { Id = NewId(), Name = s.Name!, Parent = s.Parent!, Data = body };
                    Items[item.Id] = item;
                }
                return Json(new { id = item.Id });
            }

            if (path.StartsWith("/upload/drive/v3/files"))
            {
                var id = Guid.NewGuid().ToString("N");
                var existing = path.Length > "/upload/drive/v3/files/".Length ? path["/upload/drive/v3/files/".Length..] : null;
                using var meta = JsonDocument.Parse(body.Length == 0 ? "{}"u8.ToArray() : body);
                _sessions[id] = (existing,
                    meta.RootElement.TryGetProperty("name", out var n) ? n.GetString() : null,
                    meta.RootElement.TryGetProperty("parents", out var p) ? p[0].GetString() : null);
                var response = new HttpResponseMessage(HttpStatusCode.OK);
                response.Headers.Location = new Uri($"https://session.test/{id}");
                return response;
            }

            if (path == "/drive/v3/files" && request.Method == HttpMethod.Get)
            {
                var q = query["q"]!;
                var parent = Regex.Match(q, "^'(?<p>[^']+)' in parents").Groups["p"].Value;
                var name = Regex.Match(q, "name = '(?<n>(?:[^'\\\\]|\\\\.)*)'").Groups["n"].Value.Replace("\\'", "'").Replace("\\\\", "\\");
                var folder = q.Contains("mimeType = 'application/vnd.google-apps.folder'");
                var anyChild = !q.Contains(" name = ");
                var files = Items.Values
                    .Where(i => i.Parent == parent && !i.Trashed && (anyChild || (i.Name == name && i.IsFolder == folder)))
                    .Select(i => new { id = i.Id });
                return Json(new { files });
            }

            if (path == "/drive/v3/files" && request.Method == HttpMethod.Post)
            {
                using var meta = JsonDocument.Parse(body);
                var item = new Item
                {
                    Id = NewId(),
                    Name = meta.RootElement.GetProperty("name").GetString()!,
                    Parent = meta.RootElement.GetProperty("parents")[0].GetString()!,
                    IsFolder = true
                };
                Items[item.Id] = item;
                return Json(new { id = item.Id });
            }

            var copy = Regex.Match(path, "^/drive/v3/files/(?<id>[^/]+)/copy$");
            if (copy.Success)
            {
                if (!Items.TryGetValue(copy.Groups["id"].Value, out var source)) return NotFound();
                using var meta = JsonDocument.Parse(body);
                var item = new Item
                {
                    Id = NewId(),
                    Name = meta.RootElement.GetProperty("name").GetString()!,
                    Parent = meta.RootElement.GetProperty("parents")[0].GetString()!,
                    Data = source.Data
                };
                Items[item.Id] = item;
                return Json(new { id = item.Id });
            }

            var file = Regex.Match(path, "^/drive/v3/files/(?<id>[^/]+)$");
            if (!file.Success || !Items.TryGetValue(file.Groups["id"].Value, out var found) || found.Trashed)
                return NotFound();

            if (request.Method == HttpMethod.Patch)
            {
                found.Trashed = true;
                return Json(new { id = found.Id });
            }

            return query["alt"] == "media" ? Range(request, found.Data) : Json(new { size = found.Data.Length.ToString() });
        }

        private static string NewId() => Guid.NewGuid().ToString("N")[..12];
    }
}
