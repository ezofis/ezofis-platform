using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Services.Mcp;

namespace SaaSApp.Api.Services.OAuth;

/// <summary>An OAuth refusal: HTTP status, the OAuth error code and a plain sentence.</summary>
public sealed record OAuthError(string Error, string Description, int Status = StatusCodes.Status400BadRequest);

public sealed record OAuthResult<T>(T? Value, OAuthError? Error) where T : class
{
    public static OAuthResult<T> Ok(T value) => new(value, null);
    public static OAuthResult<T> Fail(string error, string description, int status = StatusCodes.Status400BadRequest) =>
        new(null, new OAuthError(error, description, status));
}

/// <summary>The parameters of an authorization request, as the client put them in the browser's address.</summary>
public sealed record OAuthAuthorizeRequest(
    string? ResponseType, string? ClientId, string? RedirectUri, string? CodeChallenge, string? CodeChallengeMethod,
    string? Scope, string? Resource, string? State);

/// <summary>A checked authorization request.</summary>
public sealed record OAuthAuthorization(OAuthClient Client, string RedirectUri, string CodeChallenge, string Resource, IReadOnlyList<string> Scopes, string? State);

public sealed record OAuthTokenRequest(
    string? GrantType, string? ClientId, string? Code, string? RedirectUri, string? CodeVerifier, string? RefreshToken, string? Resource);

public sealed record OAuthTokens(string AccessToken, int ExpiresIn, string RefreshToken, string Scope);

/// <summary>
/// The EZOFIS authorization server for MCP (design 4.6): public clients that register themselves, authorization code with
/// PKCE S256, one resource, opaque tokens stored as hashes, rotating refresh tokens. A connection is one person in one
/// organization, like an MCP key, and every call is still checked by the MCP rules.
/// </summary>
public sealed class OAuthService
{
    private readonly IOAuthStore _store;
    private readonly IOAuthPeople _people;
    private readonly OAuthRevocations _revocations;
    private readonly IOptionsMonitor<OAuthOptions> _options;
    private readonly IOptionsMonitor<McpOptions> _mcp;
    private readonly TimeProvider _clock;
    private readonly ILogger<OAuthService> _logger;

    public OAuthService(
        IOAuthStore store,
        IOAuthPeople people,
        OAuthRevocations revocations,
        IOptionsMonitor<OAuthOptions> options,
        IOptionsMonitor<McpOptions> mcp,
        ILogger<OAuthService> logger,
        TimeProvider? clock = null)
    {
        _store = store;
        _people = people;
        _revocations = revocations;
        _options = options;
        _mcp = mcp;
        _logger = logger;
        _clock = clock ?? TimeProvider.System;
    }

    /// <summary>OAuth is on only with its own switch, MCP's platform switch and both addresses.</summary>
    public bool Enabled => _options.CurrentValue.Configured && _mcp.CurrentValue.Enabled;

    private DateTime Now => _clock.GetUtcNow().UtcDateTime;

    public async Task<OAuthResult<OAuthClient>> RegisterAsync(
        string? name, IReadOnlyList<string>? redirectUris, string? authMethod, CancellationToken ct)
    {
        if (redirectUris is not { Count: > 0 and <= OAuthRules.MaxRedirectUris } || !redirectUris.All(OAuthRules.IsAllowedRedirectUri))
            return OAuthResult<OAuthClient>.Fail("invalid_redirect_uri",
                $"Send 1 to {OAuthRules.MaxRedirectUris} redirect_uris, each https or http on this computer, without a fragment.");
        if (!string.IsNullOrEmpty(authMethod) && authMethod != "none")
            return OAuthResult<OAuthClient>.Fail("invalid_client_metadata", "Only public clients are supported (token_endpoint_auth_method none).");

        var client = new OAuthClient(OAuthRules.NewSecret(OAuthRules.ClientPrefix)[..38], OAuthRules.CleanClientName(name),
            redirectUris.Distinct(StringComparer.Ordinal).ToList(), Now);
        await _store.AddClientAsync(client, ct);
        return OAuthResult<OAuthClient>.Ok(client);
    }

