using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services.ConnectorAdapters;

/// <summary>
/// Xero sign-in (OAuth 2.0). Xero's token endpoint takes the app's keys as HTTP Basic auth, and one sign-in can open
/// several Xero organisations: after the sign-in the first connected organisation's tenant id (GET /connections) is kept
/// as the connector's external account id, and every Accounting API call sends it as the <c>xero-tenant-id</c> header.
/// Records (purchase orders, contacts) are read by <c>XeroRecordProvider</c>. Read only.
/// </summary>
internal sealed class XeroConnectorAdapter : ConnectorProviderAdapterBase
{
    internal const string Code = "XERO";
    internal const string ConnectionsUrl = "https://api.xero.com/connections";

    public XeroConnectorAdapter(IHttpClientFactory httpClientFactory) : base(httpClientFactory) { }

    public override string ProviderCode => Code;
    public override bool SupportsFiles => false;
    public override bool SupportsGmail => false;

    public override string BuildAuthorizeUrl(ConnectorProviderConfig config, string state)
    {
        var query = new Dictionary<string, string>
        {
            ["response_type"] = "code",
            ["client_id"] = config.ClientId,
            ["redirect_uri"] = config.RedirectUri,
            ["state"] = state,
        };
        if (!string.IsNullOrWhiteSpace(config.Scopes))
            query["scope"] = config.Scopes;
        return AppendQuery(config.AuthUrl, query);
    }

    public override async Task<ConnectorOAuthTokenResult> ExchangeCodeAsync(
        ConnectorProviderConfig config,
        string code,
        CancellationToken cancellationToken = default)
    {
        var token = await RequestXeroTokenAsync(config, new Dictionary<string, string>
        {
            ["grant_type"] = "authorization_code",
            ["code"] = code,
            ["redirect_uri"] = config.RedirectUri,
        }, cancellationToken);
        var tenantId = await FirstTenantIdAsync(token.AccessToken, cancellationToken)
            ?? throw new InvalidOperationException("The Xero sign-in opened no organisation. Sign in again and choose an organisation.");
        return token with { ExternalAccountId = tenantId };
    }

    public override async Task<ConnectorOAuthTokenResult> RefreshTokenAsync(
        ConnectorProviderConfig config,
        string refreshToken,
        CancellationToken cancellationToken = default)
    {
        // Xero rotates refresh tokens: the answer carries the new one, which must replace the old.
        var result = await RequestXeroTokenAsync(config, new Dictionary<string, string>
        {
            ["grant_type"] = "refresh_token",
            ["refresh_token"] = refreshToken,
        }, cancellationToken);
        return result with { RefreshToken = result.RefreshToken ?? refreshToken };
    }

    private async Task<ConnectorOAuthTokenResult> RequestXeroTokenAsync(
        ConnectorProviderConfig config,
        Dictionary<string, string> form,
        CancellationToken cancellationToken)
    {
        using var client = CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Post, config.TokenUrl)
        {
            Content = new FormUrlEncodedContent(form),
        };
        request.Headers.Authorization = BasicAuth(config.ClientId, config.ClientSecret);
        using var response = await client.SendAsync(request, cancellationToken);
        var body = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException($"Xero token endpoint failed ({(int)response.StatusCode}): {body}");
        return ParseToken(body);
    }

    private async Task<string?> FirstTenantIdAsync(string accessToken, CancellationToken cancellationToken)
    {
        using var client = CreateClient();
        using var request = AuthorizedGet(ConnectionsUrl, accessToken);
        using var response = await client.SendAsync(request, cancellationToken);
        var body = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException($"Xero connections failed ({(int)response.StatusCode}): {body}");
        return FirstOrganisationTenantId(body);
    }

    internal static AuthenticationHeaderValue BasicAuth(string clientId, string clientSecret) =>
        new("Basic", Convert.ToBase64String(Encoding.UTF8.GetBytes($"{clientId}:{clientSecret}")));

    internal static ConnectorOAuthTokenResult ParseToken(string body)
    {
        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement;
        var access = root.TryGetProperty("access_token", out var a) ? a.GetString() : null;
        if (string.IsNullOrWhiteSpace(access))
            throw new InvalidOperationException("Xero token response has no access_token.");
        var refresh = root.TryGetProperty("refresh_token", out var r) ? r.GetString() : null;
        DateTime? expires = root.TryGetProperty("expires_in", out var e) && e.TryGetInt32(out var seconds)
            ? DateTime.UtcNow.AddSeconds(seconds)
            : null;
        return new ConnectorOAuthTokenResult(access, refresh, expires, null, null);
    }

    /// <summary>The tenant id of the first organisation in a GET /connections answer (a JSON array); null when there is none.</summary>
    internal static string? FirstOrganisationTenantId(string body)
    {
        using var doc = JsonDocument.Parse(body);
        if (doc.RootElement.ValueKind != JsonValueKind.Array)
            return null;
        string? first = null;
        foreach (var c in doc.RootElement.EnumerateArray())
        {
            var id = c.TryGetProperty("tenantId", out var t) ? t.GetString() : null;
            if (string.IsNullOrWhiteSpace(id))
                continue;
            var type = c.TryGetProperty("tenantType", out var tt) ? tt.GetString() : null;
            if (string.Equals(type, "ORGANISATION", StringComparison.OrdinalIgnoreCase))
                return id;
            first ??= id;
        }
        return first;
    }
}
