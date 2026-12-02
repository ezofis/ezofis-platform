using System.Net;
using System.Net.Http.Headers;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage.Cloud;

/// <summary>A cloud folder's binding + its connector (settings and token), loaded once per call.</summary>
internal sealed class CloudContext
{
    public CloudContext(StorageBinding binding, StorageConnectorInfo connector)
    {
        Binding = binding;
        Connector = connector;
        AccessToken = connector.AccessToken;
    }

    public StorageBinding Binding { get; }
    public StorageConnectorInfo Connector { get; }
    public string? AccessToken { get; set; }
    public Guid ConnectorId => Connector.Id;
}

/// <summary>
/// Shared plumbing for GCP / OneDrive / Google Drive: binding + connector lookup, authorised HTTP with retries on
/// throttling and a token refresh on 401, and one mapping from provider errors to storage errors.
/// </summary>
internal abstract class CloudStorageProviderBase : IStorageProvider
{
    private const int MaxAttempts = 3;

    private readonly StorageBindingResolver _bindings;
    private readonly IStorageConnectorAccess _connectors;
    private readonly IHttpClientFactory _httpClientFactory;

    protected CloudStorageProviderBase(
        StorageBindingResolver bindings,
        IStorageConnectorAccess connectors,
        IHttpClientFactory httpClientFactory)
    {
        _bindings = bindings;
        _connectors = connectors;
        _httpClientFactory = httpClientFactory;
    }

    public abstract string Code { get; }

    public bool CanRead => true;

    /// <summary>False when the provider authenticates without the connector's OAuth token (GCP service account).</summary>
    protected virtual bool UsesOAuthToken(StorageConnectorInfo connector) => true;

    public abstract Task<string> SaveAsync(Guid tenantId, StorageRef storage, string relativePath, Stream content, CancellationToken cancellationToken);
    public abstract Task<byte[]> ReadRangeAsync(Guid tenantId, StorageRef storage, string relativePath, long offset, int length, CancellationToken cancellationToken);
    public abstract Task DeleteAsync(Guid tenantId, StorageRef storage, string relativePath, CancellationToken cancellationToken);
    public abstract Task<string> CopyAsync(Guid tenantId, StorageRef storage, string sourceRelativePath, string destinationRelativePath, CancellationToken cancellationToken);

    /// <inheritdoc cref="IStorageProvider.DeleteFolderIfEmptyAsync"/>
    public virtual Task<bool> DeleteFolderIfEmptyAsync(Guid tenantId, StorageRef storage, string folderRelativePath, CancellationToken cancellationToken) =>
        Task.FromResult(false);

    /// <summary>File size in bytes; throws <see cref="FileNotFoundException"/> when missing.</summary>
    protected abstract Task<long> GetSizeAsync(CloudContext context, string relativePath, CancellationToken cancellationToken);

    /// <summary>One ranged read (<paramref name="length"/> bytes or fewer at the end of the file).</summary>
    protected abstract Task<byte[]> ReadRangeCoreAsync(CloudContext context, string relativePath, long offset, int length, CancellationToken cancellationToken);

    /// <summary>Seekable stream with a known length, read in ranges: the PDF viewer only pulls the pages it shows.</summary>
    public async Task<Stream> OpenReadAsync(Guid tenantId, StorageRef storage, string relativePath, CancellationToken cancellationToken)
    {
        var context = await GetContextAsync(storage, cancellationToken);
        var size = await GetSizeAsync(context, relativePath, cancellationToken);
        return new RangeReadStream(size, (offset, count, ct) => ReadRangeCoreAsync(context, relativePath, offset, count, ct));
    }

    protected async Task<CloudContext> GetContextAsync(StorageRef storage, CancellationToken cancellationToken)
    {
        var binding = await _bindings.ResolveAsync(storage, cancellationToken);
        if (!string.Equals(binding.Code, Code, StringComparison.Ordinal))
            throw new InvalidOperationException($"Storage binding is {binding.Code}, not {Code}.");

        var connectorId = StorageBindingResolver.RequireConnector(binding);
        var info = await _connectors.GetAsync(connectorId, withAccessToken: false, cancellationToken);
        if (UsesOAuthToken(info))
            info = await _connectors.GetAsync(connectorId, withAccessToken: true, cancellationToken);
        return new CloudContext(binding, info);
    }

    /// <summary>Token for the Authorization header. GCP overrides this for service-account keys.</summary>
    protected virtual Task<string> GetAccessTokenAsync(CloudContext context, bool forceRefresh, CancellationToken cancellationToken)
    {
        if (forceRefresh || string.IsNullOrWhiteSpace(context.AccessToken))
            return RefreshOAuthTokenAsync(context, cancellationToken);
        return Task.FromResult(context.AccessToken!);
    }

    private async Task<string> RefreshOAuthTokenAsync(CloudContext context, CancellationToken cancellationToken)
    {
        context.AccessToken = await _connectors.RefreshAccessTokenAsync(context.ConnectorId, cancellationToken);
        return context.AccessToken;
    }

