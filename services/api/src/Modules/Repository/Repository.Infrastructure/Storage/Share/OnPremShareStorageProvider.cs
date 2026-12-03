using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Storage.Cloud;

namespace SaaSApp.Repository.Infrastructure.Storage.Share;

/// <summary>
/// ONPREM_SHARE: files on the customer's own Windows share, NAS, SFTP or FTP server, reached directly from the API.
/// The connector holds the share type, path and optional account (see <see cref="ShareSettings"/>); the binding's
/// RootPath is a sub-folder under the share path (usually empty: the repository folders go straight under it).
/// <list type="bullet">
/// <item>"Protect documents" (<c>encrypt</c>): files are written AES-CTR encrypted (<see cref="ShareFileCipher"/>).</item>
/// <item>"Back up to cloud" (<c>backup</c>): every write is mirrored to EZOFIS storage under
/// <c>share-backup/{binding}/…</c>, and reads fall back to that copy when the share cannot be used.</item>
/// </list>
/// One connection per connector is opened per request and reused (the viewer reads many ranges); calls on it are
/// serialised. Share errors surface as <see cref="InvalidOperationException"/> with a message for the user.
/// </summary>
internal sealed class OnPremShareStorageProvider : IStorageProvider, IAsyncDisposable, IDisposable
{
    private const string BackupRoot = "share-backup";

    private readonly StorageBindingResolver _bindings;
    private readonly IStorageConnectorAccess _connectors;
    private readonly EzofisStorageProvider _backup;
    private readonly Dictionary<Guid, Session> _sessions = new();
    private readonly SemaphoreSlim _sessionsLock = new(1, 1);
    private bool _disposed;

    public OnPremShareStorageProvider(
        StorageBindingResolver bindings,
        IStorageConnectorAccess connectors,
        EzofisStorageProvider backup)
    {
        _bindings = bindings;
        _connectors = connectors;
        _backup = backup;
    }

    public string Code => StorageProviderNames.OnPremShare;

    public bool CanRead => true;

    public async Task<string> SaveAsync(Guid tenantId, StorageRef storage, string relativePath, Stream content, CancellationToken cancellationToken)
    {
        var (binding, session) = await GetAsync(storage, cancellationToken);
        var settings = session.Settings;
        var path = settings.Resolve(binding.RootPath, relativePath);

        // Spooled: the backup reads it a second time, and the share clients may need several passes.
        var body = await SpoolAsync(content, cancellationToken);
        try
        {
            await session.RunAsync(async client =>
            {
                body.Position = 0;
                if (settings.Encrypt)
                {
                    await using var encrypted = Cipher(settings).EncryptingStream(body);
                    await client.WriteAsync(path, encrypted, cancellationToken);
                }
                else
                {
                    await client.WriteAsync(path, body, cancellationToken);
                }
            }, cancellationToken);

            if (settings.Backup)
            {
                body.Position = 0;
                await _backup.SaveAsync(tenantId, StorageRef.Ezofis, BackupPath(binding, relativePath), body, cancellationToken);
            }
        }
        finally
        {
            if (!ReferenceEquals(body, content))
                await body.DisposeAsync();
        }

        return relativePath.Replace('\\', '/');
    }

    public async Task<Stream> OpenReadAsync(Guid tenantId, StorageRef storage, string relativePath, CancellationToken cancellationToken)
    {
        var (binding, session) = await GetAsync(storage, cancellationToken, allowOffline: true);
        if (session is null)
            return await _backup.OpenReadAsync(tenantId, StorageRef.Ezofis, BackupPath(binding, relativePath), cancellationToken);

        var path = session.Settings.Resolve(binding.RootPath, relativePath);
        try
        {
            var file = await OpenFileAsync(session, path, cancellationToken);
            return new RangeReadStream(file.PlainLength, (offset, count, ct) => ReadPlainAsync(session, file, offset, count, ct));
        }
        catch (InvalidOperationException) when (session.Settings.Backup && !cancellationToken.IsCancellationRequested)
        {
            return await _backup.OpenReadAsync(tenantId, StorageRef.Ezofis, BackupPath(binding, relativePath), cancellationToken);
        }
        catch (FileNotFoundException) when (session.Settings.Backup)
        {
            return await _backup.OpenReadAsync(tenantId, StorageRef.Ezofis, BackupPath(binding, relativePath), cancellationToken);
        }
    }

