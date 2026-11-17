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
                    Files[session.Path] = session.Data.ToArray();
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
                Files[itemPath] = body;
                return Json(new { id = "item" }, HttpStatusCode.Created);
            }

            if (op == ":/createUploadSession")
            {
                var id = Guid.NewGuid().ToString("N");
                _sessions[id] = (itemPath, new MemoryStream());
                return Json(new { uploadUrl = $"https://upload.test/{id}" });
            }

            if (request.Method == HttpMethod.Delete)
                return Files.TryRemove(itemPath, out _) ? new HttpResponseMessage(HttpStatusCode.NoContent) : NotFound();

            if (!Files.TryGetValue(itemPath, out var data)) return NotFound();
            return Json(new Dictionary<string, object>
            {
                ["size"] = data.Length,
                ["@microsoft.graph.downloadUrl"] = $"https://download.test/{Uri.EscapeDataString(itemPath)}"
            });
        }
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
                var files = Items.Values
                    .Where(i => i.Parent == parent && i.Name == name && i.IsFolder == folder && !i.Trashed)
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
