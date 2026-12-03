namespace SaaSApp.Repository.Infrastructure.Storage.Share;

/// <summary>
/// One open connection to an on-premise share (SMB, SFTP or FTP). Paths are inside the share, forward slashes and
/// no leading slash (see <see cref="ShareSettings.Resolve"/>). Missing files throw <see cref="FileNotFoundException"/>.
/// Not thread-safe: <see cref="OnPremShareStorageProvider"/> serialises calls per connection.
/// </summary>
internal interface IShareClient : IAsyncDisposable
{
    /// <summary>Writes (or overwrites) the file, creating missing folders first.</summary>
    Task WriteAsync(string path, Stream content, CancellationToken cancellationToken);

    /// <summary>Size in bytes.</summary>
    Task<long> GetSizeAsync(string path, CancellationToken cancellationToken);

    /// <summary>Up to <paramref name="length"/> bytes from <paramref name="offset"/> (fewer at the end of the file).</summary>
    Task<byte[]> ReadRangeAsync(string path, long offset, int length, CancellationToken cancellationToken);

    /// <summary>Deletes the file; a missing file is not an error.</summary>
    Task DeleteAsync(string path, CancellationToken cancellationToken);

    /// <summary>Removes the folder when it is empty. True when it is gone afterwards.</summary>
    Task<bool> DeleteFolderIfEmptyAsync(string path, CancellationToken cancellationToken);
}

/// <summary>Opens a connected <see cref="IShareClient"/> for the share's protocol.</summary>
internal static class ShareClientFactory
{
    public static readonly TimeSpan ConnectTimeout = TimeSpan.FromSeconds(20);

    public static Task<IShareClient> ConnectAsync(ShareSettings settings, CancellationToken cancellationToken) =>
        settings.Protocol switch
        {
            ShareProtocol.Smb or ShareProtocol.Nas => SmbShareClient.ConnectAsync(settings, cancellationToken),
            ShareProtocol.Sftp => SftpShareClient.ConnectAsync(settings, cancellationToken),
            _ => FtpShareClient.ConnectAsync(settings, cancellationToken),
        };

    /// <summary>Parent folders of <paramref name="path"/>, outermost first ("a", "a/b" for "a/b/file.pdf").</summary>
    public static IEnumerable<string> ParentFolders(string path)
    {
        var segments = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
        for (var i = 1; i < segments.Length; i++)
            yield return string.Join('/', segments.Take(i));
    }
}

/// <summary>The share has no free space left; the provider reports it as a storage quota error.</summary>
internal sealed class ShareFullException(string message) : IOException(message);
