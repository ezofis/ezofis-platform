using System.Net;
using SMBLibrary;
using SMBLibrary.Client;
using FileAttributes = SMBLibrary.FileAttributes;

namespace SaaSApp.Repository.Infrastructure.Storage.Share;

/// <summary>
/// Windows share / NAS over SMB 2/3 (SMBLibrary, works on the Linux containers too). With impersonation off the
/// server is reached as a guest (empty user), which only works on shares that allow guest access.
/// </summary>
internal sealed class SmbShareClient : IShareClient
{
    private readonly SMB2Client _client;
    private readonly ISMBFileStore _store;
    private readonly string _display;

    private SmbShareClient(SMB2Client client, ISMBFileStore store, string display)
    {
        _client = client;
        _store = store;
        _display = display;
    }

    public static Task<IShareClient> ConnectAsync(ShareSettings settings, CancellationToken cancellationToken) =>
        Task.Run<IShareClient>(() =>
        {
            cancellationToken.ThrowIfCancellationRequested();
            // SMBLibrary always uses port 445 for direct TCP; the path's port is not used for SMB.
            var client = new SMB2Client((int)ShareClientFactory.ConnectTimeout.TotalMilliseconds, enableSMB311Support: true);
            bool connected;
            try
            {
                connected = client.Connect(ResolveAddress(settings.Host), SMBTransportType.DirectTCPTransport);
            }
            catch (System.Net.Sockets.SocketException ex)
            {
                throw new IOException($"Could not reach {settings.Display}: {ex.Message} Check the server name and that port {settings.Port} is open to EZOFIS.", ex);
            }
            if (!connected)
                throw new IOException($"Could not reach {settings.Display}. Check the server name and that port {settings.Port} is open to EZOFIS.");

            var status = client.Login(settings.Domain ?? string.Empty, settings.Username ?? string.Empty, settings.Password ?? string.Empty);
            if (status != NTStatus.STATUS_SUCCESS)
            {
                client.Disconnect();
                throw new UnauthorizedAccessException(settings.Impersonate
                    ? $"{settings.Display} refused the username or password ({status})."
                    : $"{settings.Display} does not allow guest access. Turn on impersonation and enter an account ({status}).");
            }

            var store = client.TreeConnect(settings.ShareName, out status);
            if (status != NTStatus.STATUS_SUCCESS || store == null)
            {
                client.Logoff();
                client.Disconnect();
                throw status is NTStatus.STATUS_ACCESS_DENIED
                    ? new UnauthorizedAccessException($"The account has no access to {settings.Display}.")
                    : new IOException(IsDriveLetter(settings.ShareName)
                        ? $@"{settings.Host} has no share named ""{settings.ShareName}"". For a whole drive use the admin share with a $, for example \\{settings.Host}\{settings.ShareName}$\folder."
                        : $@"{settings.Host} has no share named ""{settings.ShareName}"". Check the share name in \\server\share\folder ({status}).");
            }

            return new SmbShareClient(client, store, settings.Display);
        }, cancellationToken);

