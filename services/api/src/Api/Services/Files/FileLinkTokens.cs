using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;

namespace SaaSApp.Api.Services.Files;

/// <summary>What an upload URL's token names: the organization, the upload and the person who started it.</summary>
public sealed record UploadToken(Guid TenantId, Guid UploadId, Guid UserId, DateTimeOffset ExpiresAt);

/// <summary>
/// What a download link's token names: the organization, the person it was made for, the file and its version (the item's
/// file path when the link was made), so a link never serves a newer file than the one that was checked.
/// </summary>
public sealed record DownloadToken(
    Guid TenantId,
    Guid LinkId,
    Guid UserId,
    string Kind,
    Guid? RepositoryId,
    Guid? ItemId,
    Guid? WorkflowId,
    Guid? InstanceId,
    Guid? UploadId,
    string? VersionTag,
    DateTimeOffset ExpiresAt,
    bool ViaMcp = false);

/// <summary>
/// Signs and checks the tokens of upload URLs (<c>PUT /api/files/u/{token}</c>) and download links
/// (<c>GET /api/files/d/{token}</c>): <c>base64url(json).base64url(HMAC-SHA256)</c>. The key is <c>Files:LinkSigningKey</c>,
/// else <c>EzofisAuth:SigningKey</c>, separated by purpose so an upload token can never be read as a download token or as
/// any other signed value of the platform.
/// </summary>
public sealed class FileLinkTokens
{
    private const string UploadDomain = "ezofis-files-upload:";
    private const string DownloadDomain = "ezofis-files-download:";

    private readonly IOptionsMonitor<FilesOptions> _options;
    private readonly IConfiguration _configuration;
    private readonly TimeProvider _clock;

    public FileLinkTokens(IOptionsMonitor<FilesOptions> options, IConfiguration configuration, TimeProvider? clock = null)
    {
        _options = options;
        _configuration = configuration;
        _clock = clock ?? TimeProvider.System;
    }

    public string CreateUpload(UploadToken t) =>
        Create(UploadDomain, new UploadBody(t.TenantId, t.UploadId, t.UserId, t.ExpiresAt.ToUnixTimeSeconds()));

    public string CreateDownload(DownloadToken t) =>
        Create(DownloadDomain, new DownloadBody(
            t.TenantId, t.LinkId, t.UserId, t.Kind, t.RepositoryId, t.ItemId, t.WorkflowId, t.InstanceId, t.UploadId, t.VersionTag,
            t.ExpiresAt.ToUnixTimeSeconds(), t.ViaMcp ? true : null));

    /// <summary>True when the token is an unexpired upload token signed by this platform.</summary>
    public bool TryReadUpload(string? token, out UploadToken? upload)
    {
        upload = null;
        var body = Read<UploadBody>(UploadDomain, token);
        if (body is null || body.T == Guid.Empty || body.I == Guid.Empty)
            return false;
        var expires = DateTimeOffset.FromUnixTimeSeconds(body.E);
        if (expires <= _clock.GetUtcNow())
            return false;
        upload = new UploadToken(body.T, body.I, body.S, expires);
        return true;
    }

    /// <summary>True when the token is an unexpired download token signed by this platform.</summary>
    public bool TryReadDownload(string? token, out DownloadToken? download)
    {
        download = null;
        var b = Read<DownloadBody>(DownloadDomain, token);
        if (b is null || b.T == Guid.Empty || string.IsNullOrEmpty(b.K))
            return false;
        var expires = DateTimeOffset.FromUnixTimeSeconds(b.E);
        if (expires <= _clock.GetUtcNow())
            return false;
        download = new DownloadToken(b.T, b.L, b.S, b.K, b.R, b.I, b.W, b.N, b.U, b.V, expires, b.M == true);
        return true;
    }

    private string Create<T>(string domain, T body)
    {
        var payload = Base64Url(JsonSerializer.SerializeToUtf8Bytes(body, Json));
        return $"{payload}.{Base64Url(Sign(domain, payload))}";
    }

    private T? Read<T>(string domain, string? token) where T : class
    {
        if (string.IsNullOrWhiteSpace(token) || token.Length > 4096)
            return null;
        var dot = token.IndexOf('.');
        if (dot <= 0 || dot == token.Length - 1 || token.IndexOf('.', dot + 1) >= 0)
            return null;

        var payload = token[..dot];
        try
        {
            var signature = FromBase64Url(token[(dot + 1)..]);
            if (!CryptographicOperations.FixedTimeEquals(signature, Sign(domain, payload)))
                return null;
            return JsonSerializer.Deserialize<T>(FromBase64Url(payload), Json);
        }
        catch (Exception ex) when (ex is FormatException or JsonException)
        {
            return null;
        }
    }

    private byte[] Sign(string domain, string payload)
    {
        var key = _options.CurrentValue.LinkSigningKey;
        if (string.IsNullOrWhiteSpace(key))
            key = _configuration["EzofisAuth:SigningKey"];
        if (string.IsNullOrWhiteSpace(key))
            throw new InvalidOperationException("Configure Files:LinkSigningKey or EzofisAuth:SigningKey.");
        using var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(domain + key));
        return hmac.ComputeHash(Encoding.ASCII.GetBytes(payload));
    }

    private static readonly JsonSerializerOptions Json = new() { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };

    internal static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static byte[] FromBase64Url(string value)
    {
        var s = value.Replace('-', '+').Replace('_', '/');
        s = s.PadRight(s.Length + (4 - s.Length % 4) % 4, '=');
        return Convert.FromBase64String(s);
    }

    private sealed record UploadBody(Guid T, Guid I, Guid S, long E);

    private sealed record DownloadBody(
        Guid T, Guid L, Guid S, string K, Guid? R, Guid? I, Guid? W, Guid? N, Guid? U, string? V, long E, bool? M = null);
}
