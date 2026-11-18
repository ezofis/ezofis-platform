using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage.Cloud;

/// <summary>
/// Google Cloud Storage (JSON API). Connector ConfigJson: <c>{"bucket":"…","prefix":"…","serviceAccountKey":"{…}"}</c>.
/// Auth: the service-account key (recommended: a key with Storage Object Admin on that one bucket), or, without a
/// key, the connector's OAuth token (the older GCP connect flow). Object name = prefix + logical repository path.
/// </summary>
internal sealed class GcsStorageProvider : CloudStorageProviderBase
{
    private const string ApiBase = "https://storage.googleapis.com/storage/v1";
    private const string UploadBase = "https://storage.googleapis.com/upload/storage/v1";
    private const string Scope = "https://www.googleapis.com/auth/devstorage.read_write";

    /// <summary>Service-account access tokens by key (client_email + key hash); about an hour each.</summary>
    private static readonly ConcurrentDictionary<string, (string Token, DateTimeOffset ExpiresAt)> ServiceAccountTokens = new();

    private readonly GcpPlatformAccount? _platformAccount;

    public GcsStorageProvider(
        StorageBindingResolver bindings,
        IStorageConnectorAccess connectors,
        IHttpClientFactory httpClientFactory,
        GcpPlatformAccount? platformAccount = null)
        : base(bindings, connectors, httpClientFactory)
    {
        _platformAccount = platformAccount;
    }

    public override string Code => StorageProviderNames.Gcp;

    protected override bool UsesOAuthToken(StorageConnectorInfo connector) =>
        !GcpPlatformAccount.IsUsedBy(connector.ConfigJson)
        && string.IsNullOrWhiteSpace(CloudPaths.ReadSetting(connector.ConfigJson, "serviceAccountKey"));

