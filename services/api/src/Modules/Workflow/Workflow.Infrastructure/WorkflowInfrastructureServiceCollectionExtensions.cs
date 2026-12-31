using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Jobs;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Persistence;
using SaaSApp.Workflow.Infrastructure.Services;
using SaaSApp.Workflow.Infrastructure.Services.ConnectorAdapters;
using SaaSApp.Workflow.Infrastructure.Services.RecordSources;
using SaaSApp.SharedKernel.Options;

namespace SaaSApp.Workflow.Infrastructure;

public static class WorkflowInfrastructureServiceCollectionExtensions
{
    public static IServiceCollection AddWorkflowInfrastructure(this IServiceCollection services, IConfiguration configuration)
    {
        var slowQueryThresholdMs = configuration.GetValue<int?>("Performance:SlowSqlThresholdMs") ?? 500;
        // Database-per-tenant: WorkflowDbContext is created per request with the tenant's connection string (set by middleware).
        services.AddScoped<WorkflowDbContext>(sp =>
        {
            var tenantConnection = sp.GetRequiredService<ITenantConnectionProvider>();
            var connectionString = tenantConnection.ConnectionString
                ?? throw new InvalidOperationException("Tenant connection string has not been set for this request. Ensure tenant resolution middleware runs and the tenant exists in the catalog.");
            var optionsBuilder = new DbContextOptionsBuilder<WorkflowDbContext>();
            optionsBuilder.UseNpgsql(connectionString, npgsql =>
            {
                npgsql.MigrationsHistoryTable("__EFMigrationsHistory", WorkflowDbContext.SchemaName);
                npgsql.EnableRetryOnFailure(
                    maxRetryCount: 5,
                    maxRetryDelay: TimeSpan.FromSeconds(30),
                    errorCodesToAdd: null);
            });
            optionsBuilder.LogTo(
                action: message =>
                {
                    if (!message.Contains("Executed DbCommand", StringComparison.Ordinal) ||
                        !TryGetCommandDurationMs(message, out var durationMs) ||
                        durationMs < slowQueryThresholdMs)
                    {
                        return;
                    }

                    Console.WriteLine($"SLOW SQL ({durationMs:F0}ms): {message}");
                },
                minimumLevel: LogLevel.Information);
            // Audit & Logs: tell the row-change triggers who is making the change.
            if (sp.GetService<IAuditSession>() is { } auditSession)
                optionsBuilder.AddInterceptors(new AuditSessionConnectionInterceptor(auditSession));
            var tenantProvider = sp.GetRequiredService<ITenantProvider>();
            return new WorkflowDbContext(optionsBuilder.Options, tenantProvider);
        });

        services.Configure<AgentsChatOptions>(configuration.GetSection(AgentsChatOptions.SectionName));
        services.AddScoped<IWorkflowInstanceStore, WorkflowInstanceStore>();
        services.AddScoped<IWorkflowGeneratedAttachmentStore, WorkflowGeneratedAttachmentStore>();
        services.AddScoped<IWorkflowRepository, WorkflowRepository>();
        services.AddScoped<IUnitOfWork, WorkflowUnitOfWork>();
        services.AddScoped<CurrentUserProvider>();
        services.AddScoped<ICurrentUserProvider, AmbientCurrentUserProvider>();
        services.AddScoped<ITenantContext, WorkflowTenantContext>();
        services.AddScoped<IWorkflowTableCreator, WorkflowTableCreator>();
        services.AddScoped<IDynamicTableRepository, DynamicTableRepository>();
        
        // New services for full workflow creation
        services.AddScoped<IWorkflowJsonStorageService, WorkflowJsonStorageService>();
        services.AddScoped<IFormJsonStorageService, FormJsonStorageService>();
        services.AddScoped<IWorkflowRowSubWorkflowService, WorkflowRowSubWorkflowService>();
        services.AddScoped<IMasterOpenRequestRefreshService, MasterOpenRequestRefreshService>();
        services.AddScoped<IFormService, FormService>();
        services.AddScoped<SaaSApp.Workflow.Application.Tables.IFormTableAccess, Services.Tables.FormTableLinkStore>();
        services.AddScoped<IFormDesignStore, FormDesignStore>();
        services.AddScoped<IFormDesignService, FormDesignService>();
        services.AddScoped<IFormEntryService, FormEntryService>();
        services.AddScoped<IEzfbEntryIdMigrationService, EzfbEntryIdMigrationService>();
        services.AddScoped<IWorkflowTicketSearchService, WorkflowTicketSearchService>();
        services.AddScoped<IWorkflowTicketNumberService, WorkflowTicketNumberService>();
        services.AddScoped<IWorkflowRequestRenumberService, WorkflowRequestRenumberService>();
        services.AddScoped<IFormMasterFileUploadService, FormMasterFileUploadService>();
        services.AddScoped<IConnectorService, ConnectorService>();
        services.AddScoped<ISapPurchaseOrderLookupService, SapPurchaseOrderLookupService>();
        services.AddScoped<IHanaCloudPurchaseOrderService, HanaCloudPurchaseOrderService>();
        services.AddHttpClient(nameof(SapPurchaseOrderLookupService));
        services.Configure<ConnectorOAuthOptions>(configuration.GetSection(ConnectorOAuthOptions.SectionName));
        services.AddHttpClient(nameof(IConnectorProviderAdapter));
        services.AddHttpClient(Services.Tables.GoogleSheetsLinkReader.HttpClientName, client => client.Timeout = TimeSpan.FromSeconds(60));
        services.AddScoped<IConnectorProviderAdapter, GcpConnectorAdapter>();
        services.AddScoped<IConnectorProviderAdapter, GoogleDriveConnectorAdapter>();
        services.AddScoped<IConnectorProviderAdapter, GoogleSheetsConnectorAdapter>();
        services.AddScoped<IConnectorProviderAdapter, GmailConnectorAdapter>();
        services.AddScoped<IConnectorProviderAdapter, OutlookConnectorAdapter>();
        services.AddScoped<IConnectorProviderAdapter, OneDriveConnectorAdapter>();
        services.AddScoped<IConnectorProviderAdapter, TeamsConnectorAdapter>();
        services.AddScoped<IConnectorProviderAdapter, DropboxConnectorAdapter>();
        services.AddScoped<IConnectorProviderAdapter, QuickBooksConnectorAdapter>();
        services.AddScoped<IConnectorProviderAdapter, XeroConnectorAdapter>();
        services.AddScoped<IConnectorProviderAdapter, SapConnectorAdapter>();
        services.AddScoped<IConnectorProviderAdapter, SapXsuaaConnectorAdapter>();
        // Encrypts connector tokens / client secrets at rest when ConnectorSecrets:Key is set.
        services.AddSingleton<ConnectorSecretProtector>();
        services.AddScoped<IConnectorSecretMigrationService, ConnectorSecretMigrationService>();
        services.AddScoped<IConnectorOAuthService, ConnectorOAuthService>();
        // Record sources: standard records (a purchase order, ...) read from a connection; one provider per system.
        services.AddScoped<IConnectorRecordProvider, QuickBooksRecordProvider>();
        services.AddScoped<IConnectorRecordProvider, XeroRecordProvider>();
        services.AddScoped<IConnectorRecordSourceService, ConnectorRecordSourceService>();
        // Connector tokens/settings for repository cloud storage (GCP, OneDrive, Google Drive).
        services.AddScoped<SaaSApp.Repository.Application.Contracts.IStorageConnectorAccess, StorageConnectorAccess>();
        services.AddScoped<IEmailIngestService, EmailIngestService>();
        services.AddScoped<EmailIngestActorResolver>();
        services.AddScoped<IEmailIngestNormalWorkflowStarter, EmailIngestNormalWorkflowStarter>();
        services.AddScoped<OcrToFormDataMapper>();
        services.AddScoped<IWorkflowEmailIngestLinker, WorkflowEmailIngestLinker>();
        services.AddScoped<WorkflowPdfFormDataMapper>();
        services.AddScoped<IMasterResolveService, MasterResolveService>();
        services.AddScoped<RunEmailIngestPollJob>();
        services.Configure<EmlAttachmentExtractionOptions>(configuration.GetSection(EmlAttachmentExtractionOptions.SectionName));
        services.AddScoped<IEmlAttachmentExtractionService, EmlAttachmentExtractionService>();
        services.AddScoped<IWorkflowSecurityService, WorkflowSecurityService>();
        services.AddScoped<IWorkflowInitiationService, WorkflowInitiationService>();
        services.AddScoped<IWorkflowSlaService, WorkflowSlaService>();
        services.AddScoped<IWorkflowMlService, WorkflowMlService>();
        services.AddScoped<WorkflowLegacyMailboxSyncService>();
        services.AddScoped<IWorkflowLegacyMailboxSyncService>(sp => sp.GetRequiredService<WorkflowLegacyMailboxSyncService>());
        services.AddScoped<IWorkflowStageActorService, WorkflowStageActorService>();
        services.AddScoped<IUserEmailLookup, UserEmailLookup>();
        services.AddScoped<SaaSApp.Workflow.Application.Design.IWorkflowDesignDirectory, SaaSApp.Workflow.Infrastructure.Services.WorkflowDesignDirectory>();
        services.AddScoped<IWorkflowLegacyMailboxQueryService, WorkflowLegacyMailboxQueryService>();
        services.AddScoped<IWorkflowInstanceHistoryService, WorkflowInstanceHistoryService>();
        services.AddSingleton<WorkflowInsightQueue>();
        services.AddSingleton<IWorkflowInsightQueue>(sp => sp.GetRequiredService<WorkflowInsightQueue>());
        services.AddHostedService<WorkflowInsightWorker>();
        services.AddHttpClient(nameof(WorkflowInsightService), client => client.Timeout = TimeSpan.FromSeconds(90));
        services.AddScoped<IWorkflowInsightService, WorkflowInsightService>();
        services.AddScoped<IWorkflowProcessAddonService, WorkflowProcessAddonService>();
        services.AddScoped<WorkflowDelegationMailService>();
        services.Configure<TwilioSmsOptions>(configuration.GetSection(TwilioSmsOptions.SectionName));
        services.AddHttpClient(nameof(TwilioSmsSender), client => client.Timeout = TimeSpan.FromSeconds(20));
        services.AddScoped<ISmsSender, TwilioSmsSender>();
        services.AddScoped<WorkflowSlaNotifier>();
        services.AddScoped<WorkflowSlaTimerService>();
        services.AddScoped<IWorkflowSlaInsightService, WorkflowSlaInsightService>();
        services.AddScoped<WorkflowSlaOutboxSender>();
        services.Configure<WorkflowSlaOptions>(configuration.GetSection(WorkflowSlaOptions.SectionName));
        // SLA is always on for all tenants; only an explicit WorkflowSla:Enabled=false turns it off.
        if (configuration.GetValue($"{WorkflowSlaOptions.SectionName}:Enabled", true))
            services.AddHostedService<WorkflowSlaBackgroundService>();
        services.Configure<WorkflowDynamicUserOptions>(configuration.GetSection(WorkflowDynamicUserOptions.SectionName));
        services.AddScoped<WorkflowDynamicAssigneeService>();
        services.AddScoped<IWorkflowDynamicAssigneeService>(sp => sp.GetRequiredService<WorkflowDynamicAssigneeService>());
        services.AddScoped<IWorkflowLegacyTransactionSyncService, WorkflowLegacyTransactionSyncService>();
        services.AddScoped<IWorkflowInboxShareAssignmentService, WorkflowInboxShareAssignmentService>();
        services.AddScoped<IApDashboardQueryService, ApDashboardQueryService>();
        services.AddHttpClient(nameof(ApDashboardInsightsClient), client =>
        {
            client.Timeout = TimeSpan.FromSeconds(ApDashboardInsightsDefaults.TimeoutSeconds);
        });
        services.AddScoped<IApDashboardInsightsClient, ApDashboardInsightsClient>();
        services.Configure<DashboardPythonOptions>(configuration.GetSection(DashboardPythonOptions.SectionName));
        services.AddHttpClient(nameof(DashboardPythonClient), (sp, client) =>
        {
            var opts = sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<DashboardPythonOptions>>().Value;
            var seconds = Math.Clamp(opts.TimeoutSeconds, 5, 300);
            client.Timeout = TimeSpan.FromSeconds(seconds);
        });
        services.AddScoped<IDashboardPythonClient, DashboardPythonClient>();
        services.AddScoped<IWorkflowStepSyncService, WorkflowStepSyncService>();
        services.AddScoped<IWorkflowStartBootstrapService, WorkflowStartBootstrapService>();
        services.AddScoped<StagedFileEzfbBinder>();
        services.AddScoped<IWorkflowApAgentMoveNextService, WorkflowApAgentMoveNextService>();
        services.AddScoped<IWorkflowEzfbFormDataLoader, WorkflowEzfbFormDataLoader>();
        services.AddHttpClient(nameof(WorkflowPdfGenerationService), (sp, client) =>
        {
            var opts = sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<WorkflowPdfGenerationOptions>>().Value;
            var seconds = Math.Clamp(opts.TimeoutSeconds, 5, 600);
            client.Timeout = TimeSpan.FromSeconds(seconds);
        });
        services.AddScoped<IWorkflowPdfGenerationService, WorkflowPdfGenerationService>();
        services.AddScoped<IApAgentJobProgressService, ApAgentJobProgressService>();
        services.AddScoped<IApAgentJobStatusService, ApAgentJobStatusService>();
        services.Configure<FormMasterFileImportOptions>(configuration.GetSection(FormMasterFileImportOptions.SectionName));
        services.Configure<WorkflowMoveNotificationOptions>(configuration.GetSection(WorkflowMoveNotificationOptions.SectionName));
        services.AddScoped<IWorkflowMoveNotificationService, WorkflowMoveNotificationService>();
        services.AddScoped<IWorkflowNotificationQueryService, WorkflowNotificationQueryService>();
        services.AddHttpClient(nameof(MasterFileImportPythonPipelineService), client =>
        {
            client.Timeout = Timeout.InfiniteTimeSpan;
        });
        services.AddScoped<IMasterFileImportPythonPipelineService, MasterFileImportPythonPipelineService>();
        services.AddScoped<IMasterFileImportPythonJobClient, MasterFileImportPythonJobClient>();
        services.AddScoped<RunMasterFileImportPythonJob>();
        services.Configure<ApAgentOptions>(configuration.GetSection(ApAgentOptions.SectionName));
        services.Configure<WorkflowPdfGenerationOptions>(configuration.GetSection(WorkflowPdfGenerationOptions.SectionName));
        services.Configure<EmailIngestOptions>(configuration.GetSection(EmailIngestOptions.SectionName));
        services.Configure<GmailPushOptions>(configuration.GetSection(GmailPushOptions.SectionName));
        services.AddScoped<IGmailPushService, GmailPushService>();
        services.Configure<OutlookPushOptions>(configuration.GetSection(OutlookPushOptions.SectionName));
        services.AddHttpClient(nameof(OutlookPushService), client => client.Timeout = TimeSpan.FromSeconds(30));
        services.AddScoped<IOutlookPushService, OutlookPushService>();
        services.Configure<WatchFoxOptions>(configuration.GetSection(WatchFoxOptions.SectionName));
        services.AddHttpClient(nameof(WatchFoxWebhookService), client =>
        {
            client.Timeout = TimeSpan.FromMinutes(2);
        });
        services.AddSingleton<WatchFoxWatchStore>();
        services.AddScoped<IWatchFoxWebhookService, WatchFoxWebhookService>();
        services.AddSingleton<WorkflowEmailWebhookStore>();
        services.AddScoped<IWorkflowEmailSettingsService, WorkflowEmailSettingsService>();
        services.AddHttpClient(nameof(LayaEmailClassifier));
        services.AddScoped<ILayaEmailClassifier, LayaEmailClassifier>();
        services.AddScoped<WorkflowEmailDispatcher>();
        // Laptop only: keeps locally connected test mailboxes away from dev (see EmailIngestOptions.LocalTestMode).
        if (configuration.GetValue("EmailIngest:LocalTestMode", false))
            services.AddHostedService<LocalTestMailboxPoller>();
        services.AddSingleton<EmailIntakeStatusStore>();
        services.AddSingleton<IEmailIntakeActivityService, EmailIntakeActivityService>();
        services.AddHttpClient(nameof(EmailIntakeEmlService), client =>
        {
            client.Timeout = TimeSpan.FromMinutes(2);
        });
        services.AddScoped<EmailIntakeEmlService>();
        services.AddScoped<IWorkflowEmailWebhookService, WorkflowEmailWebhookService>();
        services.AddScoped<RunWatchFoxInvoiceJob>();
        services.AddScoped<RunWatchFoxEnquiryJob>();
        services.AddHttpClient(nameof(ApAgentPythonPipelineService), client =>
        {
            client.Timeout = Timeout.InfiniteTimeSpan;
        });
        services.AddScoped<IApAgentPythonPipelineService, ApAgentPythonPipelineService>();
        services.AddScoped<IApAgentPilotAuthProvider, NullApAgentPilotAuthProvider>();
        services.AddScoped<IApAgentPythonJobClient, ApAgentPythonJobClient>();
        services.AddScoped<RunApAgentPythonJob>();
        services.AddHttpClient(nameof(FtlAgentPipelineService), client =>
        {
            client.Timeout = Timeout.InfiniteTimeSpan;
        });
        services.AddScoped<IFtlAgentPipelineService, FtlAgentPipelineService>();
        services.AddScoped<IFtlAgentJobClient, FtlAgentJobClient>();
        services.AddScoped<RunFtlAgentJob>();
        services.AddHttpClient(nameof(MjbUsAgentPipelineService), client =>
        {
            client.Timeout = Timeout.InfiniteTimeSpan;
        });
        services.AddScoped<IMjbUsMailWorkflowStarter, MjbUsMailWorkflowStarter>();
        services.AddScoped<IMjbUsAgentPipelineService, MjbUsAgentPipelineService>();
        services.AddScoped<IMjbUsAgentJobClient, MjbUsAgentJobClient>();
        services.AddScoped<IMjbUsAgentRetryService, MjbUsAgentRetryService>();
        services.AddScoped<RunMjbUsAgentJob>();
        services.AddHttpClient(nameof(WorkflowFtpStepService), client =>
        {
            client.Timeout = Timeout.InfiniteTimeSpan;
        });
        services.AddScoped<IWorkflowFtpStepService, WorkflowFtpStepService>();
        services.AddScoped<IWorkflowFtpStepJobClient, WorkflowFtpStepJobClient>();
        services.AddScoped<RunWorkflowFtpStepJob>();
        services.AddHttpClient(nameof(WorkflowPromptAgentStepService), client =>
        {
            client.Timeout = TimeSpan.FromMinutes(10);
        });
        services.AddScoped<IWorkflowPromptAgentStepService, WorkflowPromptAgentStepService>();
        services.AddScoped<IWorkflowPromptAgentStepJobClient, WorkflowPromptAgentStepJobClient>();
        services.AddScoped<RunWorkflowPromptAgentStepJob>();
        services.AddHttpClient(nameof(DocumentClassifier), client =>
        {
            client.Timeout = TimeSpan.FromMinutes(5); // includes the file's OCR
        });
        services.AddScoped<IDocumentClassifier, DocumentClassifier>();
        services.AddScoped<IWorkflowClassificationStepService, WorkflowClassificationStepService>();
        services.AddScoped<IWorkflowClassificationStepJobClient, WorkflowClassificationStepJobClient>();
        services.AddScoped<RunWorkflowClassificationStepJob>();
        services.AddHttpClient(nameof(QuanticsFormSyncService), client =>
        {
            client.Timeout = Timeout.InfiniteTimeSpan;
        });
        services.AddScoped<IQuanticsFormSyncService, QuanticsFormSyncService>();
        services.AddScoped<IQuanticsFormSyncJobClient, QuanticsFormSyncJobClient>();
        services.AddScoped<RunQuanticsFormSyncJob>();
        services.AddScoped<IWorkflowEndSyncService, WorkflowEndSyncService>();
        services.AddScoped<IWorkflowConditionRouter, WorkflowConditionRouter>();
        services.AddScoped<IWorkflowInstanceFormStore, WorkflowInstanceFormStore>();
        services.AddScoped<IWorkflowConnectorRunner, WorkflowConnectorRunner>();
        services.AddScoped<IWorkflowDelegationService, WorkflowDelegationService>();
        services.AddScoped<IWorkflowDelegationTransferScheduler, WorkflowDelegationTransferScheduler>();
        services.AddScoped<IWorkflowDelegationTransferService, WorkflowDelegationTransferService>();
        services.AddScoped<RunWorkflowDelegationTransferJob>();
        services.AddScoped<SaaSApp.Workflow.Application.Tables.IDataTableService, Services.Tables.DataTableService>();
        services.Configure<DataTableWebhookOptions>(configuration.GetSection(DataTableWebhookOptions.SectionName));
        services.AddSingleton<Services.Tables.DataTableWebhookRegistry>();
        services.AddSingleton<Services.Tables.DataTableJobRunner>();
        services.AddScoped<SaaSApp.Workflow.Application.Tables.IDataTableWebhookService, Services.Tables.DataTableWebhookService>();
        services.AddScoped<IPdfTemplateService, PdfTemplateService>();
        services.AddScoped<IWorkflowSubProcessService, WorkflowSubProcessService>();

        // Agents /chat intent=field_map: name matches need no model call; the rest is one call.
        services.AddHttpClient(nameof(FieldMappingService), client =>
        {
            client.Timeout = TimeSpan.FromSeconds(60);
        });
        services.AddScoped<IFieldMappingService, FieldMappingService>();

        return services;
    }

    private static bool TryGetCommandDurationMs(string message, out double durationMs)
    {
        durationMs = 0;
        var marker = "Executed DbCommand (";
        var start = message.IndexOf(marker, StringComparison.Ordinal);
        if (start < 0)
        {
            return false;
        }

        start += marker.Length;
        var end = message.IndexOf("ms)", start, StringComparison.Ordinal);
        if (end < 0)
        {
            return false;
        }

        var raw = message[start..end].Trim();
        return double.TryParse(raw, out durationMs);
    }
}