    /// <summary>
    /// Checks an authorization request. A bad one is never redirected anywhere: the consent page shows the error, so this
    /// server cannot be used to send a browser to an address of an attacker's choice.
    /// </summary>
    public async Task<OAuthResult<OAuthAuthorization>> ValidateAsync(OAuthAuthorizeRequest request, CancellationToken ct)
    {
        static OAuthResult<OAuthAuthorization> Bad(string error, string description) => OAuthResult<OAuthAuthorization>.Fail(error, description);

        var client = string.IsNullOrEmpty(request.ClientId) ? null : await _store.GetClientAsync(request.ClientId, ct);
        if (client is null)
            return Bad("invalid_client", "This app is not registered with EZOFIS. Start the connection again from the app.");
        if (!OAuthRules.RedirectMatches(client.RedirectUris, request.RedirectUri))
            return Bad("invalid_redirect_uri", "The app asked to be sent to an address it did not register.");
        if (request.ResponseType != "code")
            return Bad("unsupported_response_type", "Only the authorization code flow is supported.");
        if (request.CodeChallengeMethod != "S256" || !OAuthRules.IsChallenge(request.CodeChallenge))
            return Bad("invalid_request", "PKCE with code_challenge_method S256 is required.");
        var resource = _options.CurrentValue.ResourceUri!;
        if (!SameResource(request.Resource, resource))
            return Bad("invalid_target", "The app did not ask for the EZOFIS MCP server.");
        if (request.State is { Length: > OAuthRules.MaxStateLength })
            return Bad("invalid_request", "state is too long.");

        return OAuthResult<OAuthAuthorization>.Ok(new OAuthAuthorization(
            client, request.RedirectUri!, request.CodeChallenge!, resource, OAuthRules.OfferedScopes(request.Scope), request.State));
    }

    /// <summary>The person said no: where to send the browser.</summary>
    public string DenyRedirect(OAuthAuthorization authorization) =>
        Redirect(authorization, ("error", "access_denied"));

    /// <summary>The person approved: makes a code and returns where to send the browser.</summary>
    public async Task<OAuthResult<string>> ApproveAsync(
        OAuthAuthorization authorization, Guid tenantId, string email, string scope, bool noticeAcknowledged, CancellationToken ct)
    {
        if (!authorization.Scopes.Contains(scope))
            return OAuthResult<string>.Fail("invalid_scope", "The app did not ask for that access.");
        if (!noticeAcknowledged)
            return OAuthResult<string>.Fail("notice_not_acknowledged", "Read and acknowledge the notice about data sent to AI providers.");
        if (await _people.CheckAsync(tenantId, email, scope, ct) is { } problem)
            return OAuthResult<string>.Fail(problem.Error, problem.Message, problem.Status);

        var code = OAuthRules.NewSecret(OAuthRules.CodePrefix);
        await _store.AddCodeAsync(new OAuthCode(
            OAuthRules.Hash(code), authorization.Client.ClientId, tenantId, email, scope, authorization.RedirectUri,
            authorization.CodeChallenge, authorization.Resource, Now.AddSeconds(Math.Clamp(_options.CurrentValue.CodeSeconds, 30, 600))), ct);
        _logger.LogInformation("OAuth consent given in tenant {TenantId} to client {ClientId}, scope {Scope}", tenantId, authorization.Client.ClientId, scope);
        return OAuthResult<string>.Ok(Redirect(authorization, ("code", code)));
    }

    public Task<OAuthResult<OAuthTokens>> TokenAsync(OAuthTokenRequest request, CancellationToken ct) =>
        request.GrantType switch
        {
            "authorization_code" => ExchangeCodeAsync(request, ct),
            "refresh_token" => RefreshAsync(request, ct),
            _ => Task.FromResult(OAuthResult<OAuthTokens>.Fail("unsupported_grant_type", "Use authorization_code or refresh_token."))
        };