    public Task WriteAsync(string path, Stream content, CancellationToken cancellationToken) =>
        Task.Run(() =>
        {
            foreach (var folder in ShareClientFactory.ParentFolders(path))
                EnsureFolder(folder);

            var status = _store.CreateFile(out var handle, out _, ToSmb(path),
                AccessMask.GENERIC_WRITE | AccessMask.SYNCHRONIZE, FileAttributes.Normal, ShareAccess.None,
                CreateDisposition.FILE_OVERWRITE_IF, CreateOptions.FILE_NON_DIRECTORY_FILE | CreateOptions.FILE_SYNCHRONOUS_IO_ALERT, null);
            Check(status, path);
            try
            {
                var buffer = new byte[Math.Min(_client.MaxWriteSize, 1024 * 1024)];
                long offset = 0;
                int read;
                while ((read = content.Read(buffer, 0, buffer.Length)) > 0)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    var chunk = read == buffer.Length ? buffer : buffer[..read];
                    Check(_store.WriteFile(out var written, handle, offset, chunk), path);
                    if (written != read)
                        throw new IOException($"{_display} wrote {written} of {read} bytes.");
                    offset += read;
                }
            }
            finally
            {
                _store.CloseFile(handle);
            }
        }, cancellationToken);

    public Task<long> GetSizeAsync(string path, CancellationToken cancellationToken) =>
        Task.Run(() =>
        {
            var handle = OpenForRead(path);
            try
            {
                Check(_store.GetFileInformation(out var info, handle, FileInformationClass.FileStandardInformation), path);
                return ((FileStandardInformation)info).EndOfFile;
            }
            finally
            {
                _store.CloseFile(handle);
            }
        }, cancellationToken);

    public Task<byte[]> ReadRangeAsync(string path, long offset, int length, CancellationToken cancellationToken) =>
        Task.Run(() =>
        {
            var handle = OpenForRead(path);
            try
            {
                using var result = new MemoryStream(length);
                var max = (int)Math.Min(_client.MaxReadSize, 1024 * 1024);
                while (result.Length < length)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    var want = (int)Math.Min(max, length - result.Length);
                    var status = _store.ReadFile(out var data, handle, offset + result.Length, want);
                    if (status == NTStatus.STATUS_END_OF_FILE || data == null || data.Length == 0)
                        break;
                    Check(status, path);
                    result.Write(data, 0, data.Length);
                }
                return result.ToArray();
            }
            finally
            {
                _store.CloseFile(handle);
            }
        }, cancellationToken);

    public Task DeleteAsync(string path, CancellationToken cancellationToken) =>
        Task.Run(() => Delete(path, directory: false), cancellationToken);

    public Task<bool> DeleteFolderIfEmptyAsync(string path, CancellationToken cancellationToken) =>
        Task.Run(() =>
        {
            var status = _store.CreateFile(out var handle, out _, ToSmb(path), AccessMask.GENERIC_READ | AccessMask.SYNCHRONIZE,
                FileAttributes.Directory, ShareAccess.Read | ShareAccess.Write | ShareAccess.Delete, CreateDisposition.FILE_OPEN,
                CreateOptions.FILE_DIRECTORY_FILE | CreateOptions.FILE_SYNCHRONOUS_IO_ALERT, null);
            if (IsMissing(status))
                return true;
            Check(status, path);
            bool empty;
            try
            {
                _store.QueryDirectory(out var entries, handle, "*", FileInformationClass.FileDirectoryInformation);
                empty = entries == null || entries.OfType<FileDirectoryInformation>().All(e => e.FileName is "." or "..");
            }
            finally
            {
                _store.CloseFile(handle);
            }
            return empty && Delete(path, directory: true);
        }, cancellationToken);

    public ValueTask DisposeAsync()
    {
        try
        {
            _store.Disconnect();
            _client.Logoff();
        }
        catch (Exception)
        {
            // The server may already have dropped the session.
        }
        _client.Disconnect();
        return ValueTask.CompletedTask;
    }

    private object OpenForRead(string path)
    {
        var status = _store.CreateFile(out var handle, out _, ToSmb(path), AccessMask.GENERIC_READ | AccessMask.SYNCHRONIZE,
            FileAttributes.Normal, ShareAccess.Read, CreateDisposition.FILE_OPEN,
            CreateOptions.FILE_NON_DIRECTORY_FILE | CreateOptions.FILE_SYNCHRONOUS_IO_ALERT, null);
        if (IsMissing(status))
            throw new FileNotFoundException($"This file was removed from {_display}.", path);
        Check(status, path);
        return handle;
    }

    private void EnsureFolder(string folder)
    {
        var status = _store.CreateFile(out var handle, out _, ToSmb(folder), AccessMask.GENERIC_READ | AccessMask.SYNCHRONIZE,
            FileAttributes.Directory, ShareAccess.Read | ShareAccess.Write, CreateDisposition.FILE_OPEN_IF,
            CreateOptions.FILE_DIRECTORY_FILE | CreateOptions.FILE_SYNCHRONOUS_IO_ALERT, null);
        Check(status, folder);
        _store.CloseFile(handle);
    }

    private bool Delete(string path, bool directory)
    {
        var status = _store.CreateFile(out var handle, out _, ToSmb(path), AccessMask.DELETE | AccessMask.SYNCHRONIZE,
            directory ? FileAttributes.Directory : FileAttributes.Normal, ShareAccess.Read | ShareAccess.Write | ShareAccess.Delete,
            CreateDisposition.FILE_OPEN,
            (directory ? CreateOptions.FILE_DIRECTORY_FILE : CreateOptions.FILE_NON_DIRECTORY_FILE) | CreateOptions.FILE_SYNCHRONOUS_IO_ALERT,
            null);
        if (IsMissing(status))
            return true;
        Check(status, path);
        try
        {
            status = _store.SetFileInformation(handle, new FileDispositionInformation { DeletePending = true });
            if (directory && status == NTStatus.STATUS_DIRECTORY_NOT_EMPTY)
                return false;
            Check(status, path);
            return true;
        }
        finally
        {
            _store.CloseFile(handle);
        }
    }

    private void Check(NTStatus status, string path)
    {
        if (status == NTStatus.STATUS_SUCCESS)
            return;
        if (IsMissing(status))
            throw new FileNotFoundException($"This file was removed from {_display}.", path);
        if (status is NTStatus.STATUS_ACCESS_DENIED)
            throw new UnauthorizedAccessException($"The account has no permission to change {path} on {_display}.");
        if (status is NTStatus.STATUS_DISK_FULL)
            throw new ShareFullException($"{_display} is full.");
        throw new IOException($"{_display} could not use {path} ({status}).");
    }

    private static bool IsMissing(NTStatus status) =>
        status is NTStatus.STATUS_OBJECT_NAME_NOT_FOUND or NTStatus.STATUS_OBJECT_PATH_NOT_FOUND or NTStatus.STATUS_NO_SUCH_FILE;

    private static bool IsDriveLetter(string? share) => share is { Length: 1 } && char.IsAsciiLetter(share[0]);

    private static string ToSmb(string path) => path.Replace('/', '\\');

    private static IPAddress ResolveAddress(string host)
    {
        if (IPAddress.TryParse(host, out var ip))
            return ip;
        var addresses = Dns.GetHostAddresses(host);
        return addresses.FirstOrDefault(a => a.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork)
            ?? addresses.FirstOrDefault()
            ?? throw new IOException($"The server name {host} could not be found.");
    }
}
