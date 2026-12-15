using Hangfire;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog;
using SaaSApp.Catalog.Persistence;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Services.Files;

public static class FilesServiceCollectionExtensions
{
    /// <summary>Upload sessions and download links (design 9.4).</summary>
    public static IServiceCollection AddFilesServices(this IServiceCollection services, IConfiguration configuration)
    {
        services.Configure<FilesOptions>(configuration.GetSection(FilesOptions.SectionName));
        services.AddSingleton<FileLinkTokens>();
        services.AddSingleton<IUploadSessionStore, PostgresUploadSessionStore>();
        services.AddSingleton<IUploadStagingStorage, UploadStagingStorage>();
        services.AddScoped<IUploadTargetFinisher, UploadTargetFinisher>();
        services.AddScoped<UploadSessionService>();
        services.AddScoped<IStagedUploads>(sp => sp.GetRequiredService<UploadSessionService>());
        services.AddScoped<IDownloadTargets, DownloadTargets>();
        services.AddScoped<DownloadLinkService>();
        services.AddHttpClient<PdfGenerationService>(c => c.Timeout = TimeSpan.FromSeconds(90));
        services.AddScoped<UploadSessionCleanupJob>();
        return services;
    }
}

/// <summary>
/// Hourly: removes the bytes of ended uploads (expired, cancelled, refused, finished into a target) in every organization
/// that has upload sessions, and rows older than 30 days. Each new upload also cleans up a little in its own organization.
/// </summary>
public sealed class UploadSessionCleanupJob
{
    public const string JobId = "files-upload-cleanup";

    private readonly IDbContextFactory<CatalogDbContext> _catalog;
    private readonly ITenantConnectionStringResolver _tenants;
    private readonly UploadSessionService _uploads;
    private readonly ILogger<UploadSessionCleanupJob> _logger;

    public UploadSessionCleanupJob(
        IDbContextFactory<CatalogDbContext> catalog,
        ITenantConnectionStringResolver tenants,
        UploadSessionService uploads,
        ILogger<UploadSessionCleanupJob> logger)
    {
        _catalog = catalog;
        _tenants = tenants;
        _uploads = uploads;
        _logger = logger;
    }

    [AutomaticRetry(Attempts = 0)]
    [DisableConcurrentExecution(timeoutInSeconds: 600)]
    [JobDisplayName("Files · remove ended uploads")]
    public async Task Execute()
    {
        await using var db = await _catalog.CreateDbContextAsync();
        var tenantIds = await db.Tenants.AsNoTracking().Where(t => t.IsActive).Select(t => t.Id).ToListAsync();
        var removed = 0;
        foreach (var tenantId in tenantIds)
        {
            try
            {
                var connection = await _tenants.GetConnectionStringAsync(tenantId, CancellationToken.None);
                if (string.IsNullOrWhiteSpace(connection))
                    continue;
                // Every tenant is visited in turn: no pooled connection may stay behind for each.
                connection = TenantConnectionPool.WithoutPooling(connection);
                if (!await HasUploadTableAsync(connection))
                    continue;
                removed += await _uploads.SweepAsync(tenantId, connection, 500, CancellationToken.None);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Upload clean-up failed for tenant {TenantId}.", tenantId);
            }
        }

        if (removed > 0)
            _logger.LogInformation("Upload clean-up removed the bytes of {Count} ended uploads.", removed);
    }

    /// <summary>Organizations that never used upload sessions have no table: skip them without creating it.</summary>
    private static async Task<bool> HasUploadTableAsync(string connection)
    {
        await using var conn = new Npgsql.NpgsqlConnection(connection);
        await conn.OpenAsync();
        await using var cmd = new Npgsql.NpgsqlCommand("SELECT to_regclass('files.upload_sessions') IS NOT NULL", conn);
        return await cmd.ExecuteScalarAsync() is true;
    }
}
