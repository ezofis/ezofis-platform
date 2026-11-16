using System.Text;
using Azure.Storage.Blobs;
using Microsoft.Extensions.Options;
using SaaSApp.BlobStorage;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Options;
using SaaSApp.Repository.Infrastructure.Storage;
using Xunit;

namespace SaaSApp.Api.Tests;

public sealed class RepositoryFileStorageRouterTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "ezofis-router-tests", Guid.NewGuid().ToString("N"));
    private readonly Guid _tenantId = Guid.NewGuid();

    public void Dispose()
    {
        if (Directory.Exists(_root))
            Directory.Delete(_root, recursive: true);
    }

    [Theory]
    [InlineData(null, "EZOFIS")]
    [InlineData("  ", "EZOFIS")]
    [InlineData("ezofis", "EZOFIS")]
    [InlineData("ONE_DRIVE", "ONEDRIVE")]
    [InlineData("OneDrive", "ONEDRIVE")]
    [InlineData("GoogleDrive", "GOOGLE_DRIVE")]
    [InlineData("gcp", "GCP")]
    public void StorageRef_NormalizesCodes(string? code, string expected)
    {
        Assert.Equal(expected, StorageRef.From(code).Code);
    }

    [Fact]
    public void StorageRef_DropsEmptyBindingId()
    {
        Assert.Null(StorageRef.From("EZOFIS", Guid.Empty).BindingId);
        var id = Guid.NewGuid();
        Assert.Equal(id, StorageRef.From("EZOFIS", id).BindingId);
        Assert.True(StorageRef.From(null).IsEzofis);
    }

    [Fact]
    public async Task Ezofis_LocalDisk_SaveReadRangeCopyDelete_RoundTrips()
    {
        var router = CreateLocalRouter();
        var storage = StorageRef.From("EZOFIS", Guid.NewGuid());
        var bytes = Encoding.UTF8.GetBytes("0123456789abcdef");

        var path = await router.SaveAsync(
            _tenantId, Guid.NewGuid(), Guid.NewGuid(), "invoice.pdf", new MemoryStream(bytes), storage,
            "archive/Invoices/ACME/invoice.pdf");
        Assert.Equal("archive/Invoices/ACME/invoice.pdf", path);

        await using (var read = await router.OpenReadAsync(_tenantId, path, storage))
        {
            using var copy = new MemoryStream();
            await read.CopyToAsync(copy);
            Assert.Equal(bytes, copy.ToArray());
        }

        Assert.Equal(Encoding.UTF8.GetBytes("4567"), await router.ReadRangeAsync(_tenantId, path, storage, 4, 4));
        // Past the end: only what is there.
        Assert.Equal(Encoding.UTF8.GetBytes("ef"), await router.ReadRangeAsync(_tenantId, path, storage, 14, 10));

        var copied = await router.CopyAsync(_tenantId, path, "archive/Invoices/ACME/invoice_v2.pdf", storage);
        Assert.Equal("archive/Invoices/ACME/invoice_v2.pdf", copied);

        await router.DeleteAsync(_tenantId, path, storage);
        await Assert.ThrowsAsync<FileNotFoundException>(() => router.OpenReadAsync(_tenantId, path, storage));
        await using var stillThere = await router.OpenReadAsync(_tenantId, copied, storage);
        Assert.Equal(bytes.Length, stillThere.Length);
    }

    [Fact]
    public async Task Save_WithoutPath_UsesTheFlatRepositoryPath()
    {
        var router = CreateLocalRouter();
        var repositoryId = Guid.NewGuid();
        var itemId = Guid.NewGuid();

        var path = await router.SaveAsync(
            _tenantId, repositoryId, itemId, "Scan.TIFF", new MemoryStream([1, 2, 3]), StorageRef.Ezofis);

        Assert.Equal(RepositoryFilePathHelper.BuildFlatRelativePath(repositoryId, itemId, "Scan.TIFF"), path);
    }

    [Fact]
    public async Task UnknownProvider_IsNotSupported_AndCannotBeRead()
    {
        var router = CreateLocalRouter();
        var onedrive = StorageRef.From("ONE_DRIVE", Guid.NewGuid());

        Assert.False(router.CanRead(onedrive));
        Assert.True(router.CanRead(StorageRef.Ezofis));
        var ex = await Assert.ThrowsAsync<NotSupportedException>(() =>
            router.SaveAsync(_tenantId, Guid.NewGuid(), Guid.NewGuid(), "a.pdf", new MemoryStream([1]), onedrive, "archive/a.pdf"));
        Assert.Contains("ONEDRIVE", ex.Message);
    }

    [Fact]
    public async Task Router_DispatchesByCode_PassingTheBinding()
    {
        var fake = new RecordingProvider("GCP");
        var router = new RepositoryFileStorageRouter([CreateEzofisProvider(), fake]);
        var bindingId = Guid.NewGuid();
        var storage = StorageRef.From("gcp", bindingId);

        await router.SaveAsync(_tenantId, Guid.NewGuid(), Guid.NewGuid(), "a.pdf", new MemoryStream([1]), storage, "archive/x/a.pdf");
        await router.DeleteAsync(_tenantId, "archive/x/a.pdf", storage);

        Assert.Equal(["save:archive/x/a.pdf", "delete:archive/x/a.pdf"], fake.Calls);
        Assert.All(fake.Bindings, b => Assert.Equal(bindingId, b));
    }

    private RepositoryFileStorageRouter CreateLocalRouter() => new([CreateEzofisProvider()]);

    private EzofisStorageProvider CreateEzofisProvider()
    {
        var blob = new UnconfiguredBlobStorage();
        var local = new LocalRepositoryFileStorage(
            Microsoft.Extensions.Options.Options.Create(new RepositoryFileStorageOptions { LocalRootPath = _root }));
        return new EzofisStorageProvider(blob, new EzofisBlobRepositoryFileStorage(blob), local);
    }

    private sealed class UnconfiguredBlobStorage : IEzofisBlobStorageService
    {
        public bool IsConfigured => false;
        public BlobContainerClient GetTenantContainer(Guid tenantId, bool createIfNotExists = true) =>
            throw new InvalidOperationException("Blob is not configured in this test.");
        public BlobClient GetBlobClient(Guid tenantId, string blobPath, bool createContainerIfNotExists = true) =>
            throw new InvalidOperationException("Blob is not configured in this test.");
    }

    private sealed class RecordingProvider(string code) : IStorageProvider
    {
        public List<string> Calls { get; } = [];
        public List<Guid?> Bindings { get; } = [];
        public string Code => code;
        public bool CanRead => true;

        public Task<string> SaveAsync(Guid tenantId, StorageRef storage, string relativePath, Stream content, CancellationToken cancellationToken)
        {
            Record("save", storage, relativePath);
            return Task.FromResult(relativePath);
        }

        public Task<Stream> OpenReadAsync(Guid tenantId, StorageRef storage, string relativePath, CancellationToken cancellationToken)
        {
            Record("read", storage, relativePath);
            return Task.FromResult<Stream>(new MemoryStream());
        }

        public Task<byte[]> ReadRangeAsync(Guid tenantId, StorageRef storage, string relativePath, long offset, int length, CancellationToken cancellationToken)
        {
            Record("range", storage, relativePath);
            return Task.FromResult(Array.Empty<byte>());
        }

        public Task DeleteAsync(Guid tenantId, StorageRef storage, string relativePath, CancellationToken cancellationToken)
        {
            Record("delete", storage, relativePath);
            return Task.CompletedTask;
        }

        public Task<string> CopyAsync(Guid tenantId, StorageRef storage, string sourceRelativePath, string destinationRelativePath, CancellationToken cancellationToken)
        {
            Record("copy", storage, destinationRelativePath);
            return Task.FromResult(destinationRelativePath);
        }

        private void Record(string op, StorageRef storage, string path)
        {
            Calls.Add($"{op}:{path}");
            Bindings.Add(storage.BindingId);
        }
    }
}