    public async Task<byte[]> ReadRangeAsync(Guid tenantId, StorageRef storage, string relativePath, long offset, int length, CancellationToken cancellationToken)
    {
        var (binding, session) = await GetAsync(storage, cancellationToken, allowOffline: true);
        if (session is null)
            return await _backup.ReadRangeAsync(tenantId, StorageRef.Ezofis, BackupPath(binding, relativePath), offset, length, cancellationToken);

        var path = session.Settings.Resolve(binding.RootPath, relativePath);
        try
        {
            var file = await OpenFileAsync(session, path, cancellationToken);
            return await ReadPlainAsync(session, file, offset, length, cancellationToken);
        }
        catch (Exception ex) when (ex is InvalidOperationException or FileNotFoundException
                                   && session.Settings.Backup && !cancellationToken.IsCancellationRequested)
        {
            return await _backup.ReadRangeAsync(tenantId, StorageRef.Ezofis, BackupPath(binding, relativePath), offset, length, cancellationToken);
        }
    }

    public async Task DeleteAsync(Guid tenantId, StorageRef storage, string relativePath, CancellationToken cancellationToken)
    {
        var (binding, session) = await GetAsync(storage, cancellationToken);
        var path = session.Settings.Resolve(binding.RootPath, relativePath);
        await session.RunAsync(client => client.DeleteAsync(path, cancellationToken), cancellationToken);

        if (session.Settings.Backup)
        {
            try
            {
                await _backup.DeleteAsync(tenantId, StorageRef.Ezofis, BackupPath(binding, relativePath), cancellationToken);
            }
            catch (FileNotFoundException)
            {
                // Written before backup was turned on.
            }
        }
    }

    /// <summary>Shares have no server-side copy over these protocols: read the plain file and write it again.</summary>
    public async Task<string> CopyAsync(Guid tenantId, StorageRef storage, string sourceRelativePath, string destinationRelativePath, CancellationToken cancellationToken)
    {
        await using var source = await OpenReadAsync(tenantId, storage, sourceRelativePath, cancellationToken);
        return await SaveAsync(tenantId, storage, destinationRelativePath, source, cancellationToken);
    }

