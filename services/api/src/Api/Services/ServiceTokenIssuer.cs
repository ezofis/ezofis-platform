using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using SaaSApp.Api.Configuration;
using SaaSApp.Api.Options;

namespace SaaSApp.Api.Services;

/// <summary>A signed service token and its lifetime.</summary>
public sealed record ServiceToken(string AccessToken, int ExpiresInSeconds);

/// <summary>Mints short-lived tokens for the platform's own services (the AI service).</summary>
public interface IServiceTokenIssuer
{
    ServiceToken Issue(
        Guid tenantId,
        Guid serviceUserId,
        string serviceEmail,
        Guid? actingUserId = null,
        IEnumerable<string>? scopes = null);
}

/// <summary>
/// Issues JWTs with the same signing key, issuer and audience as user tokens, so the existing sign-in scheme
/// accepts them. They carry <c>svc=agents</c>, which authorization checks use instead of matching an email address.
/// </summary>
public sealed class ServiceTokenIssuer : IServiceTokenIssuer
{
    public const string ServiceClaim = "svc";
    public const string ServiceAgents = "agents";
    public const string ActingUserClaim = "act";
    public const string ScopeClaim = "scope";

    private readonly IConfiguration _configuration;
    private readonly ServiceAuthOptions _options;

    public ServiceTokenIssuer(IConfiguration configuration, IOptions<ServiceAuthOptions> options)
    {
        _configuration = configuration;
        _options = options.Value;
    }

    public ServiceToken Issue(
        Guid tenantId,
        Guid serviceUserId,
        string serviceEmail,
        Guid? actingUserId = null,
        IEnumerable<string>? scopes = null)
    {
        var key = EzofisAuthConfiguration.ResolveSigningKey(_configuration);
        if (string.IsNullOrEmpty(key))
            throw new InvalidOperationException("EzofisAuth:SigningKey not configured.");

        var keyBytes = Encoding.UTF8.GetBytes(key);
        if (keyBytes.Length < 32)
            throw new InvalidOperationException("EzofisAuth:SigningKey must be at least 32 characters.");

        var minutes = Math.Clamp(_options.TokenMinutes, 5, 24 * 60);
        var lifetime = TimeSpan.FromMinutes(minutes);
        var now = DateTime.UtcNow;

        var claims = new List<Claim>
        {
            new(JwtRegisteredClaimNames.Sub, serviceUserId.ToString()),
            new(JwtRegisteredClaimNames.Email, serviceEmail),
            new(JwtRegisteredClaimNames.Jti, Guid.NewGuid().ToString("N")),
            new("name", "EZOFIS AI service"),
            new("role", "Business User"),
            new("tid", tenantId.ToString()),
            new(ServiceClaim, ServiceAgents)
        };
        if (actingUserId.HasValue)
            claims.Add(new Claim(ActingUserClaim, actingUserId.Value.ToString()));
        var scopeList = scopes?.Where(s => !string.IsNullOrWhiteSpace(s)).Select(s => s.Trim()).ToList();
        if (scopeList is { Count: > 0 })
            claims.Add(new Claim(ScopeClaim, string.Join(' ', scopeList)));

        var token = new JwtSecurityToken(
            EzofisAuthConfiguration.ResolveIssuer(_configuration),
            EzofisAuthConfiguration.ResolveAudience(_configuration),
            claims,
            notBefore: now,
            expires: now.Add(lifetime),
            signingCredentials: new SigningCredentials(new SymmetricSecurityKey(keyBytes), SecurityAlgorithms.HmacSha256));

        return new ServiceToken(new JwtSecurityTokenHandler().WriteToken(token), (int)lifetime.TotalSeconds);
    }
}
