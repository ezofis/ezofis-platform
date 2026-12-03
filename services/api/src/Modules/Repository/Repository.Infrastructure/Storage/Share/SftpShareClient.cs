using Renci.SshNet;
using Renci.SshNet.Common;

namespace SaaSApp.Repository.Infrastructure.Storage.Share;

/// <summary>SFTP server (SSH.NET). Without impersonation it signs in as "anonymous" with no password.</summary>
internal sealed class SftpShareClient : IShareClient
{
    private readonly SftpClient _client;
    private readonly string _display;

    private SftpShareClient(SftpClient client, string display)
    {
        _client = client;
        _display = display;
    }

    public static async Task<IShareClient> ConnectAsync(ShareSettings settings, CancellationToken cancellationToken)
    {
        var client = new SftpClient(settings.Host, settings.Port, settings.Username ?? "anonymous", settings.Password ?? string.Empty);
        client.ConnectionInfo.Timeout = ShareClientFactory.ConnectTimeout;
        try
        {
            await client.ConnectAsync(cancellationToken);
        }
        catch (SshAuthenticationException)
        {
            client.Dispose();
            throw new UnauthorizedAccessException(settings.Impersonate
                ? $"{settings.Display} refused the username or password."
                : $"{settings.Display} needs a sign-in. Turn on impersonation and enter an account.");
        }
        catch (Exception ex) when (ex is SshException or System.Net.Sockets.SocketException or TimeoutException)
        {
            client.Dispose();
            throw new IOException($"Could not reach {settings.Display}. Check the server name and that port {settings.Port} is open to EZOFIS. ({ex.Message})", ex);
        }
        return new SftpShareClient(client, settings.Display);
    }

    public Task WriteAsync(string path, Stream content, CancellationToken cancellationToken) =>
        Run(path, () =>
        {
            foreach (var folder in ShareClientFactory.ParentFolders(path))
            {
                var remote = Remote(folder);
                if (!_client.Exists(remote))
                    _client.CreateDirectory(remote);
            }
            _client.UploadFile(content, Remote(path), canOverride: true);
        }, cancellationToken);

    public Task<long> GetSizeAsync(string path, CancellationToken cancellationToken) =>
        Run(path, () => _client.GetAttributes(Remote(path)).Size, cancellationToken);

    public Task<byte[]> ReadRangeAsync(string path, long offset, int length, CancellationToken cancellationToken) =>
        Run(path, () =>
        {
            using var stream = _client.Open(Remote(path), FileMode.Open, FileAccess.Read);
            stream.Seek(offset, SeekOrigin.Begin);
            var buffer = new byte[length];
            var total = 0;
            int read;
            while (total < length && (read = stream.Read(buffer, total, length - total)) > 0)
                total += read;
            return total == length ? buffer : buffer[..total];
        }, cancellationToken);

    public Task DeleteAsync(string path, CancellationToken cancellationToken) =>
        Run(path, () =>
        {
            var remote = Remote(path);
            if (_client.Exists(remote))
                _client.DeleteFile(remote);
        }, cancellationToken);

    public Task<bool> DeleteFolderIfEmptyAsync(string path, CancellationToken cancellationToken) =>
        Run(path, () =>
        {
            var remote = Remote(path);
            if (!_client.Exists(remote))
                return true;
            if (_client.ListDirectory(remote).Any(f => f.Name is not ("." or "..")))
                return false;
            _client.DeleteDirectory(remote);
            return true;
        }, cancellationToken);

    public ValueTask DisposeAsync()
    {
        try
        {
            if (_client.IsConnected)
                _client.Disconnect();
        }
        finally
        {
            _client.Dispose();
        }
        return ValueTask.CompletedTask;
    }

    /// <summary>Absolute remote path. The share path is taken from the server's root ("/finance/ap/...").</summary>
    private static string Remote(string path) => "/" + path.TrimStart('/');

    private Task<T> Run<T>(string path, Func<T> action, CancellationToken cancellationToken) =>
        Task.Run(() =>
        {
            try
            {
                return action();
            }
            catch (SftpPathNotFoundException ex)
            {
                throw new FileNotFoundException($"This file was removed from {_display}.", path, ex);
            }
            catch (SftpPermissionDeniedException ex)
            {
                throw new UnauthorizedAccessException($"The account has no permission to change {path} on {_display}.", ex);
            }
            catch (SshException ex)
            {
                throw new IOException($"{_display} could not use {path}: {ex.Message}", ex);
            }
        }, cancellationToken);

    private Task Run(string path, Action action, CancellationToken cancellationToken) =>
        Run<object?>(path, () => { action(); return null; }, cancellationToken);
}
