using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Options;
using SaaSApp.Repository.Infrastructure.Jobs;
using SaaSApp.Repository.Infrastructure.Services;
using SaaSApp.Repository.Infrastructure.Storage;
using SaaSApp.SharedKernel.Options;

namespace SaaSApp.Repository.Infrastructure;

public static class RepositoryInfrastructureServiceCollectionExtensions
{
    public static IServiceCollection AddRepositoryInfrastructure(this IServiceCollection services, IConfiguration configuration)
    {
        services.Configure<AgentsChatOptions>(configuration.GetSection(AgentsChatOptions.SectionName));
        services.Configure<RepositoryFileStorageOptions>(configuration.GetSection(RepositoryFileStorageOptions.SectionName));
        services.Configure<RepositoryLargeUploadOptions>(configuration.GetSection(RepositoryLargeUploadOptions.SectionName));
        services.Configure<RepositoryShareOptions>(configuration.GetSection(RepositoryShareOptions.SectionName));
        services.Configure<RepositorySignRequestOptions>(configuration.GetSection(RepositorySignRequestOptions.SectionName));
        services.Configure<RepositoryPythonAssistantOptions>(configuration.GetSection(RepositoryPythonAssistantOptions.SectionName));
        services.AddHttpClient<IOcrExtractionService, OcrExtractionService>();
        // TIFF -> searchable PDF (bulk upload); OCR of a long multi-page TIFF takes minutes.
        services.AddHttpClient<ITiffPdfConverter, TiffPdfConverterClient>(client => client.Timeout = TimeSpan.FromMinutes(15));
        services.AddHttpClient<IRepositoryAiSummaryService, RepositoryAiSummaryService>();
        services.AddHttpClient(nameof(RepositoryPythonAssistantClient), (sp, client) =>
        {
            var opts = sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<RepositoryPythonAssistantOptions>>().Value;
            var timeout = opts.TimeoutSeconds > 0 ? opts.TimeoutSeconds : 120;
            client.Timeout = TimeSpan.FromSeconds(timeout);
        });
        services.AddScoped<IRepositoryPythonAssistantClient, RepositoryPythonAssistantClient>();
        services.AddHttpClient<IDocumentIntelligentAgentClient, DocumentIntelligentAgentClient>(client =>
        {
            client.Timeout = TimeSpan.FromMinutes(5);
        });
        // Static-metadata OCR: blob download + OCR + field extraction on the agents can take minutes.
        services.AddHttpClient<IStaticMetadataOcrClient, StaticMetadataOcrClient>(client =>
        {
            client.Timeout = TimeSpan.FromMinutes(5);
        });
        services.AddHttpClient<IRepositoryPiiFieldService, RepositoryPiiFieldService>(client =>
        {
            client.Timeout = TimeSpan.FromSeconds(90);
        });
        services.AddScoped<IRepositorySchemaService, RepositorySchemaService>();
        services.AddScoped<IRetentionPolicyService, Retention.RetentionPolicyService>();
        services.TryAddSingleton(TimeProvider.System);
        services.AddScoped<IRetentionPreviewService, Retention.RetentionPreviewService>();
        services.AddScoped<IRetentionApprovalService, Retention.RetentionApprovalService>();
        services.AddScoped<IRetentionItemService, Retention.RetentionItemService>();
        services.Configure<RetentionOptions>(configuration.GetSection(RetentionOptions.SectionName));
        services.AddScoped<Retention.RetentionRunnerFactory>();
        services.AddScoped<IRetentionDeleteNowService, Retention.RetentionDeleteNowService>();
        services.AddScoped<IRetentionManualRunService, Retention.RetentionManualRunService>();
        // The daily sweep is OFF unless Retention:Enabled=true (unlike WorkflowSla, which defaults on).
        if (configuration.GetValue($"{RetentionOptions.SectionName}:Enabled", false))
            services.AddHostedService<Retention.RetentionBackgroundService>();
        services.AddScoped<IRepositoryStorageSeedService, RepositoryStorageSeedService>();
        services.AddScoped<IStaticRepositoryProvisioner, StaticRepositoryProvisioner>();
        services.AddScoped<IRepositoryBrowseService, RepositoryBrowseService>();
        services.AddScoped<IRepositoryFolderService, RepositoryFolderService>();
        services.AddScoped<IRepositoryItemQueryService, RepositoryItemQueryService>();
        services.AddScoped<IRepositoryItemVersionService, RepositoryItemVersionService>();
        services.AddScoped<IRepositoryRelatedDocumentsService, RepositoryRelatedDocumentsService>();
        services.AddScoped<IRepositoryItemActivityService, RepositoryItemActivityService>();
        services.AddScoped<LocalRepositoryFileStorage>();
        services.AddScoped<EzofisBlobRepositoryFileStorage>();
        // Storage providers, picked by code in RepositoryFileStorageRouter. Add one line per new provider.
        services.AddScoped<EzofisStorageProvider>();
        services.AddScoped<IStorageProvider>(sp => sp.GetRequiredService<EzofisStorageProvider>());
        services.AddSingleton<Storage.Cloud.GcpPlatformAccount>();
        services.AddSingleton<IGcpPlatformAccountInfo>(sp => sp.GetRequiredService<Storage.Cloud.GcpPlatformAccount>());
        services.AddScoped<IStorageProvider, Storage.Cloud.GcsStorageProvider>();
        services.AddScoped<IStorageProvider, Storage.Cloud.OneDriveStorageProvider>();
        services.AddScoped<IStorageProvider, Storage.Cloud.GoogleDriveStorageProvider>();
        services.AddScoped<IStorageProvider, Storage.Share.OnPremShareStorageProvider>();
        services.AddScoped<StorageBindingResolver>();
        services.AddScoped<IRepositoryStorageConnectionTester, StorageConnectionTester>();
        services.AddScoped<IRepositoryStorageSwitchService, RepositoryStorageSwitchService>();
        services.AddScoped<IRepositoryTrashService, RepositoryTrashService>();
        services.AddScoped<IRepositoryAutomationService, RepositoryAutomationService>();
        services.AddScoped<StorageSwitchJob>();
        services.AddScoped<IRepositoryAgentFileLinks, RepositoryAgentFileLinks>();
        services.AddHttpClient("repository-cloud-storage");
        // The Workflow module (connectors) registers the real one; this keeps other hosts resolvable.
        services.TryAddScoped<IStorageConnectorAccess, Storage.Cloud.UnavailableStorageConnectorAccess>();
        services.AddScoped<IRepositoryFileStorage, RepositoryFileStorageRouter>();
        services.AddScoped<RepositoryWorkflowAttachService>();
        services.AddScoped<IRepositoryFileUploadService, RepositoryFileUploadService>();
        services.AddScoped<IRepositoryArchiveFileUploadService, RepositoryArchiveFileUploadService>();
        services.AddScoped<IRepositoryItemRefileService, RepositoryItemRefileService>();
        services.AddScoped<IRepositoryUploadIndexService, RepositoryUploadIndexService>();
        services.AddScoped<LargeUploadStorage>();
        services.AddScoped<IRepositoryLargeUploadService, RepositoryLargeUploadService>();
        services.AddScoped<IRepositoryItemShareService, RepositoryItemShareService>();
        services.AddScoped<IShareGuestUserProvisioningService, ShareGuestUserProvisioningService>();
        services.AddScoped<IRepositorySecurityService, RepositorySecurityService>();
        services.AddScoped<IRepositorySignRequestService, RepositorySignRequestService>();
        services.AddScoped<ArchiveStageItemJob>();
        services.AddScoped<BulkUploadOcrJob>();
        return services;
    }
}
