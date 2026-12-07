using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.OAuth;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Controllers.OAuth;

/// <summary>
/// The OAuth endpoints a coding assistant calls itself, with no sign-in (design 4.6): server metadata, client
/// registration, token and revocation. Every route answers 404 while OAuth is off. Nothing here is logged with its body.
/// </summary>
[ApiController]
[AllowAnonymous]
public sealed class OAuthController : ControllerBase
{
    private readonly OAuthService _oauth;
    private readonly Microsoft.Extensions.Options.IOptionsMonitor<OAuthOptions> _options;

    public OAuthController(OAuthService oauth, Microsoft.Extensions.Options.IOptionsMonitor<OAuthOptions> options)
    {
        _oauth = oauth;
        _options = options;
    }

    /// <summary>Authorization server metadata (RFC 8414).</summary>
    [HttpGet("/.well-known/oauth-authorization-server")]
    public IActionResult Metadata()
    {
        if (!_oauth.Enabled)
            return NotFound();
        var issuer = _options.CurrentValue.IssuerOrigin!;
        return Ok(new Dictionary<string, object>
        {
            ["issuer"] = issuer,
            ["authorization_endpoint"] = issuer + "/oauth/authorize",
            ["token_endpoint"] = issuer + "/api/oauth/token",
            ["registration_endpoint"] = issuer + "/api/oauth/register",
            ["revocation_endpoint"] = issuer + "/api/oauth/revoke",
            ["response_types_supported"] = new[] { "code" },
            ["response_modes_supported"] = new[] { "query" },
            ["grant_types_supported"] = new[] { "authorization_code", "refresh_token" },
            ["code_challenge_methods_supported"] = new[] { "S256" },
            ["token_endpoint_auth_methods_supported"] = new[] { "none" },
            ["revocation_endpoint_auth_methods_supported"] = new[] { "none" },
            ["scopes_supported"] = new[] { PlaygroundKeyScope.McpRead, PlaygroundKeyScope.Mcp },
            ["authorization_response_iss_parameter_supported"] = true,
            // RFC 9728: the MCP server address. Settings > MCP shows it to people who connect.
            ["protected_resources"] = new[] { _options.CurrentValue.ResourceUri! }
        });
    }

    /// <summary>Dynamic client registration (RFC 7591), public clients only.</summary>
    [HttpPost("/api/oauth/register")]
    [RequestSizeLimit(16 * 1024)]
    public async Task<IActionResult> Register(
        [FromBody] OAuthRegistrationRequest request, [FromServices] OAuthRegistrationLimiter limiter, CancellationToken ct)
    {
        if (!_oauth.Enabled)
            return NotFound();
        if (!limiter.TryAcquire(Source()))
        {
            Response.Headers.RetryAfter = "3600";
            return Error(new OAuthError("too_many_requests", "Too many app registrations. Try again later.", StatusCodes.Status429TooManyRequests));
        }

        var result = await _oauth.RegisterAsync(request.ClientName, request.RedirectUris, request.TokenEndpointAuthMethod, ct);
        if (result.Value is not { } client)
            return Error(result.Error!);
        return StatusCode(StatusCodes.Status201Created, new Dictionary<string, object>
        {
            ["client_id"] = client.ClientId,
            ["client_name"] = client.Name,
            ["redirect_uris"] = client.RedirectUris,
            ["token_endpoint_auth_method"] = "none",
            ["grant_types"] = new[] { "authorization_code", "refresh_token" },
            ["response_types"] = new[] { "code" }
        });
    }

    [HttpPost("/api/oauth/token")]
    [Consumes("application/x-www-form-urlencoded")]
    [RequestSizeLimit(16 * 1024)]
    public async Task<IActionResult> Token(CancellationToken ct)
    {
        if (!_oauth.Enabled)
            return NotFound();
        var form = await Request.ReadFormAsync(ct);
        var result = await _oauth.TokenAsync(new OAuthTokenRequest(
            Field(form, "grant_type"), Field(form, "client_id"), Field(form, "code"), Field(form, "redirect_uri"),
            Field(form, "code_verifier"), Field(form, "refresh_token"), Field(form, "resource")), ct);
        Response.Headers.CacheControl = "no-store";
        if (result.Value is not { } tokens)
            return Error(result.Error!);
        return Ok(new Dictionary<string, object>
        {
            ["access_token"] = tokens.AccessToken,
            ["token_type"] = "Bearer",
            ["expires_in"] = tokens.ExpiresIn,
            ["refresh_token"] = tokens.RefreshToken,
            ["scope"] = tokens.Scope
        });
    }

    [HttpPost("/api/oauth/revoke")]
    [Consumes("application/x-www-form-urlencoded")]
    [RequestSizeLimit(16 * 1024)]
    public async Task<IActionResult> Revoke(CancellationToken ct)
    {
        if (!_oauth.Enabled)
            return NotFound();
        var form = await Request.ReadFormAsync(ct);
        await _oauth.RevokeTokenAsync(Field(form, "token"), Field(form, "client_id"), ct);
        return Ok();
    }

    private static string? Field(IFormCollection form, string name) =>
        form.TryGetValue(name, out var value) && value.Count == 1 ? value.ToString() : null;

    /// <summary>The address the outermost of our own proxies saw. Only used to share out the registration limit.</summary>
    private string Source()
    {
        var hops = Request.Headers["X-Forwarded-For"].ToString().Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var address = hops.Length >= 2 ? hops[^2] : HttpContext.Connection.RemoteIpAddress?.ToString() ?? "";
        return System.Net.IPEndPoint.TryParse(address, out var endpoint) ? endpoint.Address.ToString() : address;
    }

    private ObjectResult Error(OAuthError error) =>
        StatusCode(error.Status, new { error = error.Error, error_description = error.Description });
}

public sealed class OAuthRegistrationRequest
{
    [JsonPropertyName("client_name")] public string? ClientName { get; set; }
    [JsonPropertyName("redirect_uris")] public List<string>? RedirectUris { get; set; }
    [JsonPropertyName("token_endpoint_auth_method")] public string? TokenEndpointAuthMethod { get; set; }
}