    private async Task<OAuthResult<OAuthTokens>> ExchangeCodeAsync(OAuthTokenRequest request, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(request.Code) || string.IsNullOrEmpty(request.ClientId))
            return OAuthResult<OAuthTokens>.Fail("invalid_request", "code and client_id are required.");

        var grantId = Guid.NewGuid();
        // Used up whatever happens next: a code gets one try.
        var take = await _store.TakeCodeAsync(OAuthRules.Hash(request.Code), grantId, ct);
        if (take.Code is not { } code)
        {
            if (take.ReplayedGrantId is { } replayed)
                await RevokeAsync(replayed, "code_reused", ct);
            return InvalidGrant();
        }

        if (code.ExpiresAtUtc <= Now
            || code.ClientId != request.ClientId
            || code.RedirectUri != request.RedirectUri
            || !OAuthRules.VerifyPkce(request.CodeVerifier, code.CodeChallenge))
            return InvalidGrant();
        if (!ResourceStillValid(request.Resource, code.Resource))
            return OAuthResult<OAuthTokens>.Fail("invalid_target", "The resource does not match.");

        var client = await _store.GetClientAsync(code.ClientId, ct);
        if (client is null || !await StillAllowedAsync(code.TenantId, code.Email, code.Scope, ct))
            return InvalidGrant();