    public async Task<bool> DeleteFolderIfEmptyAsync(Guid tenantId, StorageRef storage, string folderRelativePath, CancellationToken cancellationToken)
    {
        var (binding, session) = await GetAsync(storage, cancellationToken);
        var path = session.Settings.Resolve(binding.RootPath, folderRelativePath);
        // Never remove the share path itself.
        if (path.Trim('/').Length <= session.Settings.Resolve(binding.RootPath, string.Empty).Trim('/').Length)
            return false;
        return await session.RunAsync(client => client.DeleteFolderIfEmptyAsync(path, cancellationToken), cancellationToken);
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed)
            return;
        _disposed = true;
        foreach (var session in _sessions.Values)
            await session.DisposeAsync();
        _sessions.Clear();
        _sessionsLock.Dispose();
    }

    /// <summary>Scopes disposed synchronously (startup, background jobs) need this as well as DisposeAsync.</summary>
    public void Dispose() => DisposeAsync().AsTask().GetAwaiter().GetResult();

    /// <summary>Size and protection of a stored file (protected files start with a 20-byte header).</summary>
    private sealed record ShareFile(string Path, long PlainLength, byte[]? Header);

    private async Task<ShareFile> OpenFileAsync(Session session, string path, CancellationToken cancellationToken)
    {
        var settings = session.Settings;
        var size = await session.RunAsync(client => client.GetSizeAsync(path, cancellationToken), cancellationToken);

        // Files can only be protected when the connector has a key; files without the header are read as they are.
        if (settings.EncryptionSecret is null || size < ShareFileCipher.HeaderLength)
            return new ShareFile(path, size, null);

        var header = await session.RunAsync(client => client.ReadRangeAsync(path, 0, ShareFileCipher.HeaderLength, cancellationToken), cancellationToken);
        return ShareFileCipher.IsProtected(header)
            ? new ShareFile(path, size - ShareFileCipher.HeaderLength, header)
            : new ShareFile(path, size, null);
    }

    private async Task<byte[]> ReadPlainAsync(Session session, ShareFile file, long offset, int length, CancellationToken cancellationToken)
    {
        if (offset >= file.PlainLength || length <= 0)
            return [];
        length = (int)Math.Min(length, file.PlainLength - offset);

        if (file.Header is null)
            return await session.RunAsync(client => client.ReadRangeAsync(file.Path, offset, length, cancellationToken), cancellationToken);

        var data = await session.RunAsync(
            client => client.ReadRangeAsync(file.Path, offset + ShareFileCipher.HeaderLength, length, cancellationToken), cancellationToken);
        Cipher(session.Settings).Decrypt(file.Header, data, offset);
        return data;
    }

    /// <summary>
    /// The binding and an open session on its share. With <paramref name="allowOffline"/> and backup on, a share
    /// that cannot be reached gives a null session so the caller reads the backup copy.
    /// </summary>
    private async Task<(StorageBinding Binding, Session Session)> GetAsync(StorageRef storage, CancellationToken cancellationToken) =>
        await GetAsync(storage, cancellationToken, allowOffline: false) is (var binding, { } session)
            ? (binding, session)
            : throw new InvalidOperationException("The on-premise share could not be reached.");

    private async Task<(StorageBinding Binding, Session? Session)> GetAsync(StorageRef storage, CancellationToken cancellationToken, bool allowOffline)
    {
        var binding = await _bindings.ResolveAsync(storage, cancellationToken);
        if (!string.Equals(binding.Code, Code, StringComparison.Ordinal))
            throw new InvalidOperationException($"Storage binding is {binding.Code}, not {Code}.");

        var connectorId = StorageBindingResolver.RequireConnector(binding);

        await _sessionsLock.WaitAsync(cancellationToken);
        try
        {
            if (_sessions.TryGetValue(connectorId, out var cached))
                return (binding, cached);

            var connector = await _connectors.GetAsync(connectorId, withAccessToken: false, cancellationToken);
            var settings = ShareSettings.Parse(connector.ConfigJson);
            try
            {
                var client = await ShareClientFactory.ConnectAsync(settings, cancellationToken);
                var session = new Session(settings, client);
                _sessions[connectorId] = session;
                return (binding, session);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Net.Sockets.SocketException or TimeoutException)
            {
                if (allowOffline && settings.Backup)
                    return (binding, null);
                throw new InvalidOperationException(ex.Message, ex);
            }
        }
        finally
        {
            _sessionsLock.Release();
        }
    }

    private static ShareFileCipher Cipher(ShareSettings settings) => new(settings.EncryptionSecret ?? string.Empty);

    private static string BackupPath(StorageBinding binding, string relativePath) =>
        CloudPaths.Join($"{BackupRoot}/{binding.Id:N}", relativePath);

    private static async Task<Stream> SpoolAsync(Stream content, CancellationToken cancellationToken)
    {
        if (content.CanSeek)
            return content;

        var temp = new FileStream(
            Path.Combine(Path.GetTempPath(), $"ezofis-share-{Guid.NewGuid():N}.tmp"),
            FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 1024 * 1024,
            FileOptions.DeleteOnClose | FileOptions.Asynchronous);
        await content.CopyToAsync(temp, 1024 * 1024, cancellationToken);
        temp.Position = 0;
        return temp;
    }

    /// <summary>One connection to a share. Calls run one at a time; errors are turned into storage errors.</summary>
    private sealed class Session : IAsyncDisposable
    {
        private readonly IShareClient _client;
        private readonly SemaphoreSlim _lock = new(1, 1);

        public Session(ShareSettings settings, IShareClient client)
        {
            Settings = settings;
            _client = client;
        }

        public ShareSettings Settings { get; }

        public Task RunAsync(Func<IShareClient, Task> action, CancellationToken cancellationToken) =>
            RunAsync<object?>(async client => { await action(client); return null; }, cancellationToken);

        public async Task<T> RunAsync<T>(Func<IShareClient, Task<T>> action, CancellationToken cancellationToken)
        {
            await _lock.WaitAsync(cancellationToken);
            try
            {
                return await action(_client);
            }
            catch (ShareFullException)
            {
                throw new StorageQuotaException(StorageProviderNames.OnPremShare);
            }
            catch (Exception ex) when (ex is IOException and not FileNotFoundException or UnauthorizedAccessException)
            {
                throw new InvalidOperationException(ex.Message, ex);
            }
            finally
            {
                _lock.Release();
            }
        }

        public async ValueTask DisposeAsync()
        {
            await _client.DisposeAsync();
            _lock.Dispose();
        }
    }
}
