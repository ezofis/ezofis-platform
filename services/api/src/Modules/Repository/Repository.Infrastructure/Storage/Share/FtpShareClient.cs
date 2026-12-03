using FluentFTP;
using FluentFTP.Exceptions;

namespace SaaSApp.Repository.Infrastructure.Storage.Share;

/// <summary>
/// FTP / FTPS server (FluentFTP). TLS is used when the server offers it (explicit FTPS), plain FTP otherwise.
/// Without impersonation it signs in as "anonymous". On-premise servers usually have their own certificate, so the
/// certificate is not checked against a public authority.
/// </summary>
internal sealed class FtpShareClient : IShareClient
{
    private readonly AsyncFtpClient _client;
    private readonly string _display;

    private FtpShareClient(AsyncFtpClient client, string display)
    {
        _client = client;
        _display = display;
    }

    public static async Task<IShareClient> ConnectAsync(ShareSettings settings, CancellationToken cancellationToken)
    {
        var client = new AsyncFtpClient(settings.Host, settings.Username ?? "anonymous", settings.Password ?? string.Empty, settings.Port);
        client.Config.EncryptionMode = FtpEncryptionMode.Auto;
        client.Config.ValidateAnyCertificate = true;
        client.Config.ConnectTimeout = (int)ShareClientFactory.ConnectTimeout.TotalMilliseconds;
        client.Config.DataConnectionConnectTimeout = (int)ShareClientFactory.ConnectTimeout.TotalMilliseconds;
        try
        {
            await client.Connect(cancellationToken);
        }
        catch (FtpAuthenticationException)
        {
            client.Dispose();
            throw new UnauthorizedAccessException(settings.Impersonate
                ? $"{settings.Display} refused the username or password."
                : $"{settings.Display} does not allow anonymous sign-in. Turn on impersonation and enter an account.");
        }
        catch (Exception ex) when (ex is FtpException or System.Net.Sockets.SocketException or TimeoutException or IOException)
        {
            client.Dispose();
            throw new IOException($"Could not reach {settings.Display}. Check the server name and that port {settings.Port} is open to EZOFIS. ({ex.Message})", ex);
        }
        return new FtpShareClient(client, settings.Display);
    }

    public Task WriteAsync(string path, Stream content, CancellationToken cancellationToken) =>
        Run(path, async () =>
        {
            var status = await _client.UploadStream(content, Remote(path), FtpRemoteExists.Overwrite, createRemoteDir: true, token: cancellationToken);
            if (status == FtpStatus.Failed)
                throw new IOException($"{_display} did not accept {path}.");
        });

    public Task<long> GetSizeAsync(string path, CancellationToken cancellationToken) =>
        Run(path, async () =>
        {
            var size = await _client.GetFileSize(Remote(path), -1, cancellationToken);
            if (size < 0)
                throw new FileNotFoundException($"This file was removed from {_display}.", path);
            return size;
        });

    public Task<byte[]> ReadRangeAsync(string path, long offset, int length, CancellationToken cancellationToken) =>
        Run(path, async () =>
        {
            var buffer = new byte[length];
            var total = 0;
            await using (var stream = await _client.OpenRead(Remote(path), FtpDataType.Binary, offset, checkIfFileExists: true, token: cancellationToken))
            {
                int read;
                while (total < length && (read = await stream.ReadAsync(buffer.AsMemory(total, length - total), cancellationToken)) > 0)
                    total += read;
            }
            // Reading stops before the end of the file: the server answers the aborted transfer, which is fine.
            try
            {
                await _client.GetReply(cancellationToken);
            }
            catch (FtpException)
            {
            }
            return total == length ? buffer : buffer[..total];
        });

    public Task DeleteAsync(string path, CancellationToken cancellationToken) =>
        Run(path, async () =>
        {
            if (await _client.FileExists(Remote(path), cancellationToken))
                await _client.DeleteFile(Remote(path), cancellationToken);
        });

    public Task<bool> DeleteFolderIfEmptyAsync(string path, CancellationToken cancellationToken) =>
        Run(path, async () =>
        {
            var remote = Remote(path);
            if (!await _client.DirectoryExists(remote, cancellationToken))
                return true;
            var items = await _client.GetListing(remote, cancellationToken);
            if (items.Any(i => i.Name is not ("." or "..")))
                return false;
            await _client.DeleteDirectory(remote, cancellationToken);
            return true;
        });

    public async ValueTask DisposeAsync()
    {
        try
        {
            if (_client.IsConnected)
                await _client.Disconnect();
        }
        catch (Exception)
        {
            // The server may already have closed the connection.
        }
        _client.Dispose();
    }

    private static string Remote(string path) => "/" + path.TrimStart('/');

    private async Task<T> Run<T>(string path, Func<Task<T>> action)
    {
        try
        {
            return await action();
        }
        catch (FtpCommandException ex) when (ex.CompletionCode is "550")
        {
            throw new FileNotFoundException($"This file was removed from {_display}.", path, ex);
        }
        catch (FtpCommandException ex) when (ex.CompletionCode is "530" or "532")
        {
            throw new UnauthorizedAccessException($"The account has no permission to change {path} on {_display}.", ex);
        }
        catch (FtpCommandException ex) when (ex.CompletionCode is "452" or "552")
        {
            throw new ShareFullException($"{_display} is full.");
        }
        catch (FtpException ex)
        {
            throw new IOException($"{_display} could not use {path}: {ex.Message}", ex);
        }
    }

    private Task Run(string path, Func<Task> action) =>
        Run<object?>(path, async () => { await action(); return null; });
}