    protected override async Task<string> GetAccessTokenAsync(CloudContext context, bool forceRefresh, CancellationToken cancellationToken)
    {
        // The customer granted EZOFIS's own service account on the bucket: sign in with the server's key.
        var keyJson = GcpPlatformAccount.IsUsedBy(context.Connector.ConfigJson)
            ? _platformAccount?.KeyJson
                ?? throw new InvalidOperationException(
                    "EZOFIS's Google service account is not set up on this server (RepositoryStorage:GcpServiceAccountKey).")
            : CloudPaths.ReadSetting(context.Connector.ConfigJson, "serviceAccountKey");
        if (string.IsNullOrWhiteSpace(keyJson))
            return await base.GetAccessTokenAsync(context, forceRefresh, cancellationToken);

        var key = ServiceAccountKey.Parse(keyJson);
        if (!forceRefresh
            && ServiceAccountTokens.TryGetValue(key.CacheKey, out var cached)
            && cached.ExpiresAt > DateTimeOffset.UtcNow.AddMinutes(5))
            return cached.Token;

        using var client = CreateClient();
        HttpResponseMessage response;
        for (var attempt = 1; ; attempt++)
        {
            using var form = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "urn:ietf:params:oauth:grant-type:jwt-bearer",
                ["assertion"] = key.CreateAssertion(Scope, DateTimeOffset.UtcNow)
            });
            response = await client.PostAsync(key.TokenUri, form, cancellationToken);
            // Throttling or a Google outage is not a bad key: wait and try again.
            if (attempt < 3 && IsTransient(response.StatusCode))
            {
                response.Dispose();
                await Task.Delay(TimeSpan.FromSeconds(attempt), cancellationToken);
                continue;
            }
            break;
        }

        using var _ = response;
        var body = await response.Content.ReadAsStringAsync(cancellationToken);
        if (response.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
            throw new StorageAuthExpiredException(Code, context.ConnectorId,
                $"the service-account key was refused ({(int)response.StatusCode})");
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException($"Google sign-in for GCP Storage failed ({(int)response.StatusCode}). Try again later.");

        using var doc = JsonDocument.Parse(body);
        var token = doc.RootElement.GetProperty("access_token").GetString()
            ?? throw new InvalidOperationException("Google token response had no access_token.");
        var seconds = doc.RootElement.TryGetProperty("expires_in", out var exp) && exp.TryGetInt32(out var s) ? s : 3600;
        ServiceAccountTokens[key.CacheKey] = (token, DateTimeOffset.UtcNow.AddSeconds(seconds));
        return token;
    }

    public override async Task<string> SaveAsync(Guid tenantId, StorageRef storage, string relativePath, Stream content, CancellationToken cancellationToken)
    {
        var context = await GetContextAsync(storage, cancellationToken);
        var (bucket, name) = Locate(context, relativePath);
        var body = await EnsureSeekableAsync(content, cancellationToken);
        var start = body.Position;
        try
        {
            using var response = await SendAsync(context, () =>
            {
                body.Position = start;
                var request = new HttpRequestMessage(HttpMethod.Post,
                    $"{UploadBase}/b/{Uri.EscapeDataString(bucket)}/o?uploadType=media&name={Uri.EscapeDataString(name)}");
                var streamContent = new StreamContent(new NonDisposingStream(body), 1024 * 1024);
                streamContent.Headers.ContentType = new MediaTypeHeaderValue(CloudPaths.ContentTypeFor(relativePath));
                streamContent.Headers.ContentLength = body.Length - start;
                request.Content = streamContent;
                return request;
            }, cancellationToken);
            await EnsureSuccessAsync(response, context, "upload", relativePath, cancellationToken);
        }
        finally
        {
            if (!ReferenceEquals(body, content))
                await body.DisposeAsync();
        }

        return relativePath.Replace('\\', '/');
    }

    protected override async Task<long> GetSizeAsync(CloudContext context, string relativePath, CancellationToken cancellationToken)
    {
        var (bucket, name) = Locate(context, relativePath);
        using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Get,
            $"{ApiBase}/b/{Uri.EscapeDataString(bucket)}/o/{Uri.EscapeDataString(name)}?fields=size"), cancellationToken);
        await EnsureSuccessAsync(response, context, "read", relativePath, cancellationToken);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        var size = doc.RootElement.GetProperty("size");
        return size.ValueKind == JsonValueKind.String ? long.Parse(size.GetString()!) : size.GetInt64();
    }

    public override async Task<byte[]> ReadRangeAsync(Guid tenantId, StorageRef storage, string relativePath, long offset, int length, CancellationToken cancellationToken) =>
        await ReadRangeCoreAsync(await GetContextAsync(storage, cancellationToken), relativePath, offset, length, cancellationToken);

    protected override async Task<byte[]> ReadRangeCoreAsync(CloudContext context, string relativePath, long offset, int length, CancellationToken cancellationToken)
    {
        if (length <= 0)
            return [];
        var (bucket, name) = Locate(context, relativePath);
        using var response = await SendAsync(context, () =>
        {
            var request = new HttpRequestMessage(HttpMethod.Get,
                $"{ApiBase}/b/{Uri.EscapeDataString(bucket)}/o/{Uri.EscapeDataString(name)}?alt=media");
            request.Headers.Range = new RangeHeaderValue(offset, offset + length - 1);
            return request;
        }, cancellationToken);
        if (response.StatusCode == HttpStatusCode.RequestedRangeNotSatisfiable)
            return [];
        await EnsureSuccessAsync(response, context, "read", relativePath, cancellationToken);
        return await response.Content.ReadAsByteArrayAsync(cancellationToken);
    }

    public override async Task DeleteAsync(Guid tenantId, StorageRef storage, string relativePath, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(relativePath))
            return;
        var context = await GetContextAsync(storage, cancellationToken);
        var (bucket, name) = Locate(context, relativePath);
        using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Delete,
            $"{ApiBase}/b/{Uri.EscapeDataString(bucket)}/o/{Uri.EscapeDataString(name)}"), cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
            return;
        await EnsureSuccessAsync(response, context, "delete", relativePath, cancellationToken);
    }

    /// <summary>Server-side rewrite (large objects take several calls); no bytes pass through the API.</summary>
    public override async Task<string> CopyAsync(Guid tenantId, StorageRef storage, string sourceRelativePath, string destinationRelativePath, CancellationToken cancellationToken)
    {
        var context = await GetContextAsync(storage, cancellationToken);
        var (bucket, source) = Locate(context, sourceRelativePath);
        var (_, destination) = Locate(context, destinationRelativePath);
        string? rewriteToken = null;

        for (var round = 0; round < 1000; round++)
        {
            var url = $"{ApiBase}/b/{Uri.EscapeDataString(bucket)}/o/{Uri.EscapeDataString(source)}/rewriteTo/b/{Uri.EscapeDataString(bucket)}/o/{Uri.EscapeDataString(destination)}";
            if (rewriteToken != null)
                url += $"?rewriteToken={Uri.EscapeDataString(rewriteToken)}";

            using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Post, url)
            {
                Content = new StringContent("{}", Encoding.UTF8, "application/json")
            }, cancellationToken);
            await EnsureSuccessAsync(response, context, "copy", sourceRelativePath, cancellationToken);

            using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
            if (doc.RootElement.TryGetProperty("done", out var done) && done.GetBoolean())
                return destinationRelativePath.Replace('\\', '/').TrimStart('/');
            rewriteToken = doc.RootElement.GetProperty("rewriteToken").GetString();
        }

        throw new InvalidOperationException("GCP Storage copy did not finish.");
    }

    /// <summary>Bucket and object name for a logical path (folder root, else connector prefix).</summary>
    internal static (string Bucket, string ObjectName) Locate(CloudContext context, string relativePath)
    {
        var bucket = CloudPaths.Setting(context, "bucket");
        if (string.IsNullOrWhiteSpace(bucket))
            throw new InvalidOperationException("The GCP Storage connector has no bucket set.");
        var prefix = context.Binding.RootPath ?? CloudPaths.Setting(context, "prefix");
        return (bucket.Trim(), CloudPaths.Join(prefix, relativePath));
    }

    /// <summary>Google service-account key JSON (client_email, private_key, token_uri).</summary>
    internal sealed record ServiceAccountKey(string ClientEmail, string PrivateKeyPem, string TokenUri, string CacheKey)
    {
        public static ServiceAccountKey Parse(string json)
        {
            try
            {
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;
                var email = root.GetProperty("client_email").GetString();
                var pem = root.GetProperty("private_key").GetString();
                var tokenUri = root.TryGetProperty("token_uri", out var t) ? t.GetString() : null;
                if (string.IsNullOrWhiteSpace(email) || string.IsNullOrWhiteSpace(pem))
                    throw new InvalidOperationException("The GCP service-account key needs client_email and private_key.");
                var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(pem)))[..16];
                return new ServiceAccountKey(email, pem, string.IsNullOrWhiteSpace(tokenUri) ? "https://oauth2.googleapis.com/token" : tokenUri, $"{email}:{hash}");
            }
            catch (Exception ex) when (ex is JsonException or KeyNotFoundException)
            {
                throw new InvalidOperationException("The GCP service-account key is not valid key JSON.", ex);
            }
        }

        /// <summary>Signed RS256 JWT for the OAuth jwt-bearer grant.</summary>
        public string CreateAssertion(string scope, DateTimeOffset now)
        {
            var header = Base64Url(JsonSerializer.SerializeToUtf8Bytes(new { alg = "RS256", typ = "JWT" }));
            var claims = Base64Url(JsonSerializer.SerializeToUtf8Bytes(new
            {
                iss = ClientEmail,
                scope,
                aud = TokenUri,
                iat = now.ToUnixTimeSeconds(),
                exp = now.AddMinutes(60).ToUnixTimeSeconds()
            }));
            var unsigned = $"{header}.{claims}";
            using var rsa = RSA.Create();
            rsa.ImportFromPem(PrivateKeyPem);
            var signature = rsa.SignData(Encoding.ASCII.GetBytes(unsigned), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            return $"{unsigned}.{Base64Url(signature)}";
        }

        private static string Base64Url(byte[] bytes) =>
            Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }
}

/// <summary>Lets HttpContent read a stream without disposing it, so a retry can send it again.</summary>
internal sealed class NonDisposingStream : Stream
{
    private readonly Stream _inner;

    public NonDisposingStream(Stream inner) => _inner = inner;

    public override bool CanRead => _inner.CanRead;
    public override bool CanSeek => _inner.CanSeek;
    public override bool CanWrite => false;
    public override long Length => _inner.Length;
    public override long Position { get => _inner.Position; set => _inner.Position = value; }
    public override int Read(byte[] buffer, int offset, int count) => _inner.Read(buffer, offset, count);
    public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) => _inner.ReadAsync(buffer, cancellationToken);
    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) => _inner.ReadAsync(buffer, offset, count, cancellationToken);
    public override long Seek(long offset, SeekOrigin origin) => _inner.Seek(offset, origin);
    public override void Flush() { }
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    protected override void Dispose(bool disposing) { }
}
