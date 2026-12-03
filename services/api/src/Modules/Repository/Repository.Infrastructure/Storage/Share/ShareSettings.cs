using SaaSApp.Repository.Infrastructure.Storage.Cloud;

namespace SaaSApp.Repository.Infrastructure.Storage.Share;

/// <summary>Kinds of on-premise share an ONPREM_SHARE connector can point at.</summary>
internal enum ShareProtocol
{
    /// <summary>Windows share (SMB), <c>\\server\share\folder</c>.</summary>
    Smb,

    /// <summary>NAS share. Reached over SMB like a Windows share.</summary>
    Nas,

    /// <summary>SFTP server, <c>sftp://host[:port]/folder</c>.</summary>
    Sftp,

    /// <summary>FTP / FTPS server, <c>ftp://host[:port]/folder</c>.</summary>
    Ftp,
}

/// <summary>
/// An ONPREM_SHARE connector's settings (dbo."connector"."ConfigJson", secrets already decrypted):
/// <c>{"protocol":"smb","path":"\\\\fileserver01\\Finance\\AP","impersonate":true,"domain":"EZOFIS",
/// "username":"svc-ap","password":"...","encrypt":true,"backup":false,"encryptionSecret":"..."}</c>.
/// Default ports are used unless the path names one (<c>sftp://host:2222/folder</c>).
/// </summary>
internal sealed record ShareSettings(
    ShareProtocol Protocol,
    string Host,
    int Port,
    string? ShareName,
    string BasePath,
    bool Impersonate,
    string? Domain,
    string? Username,
    string? Password,
    bool Encrypt,
    bool Backup,
    string? EncryptionSecret)
{
    public const int SmbPort = 445;
    public const int SftpPort = 22;
    public const int FtpPort = 21;

    /// <summary>Path of <paramref name="relativePath"/> inside the share, forward slashes, no leading slash.</summary>
    public string Resolve(string? rootPath, string relativePath) =>
        CloudPaths.Join(CloudPaths.Join(BasePath, rootPath ?? string.Empty), relativePath);

    /// <summary>"\\fileserver01\Finance" or "sftp://host:22" — for messages, never with credentials.</summary>
    public string Display => Protocol is ShareProtocol.Smb or ShareProtocol.Nas
        ? $@"\\{Host}\{ShareName}"
        : $"{(Protocol == ShareProtocol.Sftp ? "sftp" : "ftp")}://{Host}:{Port}";

    public static ShareSettings Parse(string? configJson)
    {
        var protocol = ParseProtocol(CloudPaths.ReadSetting(configJson, "protocol"));
        var path = CleanPath(CloudPaths.ReadSetting(configJson, "path"));
        if (string.IsNullOrWhiteSpace(path))
            throw new InvalidOperationException("The on-premise share has no path set.");

        var impersonate = ReadBool(configJson, "impersonate");
        var (host, port, share, basePath) = protocol is ShareProtocol.Smb or ShareProtocol.Nas
            ? ParseSmbPath(path)
            : ParseUrlPath(path, protocol);

        return new ShareSettings(
            protocol,
            host,
            port,
            share,
            basePath,
            impersonate,
            impersonate ? Blank(CloudPaths.ReadSetting(configJson, "domain")) : null,
            impersonate ? Blank(CloudPaths.ReadSetting(configJson, "username")) : null,
            impersonate ? CloudPaths.ReadSetting(configJson, "password") : null,
            ReadBool(configJson, "encrypt"),
            ReadBool(configJson, "backup"),
            Blank(CloudPaths.ReadSetting(configJson, "encryptionSecret")));
    }

    public static ShareProtocol ParseProtocol(string? value) => (value ?? string.Empty).Trim().ToLowerInvariant() switch
    {
        "smb" or "windows" or "windows_share" => ShareProtocol.Smb,
        "nas" => ShareProtocol.Nas,
        "sftp" => ShareProtocol.Sftp,
        "ftp" or "ftps" => ShareProtocol.Ftp,
        _ => throw new InvalidOperationException("Choose a share type: Windows share, NAS, SFTP or FTP."),
    };

    /// <summary><c>\\server\share\a\b</c>, <c>//server/share/a</c> or <c>smb://server/share/a</c> (SMB always uses port 445).</summary>
    internal static (string Host, int Port, string Share, string BasePath) ParseSmbPath(string path)
    {
        var text = path.Trim();
        var port = SmbPort;
        if (text.StartsWith("smb://", StringComparison.OrdinalIgnoreCase))
            text = text[6..];

        var segments = CloudPaths.Segments(text);
        if (segments.Length < 2)
            throw new InvalidOperationException(@"Enter the share path as \\server\share\folder.");

        var host = segments[0];
        var colon = host.LastIndexOf(':');
        if (colon > 0 && int.TryParse(host[(colon + 1)..], out var explicitPort))
        {
            port = explicitPort;
            host = host[..colon];
        }

        return (host, port, segments[1], string.Join('/', segments.Skip(2)));
    }

    /// <summary><c>sftp://host[:port]/folder</c> or <c>ftp://host/folder</c>; the scheme may be left out.</summary>
    internal static (string Host, int Port, string? Share, string BasePath) ParseUrlPath(string path, ShareProtocol protocol)
    {
        var text = path.Trim().Replace('\\', '/');
        if (!text.Contains("://", StringComparison.Ordinal))
            text = (protocol == ShareProtocol.Sftp ? "sftp://" : "ftp://") + text.TrimStart('/');

        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) || string.IsNullOrWhiteSpace(uri.Host))
            throw new InvalidOperationException(protocol == ShareProtocol.Sftp
                ? "Enter the path as sftp://server/folder."
                : "Enter the path as ftp://server/folder.");

        var defaultPort = protocol == ShareProtocol.Sftp ? SftpPort : FtpPort;
        var port = uri.IsDefaultPort || uri.Port <= 0 ? defaultPort : uri.Port;
        return (uri.Host, port, null, string.Join('/', CloudPaths.Segments(Uri.UnescapeDataString(uri.AbsolutePath))));
    }

    /// <summary>
    /// Trims the path and drops invisible formatting characters: Windows puts U+202A in front of a path copied from
    /// a folder's Security tab, and the share then cannot be found.
    /// </summary>
    internal static string CleanPath(string? path) =>
        new string((path ?? string.Empty).Where(c => char.GetUnicodeCategory(c) != System.Globalization.UnicodeCategory.Format).ToArray()).Trim();

    private static bool ReadBool(string? json, string name) =>
        bool.TryParse(CloudPaths.ReadSetting(json, name), out var value) && value;

    private static string? Blank(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
