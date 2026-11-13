using System.Text;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage;

/// <summary>
/// Proves a cloud connector can store folder documents: writes, reads back and deletes a small check file through
/// the same provider that will hold the folder's files. Used by the folder wizard before a folder is saved.
/// </summary>
internal sealed class StorageConnectionTester : IRepositoryStorageConnectionTester
{
    private readonly IRepositoryFileStorage _fileStorage;
    private readonly StorageBindingResolver _bindings;

    public StorageConnectionTester(IRepositoryFileStorage fileStorage, StorageBindingResolver bindings)
    {
        _fileStorage = fileStorage;
        _bindings = bindings;
    }

    public async Task<StorageConnectionTestResult> TestAsync(
        Guid tenantId,
        string storageProviderCode,
        Guid storageConnectorId,
        CancellationToken cancellationToken = default)
    {
        var code = StorageRef.NormalizeCode(storageProviderCode);
        if (code == StorageRef.EzofisCode)
            return new StorageConnectionTestResult(true, null);

        // A binding that exists only for this check (not saved): the provider sees the real connector.
        var storage = new StorageRef(code, Guid.NewGuid());
        _bindings.Use(new StorageBinding(storage.BindingId!.Value, code, storageConnectorId, null, null));

        var path = $".ezofis-check/{Guid.NewGuid():N}.txt";
        var payload = Encoding.UTF8.GetBytes($"EZOFIS storage check {DateTime.UtcNow:O}");
        try
        {
            await _fileStorage.SaveAsync(tenantId, Guid.Empty, Guid.Empty, "check.txt", new MemoryStream(payload), storage, path, cancellationToken);
            var back = await _fileStorage.ReadRangeAsync(tenantId, path, storage, 0, payload.Length, cancellationToken);
            if (!back.AsSpan().SequenceEqual(payload))
                return new StorageConnectionTestResult(false, $"{StorageProviderNames.Display(code)} returned different bytes than were written.");
            await _fileStorage.DeleteAsync(tenantId, path, storage, cancellationToken);
            return new StorageConnectionTestResult(true, null);
        }
        catch (Exception ex) when (ex is InvalidOperationException or FileNotFoundException or HttpRequestException or NotSupportedException)
        {
            return new StorageConnectionTestResult(false, ex.Message);
        }
    }
}