        var options = _options.CurrentValue;
        var now = Now;
        var expires = now.AddDays(Math.Clamp(options.ConnectionDays, 1, 90));
        var grant = new OAuthGrant(grantId, code.ClientId, client.Name, code.TenantId, code.Email, code.Scope, code.Resource,
            now, expires, null, AccessExpiry(now, expires));
        var access = OAuthRules.NewSecret(OAuthRules.AccessPrefix);
        var refresh = OAuthRules.NewSecret(OAuthRules.RefreshPrefix);
        await _store.AddGrantAsync(grant, OAuthRules.Hash(access), OAuthRules.Hash(refresh), ct);
        return OAuthResult<OAuthTokens>.Ok(Tokens(access, refresh, grant.Scope, grant.AccessExpiresAtUtc));
    }

    private async Task<OAuthResult<OAuthTokens>> RefreshAsync(OAuthTokenRequest request, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(request.RefreshToken) || string.IsNullOrEmpty(request.ClientId))
            return OAuthResult<OAuthTokens>.Fail("invalid_request", "refresh_token and client_id are required.");

        var oldHash = OAuthRules.Hash(request.RefreshToken);
        var grant = await _store.FindByRefreshHashAsync(oldHash, ct);
        if (grant is null)
        {
            if (await _store.FindByUsedRefreshHashAsync(oldHash, ct) is { } reused)
                await RevokeAsync(reused, "refresh_reused", ct);
            return InvalidGrant();
        }

        if (grant.ClientId != request.ClientId || grant.ExpiresAtUtc <= Now)
            return InvalidGrant();
        if (!ResourceStillValid(request.Resource, grant.Resource))
            return OAuthResult<OAuthTokens>.Fail("invalid_target", "The resource does not match.");
        // Not revoked: switching MCP back on brings connections back, as it does keys.
        if (!await StillAllowedAsync(grant.TenantId, grant.Email, grant.Scope, ct))
            return InvalidGrant();

        var access = OAuthRules.NewSecret(OAuthRules.AccessPrefix);
        var refresh = OAuthRules.NewSecret(OAuthRules.RefreshPrefix);
        var accessExpires = AccessExpiry(Now, grant.ExpiresAtUtc);
        if (!await _store.RotateAsync(grant.Id, oldHash, OAuthRules.Hash(access), accessExpires, OAuthRules.Hash(refresh), ct))
            return InvalidGrant();
        // The previous access token stops at once on this instance and within the cache time on others.
        _revocations.Rotated(grant.Id);
        return OAuthResult<OAuthTokens>.Ok(Tokens(access, refresh, grant.Scope, accessExpires));
    }

    /// <summary>RFC 7009: revokes the connection of an access or refresh token of this client. Silent otherwise.</summary>
    public async Task RevokeTokenAsync(string? token, string? clientId, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(token) || string.IsNullOrEmpty(clientId))
            return;
        var hash = OAuthRules.Hash(token);
        var grant = await _store.FindByRefreshHashAsync(hash, ct) ?? await _store.FindByAccessHashAsync(hash, ct);
        if (grant is not null && grant.ClientId == clientId)
            await RevokeAsync(grant.Id, "client", ct);
    }

    public Task<IReadOnlyList<OAuthGrant>> ConnectionsAsync(Guid tenantId, string? email, CancellationToken ct) =>
        _store.ListAsync(tenantId, email, ct);

    /// <summary>
    /// Revokes connections of one organization: one by id, or all. With <paramref name="email"/> only that person's.
    /// Returns how many.
    /// </summary>
    public async Task<int> RevokeConnectionsAsync(Guid tenantId, string? email, Guid? id, string reason, CancellationToken ct)
    {
        var count = 0;
        foreach (var grant in await _store.ListAsync(tenantId, email, ct))
        {
            if (id is { } wanted && grant.Id != wanted)
                continue;
            if (await RevokeAsync(grant.Id, reason, ct))
                count++;
        }

        return count;
    }

    private async Task<bool> RevokeAsync(Guid grantId, string reason, CancellationToken ct)
    {
        var revoked = await _store.RevokeAsync(grantId, reason, ct);
        _revocations.Revoked(grantId);
        if (revoked)
            _logger.LogInformation("OAuth connection {GrantId} revoked: {Reason}", grantId, reason);
        return revoked;
    }

    private async Task<bool> StillAllowedAsync(Guid tenantId, string email, string scope, CancellationToken ct)
    {
        // A read-only organization still lets an older read-write connection refresh: calls are limited to reads anyway.
        var problem = await _people.CheckAsync(tenantId, email, scope, ct);
        if (problem is not null && problem.Error != "read_only_key")
            return false;
        return await _people.SignInTokenAsync(tenantId, email, ct) is not null;
    }

    private DateTime AccessExpiry(DateTime now, DateTime connectionExpires)
    {
        var expires = now.AddMinutes(Math.Clamp(_options.CurrentValue.AccessTokenMinutes, 5, 60));
        return expires < connectionExpires ? expires : connectionExpires;
    }

    private OAuthTokens Tokens(string access, string refresh, string scope, DateTime accessExpires) =>
        new(access, Math.Max(1, (int)(accessExpires - Now).TotalSeconds), refresh, scope);

    /// <summary>The token request may leave the resource out, but never name another one; the stored one must still be ours.</summary>
    private bool ResourceStillValid(string? requested, string stored) =>
        SameResource(stored, _options.CurrentValue.ResourceUri) && (string.IsNullOrEmpty(requested) || SameResource(requested, stored));

    private static bool SameResource(string? a, string? b) =>
        a is not null && b is not null && string.Equals(a.TrimEnd('/'), b.TrimEnd('/'), StringComparison.Ordinal);

    private static OAuthResult<OAuthTokens> InvalidGrant() =>
        OAuthResult<OAuthTokens>.Fail("invalid_grant", "The code or refresh token is not valid any more. Connect again.");

    private string Redirect(OAuthAuthorization authorization, (string Key, string Value) result)
    {
        var query = new Dictionary<string, string?> { [result.Key] = result.Value };
        if (authorization.State is not null)
            query["state"] = authorization.State;
        query["iss"] = _options.CurrentValue.IssuerOrigin; // RFC 9207
        return QueryHelpers.AddQueryString(authorization.RedirectUri, query);
    }
}