    protected HttpClient CreateClient()
    {
        var client = _httpClientFactory.CreateClient("repository-cloud-storage");
        client.Timeout = Timeout.InfiniteTimeSpan; // large uploads; callers' cancellation tokens bound the time
        return client;
    }

    /// <summary>
    /// Sends an authorised request. Retries 429/5xx (honouring Retry-After) when <paramref name="build"/> can
    /// rebuild the request, and retries once with a fresh token after a 401. The caller owns the response.
    /// </summary>
    protected async Task<HttpResponseMessage> SendAsync(
        CloudContext context,
        Func<HttpRequestMessage> build,
        CancellationToken cancellationToken,
        bool retryable = true,
        bool authorize = true)
    {
        using var client = CreateClient();
        var refreshed = false;
        for (var attempt = 1; ; attempt++)
        {
            var request = build();
            if (authorize)
            {
                var token = await GetAccessTokenAsync(context, forceRefresh: false, cancellationToken);
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            }

            var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);

            if (response.StatusCode == HttpStatusCode.Unauthorized && authorize && !refreshed)
            {
                response.Dispose();
                refreshed = true;
                await GetAccessTokenAsync(context, forceRefresh: true, cancellationToken);
                if (!retryable)
                    throw new StorageAuthExpiredException(Code, context.ConnectorId, "the provider refused the access token");
                attempt--;
                continue;
            }

            if (retryable && attempt < MaxAttempts && IsTransient(response.StatusCode))
            {
                var delay = RetryDelay(response, attempt);
                response.Dispose();
                await Task.Delay(delay, cancellationToken);
                continue;
            }

            return response;
        }
    }

    /// <summary>Throws the storage error for a failed response; returns for success.</summary>
    protected async Task EnsureSuccessAsync(HttpResponseMessage response, CloudContext context, string what, string? path, CancellationToken cancellationToken)
    {
        if (response.IsSuccessStatusCode)
            return;

        var body = await ReadErrorBodyAsync(response, cancellationToken);
        var status = (int)response.StatusCode;

        if (response.StatusCode == HttpStatusCode.NotFound)
            throw new FileNotFoundException($"This file was removed from {StorageProviderNames.Display(Code)}.", path);

        if (status == 507 || ContainsAny(body, "quotaExceeded", "storageQuotaExceeded", "insufficientStorage", "quotaLimitReached"))
            throw new StorageQuotaException(Code);

        if (response.StatusCode == HttpStatusCode.Unauthorized
            || ContainsAny(body, "invalid_grant", "InvalidAuthenticationToken", "authError"))
            throw new StorageAuthExpiredException(Code, context.ConnectorId);

        if (response.StatusCode == HttpStatusCode.Forbidden)
            throw new InvalidOperationException(
                $"{StorageProviderNames.Display(Code)} refused {what}: the connected account has no permission. {body}".Trim());

        throw new InvalidOperationException(
            $"{StorageProviderNames.Display(Code)} {what} failed ({status}). {body}".Trim());
    }

    protected static bool IsTransient(HttpStatusCode status) =>
        status == HttpStatusCode.TooManyRequests || (int)status >= 500;

    private static TimeSpan RetryDelay(HttpResponseMessage response, int attempt)
    {
        var retryAfter = response.Headers.RetryAfter;
        TimeSpan? fromHeader = retryAfter?.Delta
            ?? (retryAfter?.Date is { } date ? date - DateTimeOffset.UtcNow : null);
        var delay = fromHeader ?? TimeSpan.FromSeconds(Math.Pow(2, attempt));
        if (delay < TimeSpan.Zero) delay = TimeSpan.Zero;
        return delay > TimeSpan.FromSeconds(30) ? TimeSpan.FromSeconds(30) : delay;
    }

    private static async Task<string> ReadErrorBodyAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        try
        {
            var body = await response.Content.ReadAsStringAsync(cancellationToken);
            body = body.Replace('\n', ' ').Replace('\r', ' ').Trim();
            return body.Length > 300 ? body[..300] : body;
        }
        catch (Exception)
        {
            return string.Empty;
        }
    }

    private static bool ContainsAny(string text, params string[] needles) =>
        needles.Any(n => text.Contains(n, StringComparison.OrdinalIgnoreCase));

    /// <summary>A stream the HTTP content can be rebuilt from on retry: seekable as is, else spooled to a temp file.</summary>
    protected static async Task<Stream> EnsureSeekableAsync(Stream content, CancellationToken cancellationToken)
    {
        if (content.CanSeek)
            return content;

        var temp = new FileStream(
            Path.Combine(Path.GetTempPath(), $"ezofis-upload-{Guid.NewGuid():N}.tmp"),
            FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 1024 * 1024,
            FileOptions.DeleteOnClose | FileOptions.Asynchronous);
        await content.CopyToAsync(temp, 1024 * 1024, cancellationToken);
        temp.Position = 0;
        return temp;
    }
}
