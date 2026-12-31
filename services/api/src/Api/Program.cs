using Hangfire;
using Hangfire.Dashboard;
using Hangfire.PostgreSql;
using MediatR;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Identity.Web;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Middleware;
using SaaSApp.Api.Configuration;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.Jira;
using SaaSApp.Api.Services.Files;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Api.Services.OAuth;
using SaaSApp.Api.Services.MobilePush;
using SaaSApp.Api.Swagger;
using SaaSApp.Billing.Application;
using SaaSApp.Billing.Infrastructure;
using SaaSApp.Catalog;
using SaaSApp.Logging;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;
using SaaSApp.Reporting.Application;
using SaaSApp.Reporting.Infrastructure;
using SaaSApp.Security;
using SaaSApp.Users.Application;
using SaaSApp.Users.Infrastructure;
using SaaSApp.Workflow.Application;
using SaaSApp.Workflow.Infrastructure;
using SaaSApp.Workflow.Infrastructure.Jobs;
using SaaSApp.Dms.Infrastructure;
using Serilog;
using System.Reflection;
using System.Text;
using SaaSApp.BlobStorage;
using SaaSApp.Repository.Application;
using SaaSApp.Repository.Infrastructure;
using SaaSApp.ActivityLog.Application;
using SaaSApp.ActivityLog.Infrastructure;
using SaaSApp.SharedKernel.Options;

var builder = WebApplication.CreateBuilder(args);

builder.Configuration
    .AddJsonFile("appsettings.ActivityLog.json", optional: true, reloadOnChange: true)
    .AddJsonFile("appsettings.EventLog.json", optional: true, reloadOnChange: true);

// Production-only overrides (EzofisAuth, pool sizes, the single Hangfire server).
// Do NOT load this in Development — a local API must not register its own Hangfire server
// on the shared catalog database. Environment variables stay above this file so
// Hangfire__RunServerInApi can still turn the server off on a specific host.
if (builder.Environment.IsProduction())
{
    builder.Configuration.AddJsonFile("appsettings.Production.json", optional: true, reloadOnChange: true);
    builder.Configuration.AddEnvironmentVariables();
}


// Serilog + Application Insights (clear default providers to avoid duplicate log lines)
builder.Logging.ClearProviders();
builder.AddSaaSAppLogging();

// HTTPS enforcement (use 5001 in dev so redirect lands on the right port)
builder.Services.AddHttpsRedirection(options =>
{
    options.RedirectStatusCode = StatusCodes.Status307TemporaryRedirect;
    options.HttpsPort = builder.Environment.IsDevelopment() ? 5001 : 443;
});

// Multi-tenancy (database-per-tenant: catalog + tenant connection resolution)
builder.Services.AddMultiTenancy();
builder.Services.AddCatalog(builder.Configuration);
// API Playground: key storage (module) plus the X-API-Key check that lets a key call any endpoint.
builder.Services.AddPlaygroundInfrastructure();
builder.Services.AddScoped<SaaSApp.Api.Services.Templates.ITemplateCreateAccess, SaaSApp.Api.Services.Templates.TemplateCreateAccess>();
builder.Services.AddScoped<SaaSApp.Api.Services.Templates.ISystemTemplateStore, SaaSApp.Api.Services.Templates.SystemTemplateStore>();
builder.Services.AddScoped<SaaSApp.Api.Services.Playground.IPlaygroundKeyGate, SaaSApp.Api.Services.Playground.PlaygroundKeyGate>();
// Sandbox/Live rule for keys: Live keys only for a paid App.
builder.Services.AddSingleton<SaaSApp.Api.Services.Playground.IPlaygroundPlanGate, SaaSApp.Api.Services.Playground.PlaygroundPlanGate>();
builder.Services.AddSingleton(sp => new SaaSApp.Api.Services.Playground.PlaygroundRateLimiter(sp.GetRequiredService<IConfiguration>()));
// MCP keys (ezm_…): the MCP branch of the key middleware, MCP settings and session routes (docs/architecture/mcp-server-design.md).
builder.Services.AddMcpAccess(builder.Configuration);
// Browser sign-in (OAuth) for MCP, off unless Mcp:OAuth:Enabled (design 4.6).
builder.Services.AddMcpOAuth(builder.Configuration);
// Request rules for key calls and MCP confirmations: what happens next (N-10), the password rule (N-07), field
// corrections (N-09) and the "via" history writer (N-06). Services/Requests.
builder.Services.AddScoped<SaaSApp.Api.Services.Requests.RequestActService>();
builder.Services.AddScoped<SaaSApp.Api.Services.Requests.RequestViaRecorder>();
builder.Services.AddFilesServices(builder.Configuration);
builder.Services.AddScoped<ITenantSignupService, TenantSignupService>();
builder.Services.Configure<SaaSApp.Api.Services.Brevo.BrevoOptions>(builder.Configuration.GetSection(SaaSApp.Api.Services.Brevo.BrevoOptions.SectionName));
builder.Services.AddHttpClient<SaaSApp.Api.Services.Brevo.BrevoClient>(c => c.Timeout = TimeSpan.FromSeconds(30));
builder.Services.AddScoped<SaaSApp.Api.Services.Brevo.BrevoSyncJobs>();
builder.Services.AddScoped<SaaSApp.Api.Services.Brevo.BrevoQueue>();
builder.Services.AddScoped<SaaSApp.Api.Services.Brevo.TenantSubscriptionService>();
builder.Services.Configure<SaaSApp.Api.Services.Sandbox.SandboxOptions>(builder.Configuration.GetSection(SaaSApp.Api.Services.Sandbox.SandboxOptions.SectionName));
builder.Services.AddScoped<SaaSApp.Api.Services.Sandbox.SandboxService>();
// Background work (SLA, retention, email pickup, reports, agent jobs) skips tenants whose trial has ended.
builder.Services.Replace(ServiceDescriptor.Scoped<SaaSApp.MultiTenancy.ITenantLockCheck, SaaSApp.Api.Services.Sandbox.SandboxTenantLockCheck>());
builder.Services.AddScoped<SaaSApp.Api.Services.Sandbox.CreateSandboxJob>();
builder.Services.AddScoped<SaaSApp.Api.Services.Sandbox.GoLiveJob>();
builder.Services.AddScoped<SaaSApp.Api.Services.Sandbox.ITenantPlanProvider, SaaSApp.Api.Services.Sandbox.LicenseTenantPlanProvider>();
builder.Services.AddScoped<SaaSApp.Api.Services.Sandbox.SandboxSetupCopier>();
// License Module: Ed25519 key signing/verification and activation codes.
builder.Services.Configure<SaaSApp.Api.Services.Licensing.LicenseSigningOptions>(builder.Configuration.GetSection(SaaSApp.Api.Services.Licensing.LicenseSigningOptions.SectionName));
builder.Services.Configure<SaaSApp.Api.Services.Licensing.LicensingOptions>(builder.Configuration.GetSection(SaaSApp.Api.Services.Licensing.LicensingOptions.SectionName));
builder.Services.AddSingleton<SaaSApp.Api.Services.Licensing.Ed25519LicenseSigner>();
builder.Services.AddSingleton<SaaSApp.Api.Services.Licensing.ILicenseSigner>(sp => sp.GetRequiredService<SaaSApp.Api.Services.Licensing.Ed25519LicenseSigner>());
builder.Services.AddSingleton<SaaSApp.Api.Services.Licensing.ILicenseVerifier>(sp => sp.GetRequiredService<SaaSApp.Api.Services.Licensing.Ed25519LicenseSigner>());
builder.Services.AddSingleton<SaaSApp.Api.Services.Licensing.LicenseCodeService>();
builder.Services.Configure<SaaSApp.Api.Services.Licensing.LicenseApprovalOptions>(builder.Configuration.GetSection(SaaSApp.Api.Services.Licensing.LicenseApprovalOptions.SectionName));
builder.Services.AddScoped<SaaSApp.Api.Services.Licensing.LicenseCenterService>();
builder.Services.AddScoped<SaaSApp.Api.Services.Licensing.LicenseKeyMailer>();
// Bundled fonts for the License Certificate PDF (Linux hosts have no Arial / Courier New).
SaaSApp.Api.Services.Licensing.EzofisFontResolver.Install();
builder.Services.AddScoped<SaaSApp.Api.Services.Licensing.LicenseApplyService>();
// Self-serve Starter through Stripe Checkout (keys in git-ignored settings / app secrets).
builder.Services.Configure<SaaSApp.Api.Services.Licensing.StripeBillingOptions>(builder.Configuration.GetSection(SaaSApp.Api.Services.Licensing.StripeBillingOptions.SectionName));
// The Starter plan is read from Stripe by Price lookup key and cached (Stripe:PlanCacheSeconds).
builder.Services.AddSingleton<SaaSApp.Api.Services.Licensing.StarterPlanCatalog>();
builder.Services.AddScoped<SaaSApp.Api.Services.Licensing.StripeBillingService>();
// Staff console → Delete tenant (protected tenant ids / emails in TenantDeletion; EZOFIS Admin is always protected).
builder.Services.Configure<SaaSApp.Api.Services.TenantDeletion.TenantDeletionOptions>(builder.Configuration.GetSection(SaaSApp.Api.Services.TenantDeletion.TenantDeletionOptions.SectionName));
builder.Services.AddScoped<SaaSApp.Api.Services.TenantDeletion.TenantDeletionService>();
// Staff console → Tenants (list with filters, suspend / resume).
builder.Services.AddScoped<SaaSApp.Api.Services.StaffTenants.StaffTenantService>();
// Audit & Logs: one log database per customer (App + Sandbox). Off until AuditLogDatabase:Enabled = true.
builder.Services.Configure<SaaSApp.Api.Services.AuditLog.AuditLogDatabaseOptions>(builder.Configuration.GetSection(SaaSApp.Api.Services.AuditLog.AuditLogDatabaseOptions.SectionName));
builder.Services.AddScoped<SaaSApp.Api.Services.AuditLog.ILogDatabaseCreator, SaaSApp.Api.Services.AuditLog.LogDatabaseCreator>();
builder.Services.AddScoped<SaaSApp.Api.Services.AuditLog.IAuditLogDatabaseProvisioner, SaaSApp.Api.Services.AuditLog.AuditLogDatabaseProvisioner>();
builder.Services.AddHostedService<SaaSApp.Api.Services.AuditLog.AuditLogDatabaseBackfillService>();
// Audit & Logs capture: who made a change (row-change triggers), audit.Record, and the worker that copies each
// tenant's outbox to its log database. All do nothing while AuditLogDatabase:Enabled is off.
builder.Services.AddScoped<SaaSApp.MultiTenancy.IAuditSession, SaaSApp.Api.Services.AuditLog.HttpAuditSession>();
builder.Services.AddScoped<SaaSApp.ActivityLog.Application.Contracts.IAuditRecorder, SaaSApp.Api.Services.AuditLog.AuditRecorder>();
builder.Services.AddSingleton<SaaSApp.Api.Services.AuditLog.LogShippingStatus>();
builder.Services.AddHostedService<SaaSApp.Api.Services.AuditLog.LogShippingWorker>();
// Audit & Logs nightly job: partitions ahead, archive old App months to Blob (Parquet), drop old months, roll up totals.
builder.Services.Configure<SaaSApp.Api.Services.AuditLog.AuditLogArchiveOptions>(builder.Configuration.GetSection(SaaSApp.Api.Services.AuditLog.AuditLogArchiveOptions.SectionName));
builder.Services.AddSingleton<SaaSApp.Api.Services.AuditLog.IAuditLogArchiveStore, SaaSApp.Api.Services.AuditLog.BlobAuditLogArchiveStore>();
builder.Services.AddScoped<SaaSApp.Api.Services.AuditLog.AuditLogNightlyJob>();
// Settings › Audit & Logs reads the log database as ezofis_log_reader.
builder.Services.AddScoped<SaaSApp.Api.Services.AuditLog.AuditLogReader>();
builder.Services.AddScoped<SaaSApp.Api.Services.AuditLog.AuditNameResolver>();
// Once: the old Event Log of the live period goes to the log database too (AuditLogDatabase:CopyOldEventLogs).
builder.Services.AddScoped<SaaSApp.Api.Services.AuditLog.EventLogCopier>();
builder.Services.AddHostedService<SaaSApp.Api.Services.AuditLog.EventLogCopyService>();
// Dashboard › Monitoring alerts: rules in the log database, checked every 5 minutes; email (MailSettings) and Teams webhooks.
builder.Services.AddScoped<SaaSApp.Api.Services.AuditLog.IAlertNotifier, SaaSApp.Api.Services.AuditLog.AlertNotifier>();
builder.Services.AddScoped<SaaSApp.Api.Services.AuditLog.AlertCheckJob>();
builder.Services.AddHttpClient(SaaSApp.Api.Services.AuditLog.AlertNotifier.HttpClientName, c => c.Timeout = TimeSpan.FromSeconds(15))
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false }); // only the Teams host the admin saved
builder.Services.AddScoped<SaaSApp.Repository.Application.Contracts.IActivityCreditCharger, ActivityCreditCharger>();
builder.Services.AddScoped<SaaSApp.SharedKernel.Billing.ICreditGate, CreditGate>();
builder.Services.Configure<BrandingOptions>(builder.Configuration.GetSection(BrandingOptions.SectionName));
builder.Services.AddSingleton<IBrandingCryptoService, BrandingCryptoService>();
builder.Services.AddScoped<IBrandingService, BrandingService>();
builder.Services.AddScoped<SaaSApp.Api.Services.Portals.IPortalStore, SaaSApp.Api.Services.Portals.PortalStore>();
builder.Services.AddScoped(sp => new SaaSApp.Api.Services.Portals.PortalService(
    sp.GetRequiredService<SaaSApp.Api.Services.Portals.IPortalStore>(), sp.GetRequiredService<IConfiguration>()));
builder.Services.AddScoped<SaaSApp.Api.Services.Portals.IPortalRecords>(sp => sp.GetRequiredService<SaaSApp.Api.Services.Portals.PortalService>());
builder.Services.AddScoped<SaaSApp.Api.Services.Portals.IPortalWorkflowLookup, SaaSApp.Api.Services.Portals.PortalWorkflowLookup>();
builder.Services.AddScoped<IPortalLinkMailer, PortalLinkSmtpMailer>();
builder.Services.AddScoped<IPortalLinkShareService, PortalLinkShareService>();
builder.Services.AddScoped<SaaSApp.Api.Services.Forms.IFormPublicLinkService, SaaSApp.Api.Services.Forms.FormPublicLinkService>();
builder.Services.AddScoped<SaaSApp.Api.Services.Forms.IFormVisitorSignIn, SaaSApp.Api.Services.Forms.FormVisitorSignIn>();
builder.Services.AddScoped<IFolderCreationDraftService, FolderCreationDraftService>();
builder.Services.AddScoped<IWorkflowRequestDraftService, WorkflowRequestDraftService>();
builder.Services.AddScoped<IUserCreationDraftService, UserCreationDraftService>();
builder.Services.AddScoped<IReportBuilderDraftService, ReportBuilderDraftService>();
builder.Services.AddScoped<IDashboardSchemaService, DashboardSchemaService>();
builder.Services.AddScoped<IFtlCatalogService, FtlCatalogService>();
builder.Services.AddHttpClient<IPiiRedactedFileService, PiiRedactedFileService>(client =>
    client.Timeout = TimeSpan.FromMinutes(3));
builder.Services.Configure<TenantPilotUserOptions>(
    builder.Configuration.GetSection(TenantPilotUserOptions.SectionName));
builder.Services.Configure<SaaSApp.Security.PlatformStaffOptions>(
    builder.Configuration.GetSection(SaaSApp.Security.PlatformStaffOptions.SectionName));
builder.Services.Configure<ServiceAuthOptions>(
    builder.Configuration.GetSection(ServiceAuthOptions.SectionName));
builder.Services.AddSingleton<IServiceTokenIssuer, ServiceTokenIssuer>();
builder.Services.AddScoped<ITenantPilotUserProvisioningService, TenantPilotUserProvisioningService>();
builder.Services.Configure<TenantDefaultCreditOptions>(
    builder.Configuration.GetSection(TenantDefaultCreditOptions.SectionName));
builder.Services.Configure<JiraOptions>(
    builder.Configuration.GetSection(JiraOptions.SectionName));
builder.Services.Configure<AgentsChatOptions>(
    builder.Configuration.GetSection(AgentsChatOptions.SectionName));
builder.Services.AddHttpClient<JiraIssueClient>();
builder.Services.Configure<AiGatewayAdminOptions>(
    builder.Configuration.GetSection(AiGatewayAdminOptions.SectionName));
builder.Services.AddHttpClient<IAiGatewayAdminClient, AiGatewayAdminClient>();
// Retention policy drafting with the agents service (off unless RetentionAi:Enabled).
builder.Services.Configure<RetentionAiOptions>(builder.Configuration.GetSection(RetentionAiOptions.SectionName));
builder.Services.AddHttpClient<SaaSApp.Repository.Application.Contracts.IRetentionAiService, RetentionAiService>();
// The New Table chat with the agents service.
builder.Services.Configure<TableAiOptions>(builder.Configuration.GetSection(TableAiOptions.SectionName));
builder.Services.AddHttpClient<ITableAiService, TableAiService>();
builder.Services.Configure<ViewerOptions>(
    builder.Configuration.GetSection(ViewerOptions.SectionName));
builder.Services.AddHttpClient<IViewerUploadClient, ViewerUploadClient>();
// Settings-wizard help videos: private container, short-lived read-only links for signed-in users.
builder.Services.Configure<HelpVideoOptions>(
    builder.Configuration.GetSection(HelpVideoOptions.SectionName));
builder.Services.AddSingleton<HelpVideoLinkService>();
// Phone push for new inbox requests (EZOFIS mobile app): device tokens, Firebase sender, recurring inbox check.
builder.Services.Configure<MobilePushOptions>(builder.Configuration.GetSection(MobilePushOptions.SectionName));
builder.Services.AddScoped<MobilePushDeviceStore>();
builder.Services.AddHttpClient<FcmSender>();
builder.Services.AddScoped<RunMobilePushPollJob>();
builder.Services.Configure<SaaSApp.Api.ErrorCapture.ErrorCaptureOptions>(
    builder.Configuration.GetSection(SaaSApp.Api.ErrorCapture.ErrorCaptureOptions.SectionName));
builder.Services.AddHttpClient(SaaSApp.Api.ErrorCapture.PostHogErrorReporter.HttpClientName);
builder.Services.AddSingleton<SaaSApp.Api.ErrorCapture.PostHogErrorReporter>();
builder.Services.AddSingleton<SaaSApp.Api.ErrorCapture.IErrorReporter>(
    sp => sp.GetRequiredService<SaaSApp.Api.ErrorCapture.PostHogErrorReporter>());
builder.Services.AddHostedService(sp => sp.GetRequiredService<SaaSApp.Api.ErrorCapture.PostHogErrorReporter>());
// Copies usernames to catalog.UserTenants once after start, for sign-in by username.
builder.Services.AddHostedService<SaaSApp.Api.Services.UserTenantLoginNameBackfillService>();
builder.Services.AddScoped<SupportTicketStore>();
builder.Services.AddScoped<AgentActivityStore>();
builder.Services.AddScoped<LoginHistoryStore>();
// Mobile refresh tokens (off unless EzofisAuth:RefreshTokens:Enabled = true).
builder.Services.Configure<SaaSApp.Api.Options.RefreshTokenOptions>(
    builder.Configuration.GetSection(SaaSApp.Api.Options.RefreshTokenOptions.SectionName));
Microsoft.Extensions.DependencyInjection.Extensions.ServiceCollectionDescriptorExtensions.TryAddSingleton(builder.Services, TimeProvider.System);
builder.Services.AddScoped<SaaSApp.Api.Services.RefreshTokens.IRefreshTokenStore, SaaSApp.Api.Services.RefreshTokens.RefreshTokenStore>();
builder.Services.AddScoped<SaaSApp.Api.Services.RefreshTokens.IRefreshTokenService, SaaSApp.Api.Services.RefreshTokens.RefreshTokenService>();
builder.Services.AddScoped<SupportTicketEmailService>();
builder.Services.AddScoped<IWorkflowSchemaService, WorkflowSchemaService>();
builder.Services.AddScoped<IDmsSchemaService, DmsSchemaService>();
builder.Services.AddHttpClient(nameof(LegacyWorkflowTransactionService));
builder.Services.AddScoped<ILegacyWorkflowTransactionService, LegacyWorkflowTransactionService>();
builder.Services.AddScoped<SaaSApp.Workflow.Application.Contracts.IWorkflowStartAttachmentUploader, WorkflowStartAttachmentUploader>();
builder.Services.AddScoped<SaaSApp.Workflow.Application.Contracts.IWorkflowAttachmentArchiveService, WorkflowAttachmentArchiveService>();
builder.Services.AddScoped<WorkflowAttachmentEditService>();
builder.Services.AddScoped<IWorkflowAttachmentEditService>(sp => sp.GetRequiredService<WorkflowAttachmentEditService>());
builder.Services.AddScoped<IWorkflowAttachmentSignService>(sp => sp.GetRequiredService<WorkflowAttachmentEditService>());
builder.Services.AddScoped<SaaSApp.Workflow.Application.Contracts.IWorkflowAttachmentSignGate>(sp => sp.GetRequiredService<WorkflowAttachmentEditService>());
builder.Services.AddScoped<SaaSApp.Workflow.Application.Contracts.IWorkflowFormCompletionGate, SaaSApp.Api.Services.Requests.WorkflowFormCompletionGate>();
builder.Services.AddScoped<SaaSApp.Workflow.Application.Contracts.IWorkflowAttachmentPdfConversionService, WorkflowAttachmentPdfConversionService>();
builder.Services.AddMemoryCache();
// Data Protection keys (they encrypt authenticator secrets) live in the catalog database, under one fixed app name,
// so every instance and every redeploy reads the same keys. Without this each container makes new keys on start
// and the secrets saved before can no longer be read (POST /api/auth/2fa/complete failed with a 500).
var dataProtection = builder.Services.AddDataProtection().SetApplicationName("ezofis-api");
var dataProtectionConnection = builder.Configuration.GetConnectionString("DefaultConnection")
    ?? builder.Configuration.GetConnectionString("CatalogConnection");
if (!string.IsNullOrWhiteSpace(dataProtectionConnection))
{
    var keyRepository = new CatalogDataProtectionKeyRepository(dataProtectionConnection);
    dataProtection.AddKeyManagementOptions(options => options.XmlRepository = keyRepository);
}
var redisConnectionString = builder.Configuration.GetConnectionString("Redis");
if (!string.IsNullOrWhiteSpace(redisConnectionString))
{
    builder.Services.AddStackExchangeRedisCache(options =>
    {
        options.Configuration = redisConnectionString;
        options.InstanceName = builder.Configuration["Redis:InstanceName"] ?? "SaaSApp:";
    });
}
else
{
    // Redis optional: use in-memory distributed cache when no Redis connection is configured.
    builder.Services.AddDistributedMemoryCache();
}
builder.Services.AddScoped<ITwoFactorService, TwoFactorService>();
builder.Services.AddScoped<ILoginEmailOtpService, LoginEmailOtpService>();
builder.Services.AddScoped<ILoginSmsOtpService, LoginSmsOtpService>();
// Forgot password: emailed 6-digit code, then a new password. Codes live in the distributed cache only.
builder.Services.AddScoped<SaaSApp.Api.Services.PasswordReset.IPasswordResetDirectory, SaaSApp.Api.Services.PasswordReset.PasswordResetDirectory>();
builder.Services.AddScoped<SaaSApp.Api.Services.PasswordReset.IPasswordResetMailer, SaaSApp.Api.Services.PasswordReset.PasswordResetMailer>();
builder.Services.AddScoped<SaaSApp.Api.Services.PasswordReset.IPasswordResetService, SaaSApp.Api.Services.PasswordReset.PasswordResetService>();
builder.Services.AddHttpClient<ISocialTokenVerifier, SocialTokenVerifier>();
builder.Services.AddScoped<IEzofisAuthService, EzofisAuthService>();
builder.Services.AddScoped<IPortalMasterLoginService, PortalMasterLoginService>();
builder.Services.AddScoped<IPortalMasterLookupAccess, PortalMasterLookupAccess>();
builder.Services.AddScoped<SaaSApp.Users.Application.Contracts.IUserTenantRoleSync, UserTenantRoleSync>();

// JWT Bearer: Microsoft Entra ID (Azure AD), Auth0, and Ezofis
var azureAdClientId = builder.Configuration["AzureAd:ClientId"];
var auth0Domain = builder.Configuration["Auth0:Domain"];
var ezofisKey = EzofisAuthConfiguration.ResolveSigningKey(builder.Configuration);
var hasAzureAd = !string.IsNullOrWhiteSpace(azureAdClientId);
var hasAuth0 = !string.IsNullOrEmpty(auth0Domain);
var hasEzofis = !string.IsNullOrEmpty(ezofisKey);

if (string.IsNullOrEmpty(ezofisKey))
{
    Log.Warning(
        "EzofisAuth:SigningKey is not configured. Email/password login will fail when issuing JWT (pilot user, Ezofis login).");
}
else if (Encoding.UTF8.GetBytes(ezofisKey).Length < 32)
{
    Log.Warning("EzofisAuth:SigningKey is shorter than 32 bytes. Email/password login will fail when issuing JWT.");
}

var authenticationSchemes = new List<string>();
string? defaultScheme = null;

if (hasAzureAd)
{
    authenticationSchemes.Add(JwtBearerDefaults.AuthenticationScheme);
    defaultScheme = JwtBearerDefaults.AuthenticationScheme;
}

if (hasAuth0)
{
    authenticationSchemes.Add("Auth0");
    defaultScheme ??= "Auth0";
}

string? ezofisScheme = null;
if (hasEzofis)
{
    // Swagger and policies use "Bearer"; register Ezofis as Bearer when it is the only JWT handler.
    ezofisScheme = authenticationSchemes.Contains(JwtBearerDefaults.AuthenticationScheme)
        ? "Ezofis"
        : JwtBearerDefaults.AuthenticationScheme;
    authenticationSchemes.Add(ezofisScheme);
    defaultScheme ??= ezofisScheme;
}

var authBuilder = builder.Services.AddAuthentication(options =>
{
    if (!string.IsNullOrEmpty(defaultScheme))
    {
        options.DefaultAuthenticateScheme = defaultScheme;
        options.DefaultChallengeScheme = defaultScheme;
    }
});

if (hasAzureAd)
{
    authBuilder.AddMicrosoftIdentityWebApi(builder.Configuration.GetSection("AzureAd"));
}

if (hasAuth0)
{
    authBuilder.AddJwtBearer("Auth0", options =>
    {
        options.Authority = $"https://{auth0Domain}/";
        options.Audience = builder.Configuration["Auth0:Audience"];
    });
}

if (hasEzofis)
{
    authBuilder.AddJwtBearer(ezofisScheme!, options =>
    {
        options.TokenValidationParameters = new Microsoft.IdentityModel.Tokens.TokenValidationParameters
        {
            ValidateIssuer = true,
            ValidIssuer = EzofisAuthConfiguration.ResolveIssuer(builder.Configuration),
            ValidateAudience = true,
            ValidAudience = EzofisAuthConfiguration.ResolveAudience(builder.Configuration),
            ValidateLifetime = true,
            IssuerSigningKey = new Microsoft.IdentityModel.Tokens.SymmetricSecurityKey(System.Text.Encoding.UTF8.GetBytes(ezofisKey!)),
            ValidateIssuerSigningKey = true,
            RoleClaimType = "role"
        };
        options.MapInboundClaims = false;
    });
}

builder.Services.AddAuthorization();
builder.Services.AddSaaSAppAuthorizationPolicies(authenticationSchemes.Count > 0 ? authenticationSchemes.ToArray() : null);

// Modules
builder.Services.AddUsersApplication();
builder.Services.AddUsersInfrastructure(builder.Configuration);
builder.Services.AddBillingApplication();
builder.Services.AddBillingInfrastructure(builder.Configuration);
builder.Services.AddReportingApplication();
builder.Services.AddReportingInfrastructure(builder.Configuration);
builder.Services.AddWorkflowApplication();
builder.Services.AddWorkflowInfrastructure(builder.Configuration);
// Register AFTER AddWorkflowInfrastructure: that module registers a do-nothing IApAgentPilotAuthProvider,
// and the last registration wins. Registered earlier, this provider was silently replaced.
builder.Services.AddScoped<TenantPilotTokenService>();
builder.Services.AddScoped<SaaSApp.Workflow.Application.Contracts.IApAgentPilotAuthProvider>(
    sp => sp.GetRequiredService<TenantPilotTokenService>());
builder.Services.AddScoped<IServiceAuthTokenProvider>(sp => sp.GetRequiredService<TenantPilotTokenService>());
builder.Services.AddDmsInfrastructure();
builder.Services.AddEzofisBlobStorage(builder.Configuration);
// Agent Builder (Phase 2): the single registration call site. Each package fills its own Add<Name>() in Api/AgentBuilder/Registration.
builder.Services.AddAgentBuilder(builder.Configuration);
builder.Services.AddRepositoryApplication();
builder.Services.AddRepositoryInfrastructure(builder.Configuration);
builder.Services.AddActivityLogApplication();
builder.Services.AddActivityLogInfrastructure(builder.Configuration);

// Hangfire (background jobs)
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection");
var hangfireEnabled = !string.IsNullOrWhiteSpace(connectionString);
if (hangfireEnabled)
{
    // Hangfire must not inherit Command Timeout=0 / unbounded pool from DefaultConnection —
    // that lets workers hold catalog connections forever and makes BackgroundJob.Enqueue hang.
    // Keep Hangfire's own pool small — it shares Azure Postgres with catalog EF + tenant pools.
    var hangfireCsBuilder = new Npgsql.NpgsqlConnectionStringBuilder(
        SaaSApp.Catalog.CatalogConnectionPool.Apply(connectionString!))
    {
        MaxPoolSize = Math.Clamp(builder.Configuration.GetValue("Hangfire:MaxPoolSize", 5), 2, 15),
        Timeout = Math.Clamp(builder.Configuration.GetValue("Hangfire:ConnectionTimeoutSeconds", 10), 5, 60),
        CommandTimeout = Math.Clamp(builder.Configuration.GetValue("Hangfire:CommandTimeoutSeconds", 30), 5, 120),
        ApplicationName = "V6Api-Hangfire",
        // Detect a dropped connection to the remote catalog server in ~30 s instead of the OS TCP timeout (~15 min).
        // On dev the single worker once processed nothing for 16 minutes right after a restart.
        KeepAlive = Math.Clamp(builder.Configuration.GetValue("Hangfire:KeepAliveSeconds", 30), 0, 300),
        TcpKeepAlive = true
    };
    var hangfireConnectionString = hangfireCsBuilder.ConnectionString;

    // Development defaults to its own schema so a laptop never queues jobs into production's.
    var hangfireSchema = HangfireStorageSchema.Resolve(
        builder.Configuration["Hangfire:SchemaName"], builder.Environment.IsDevelopment());
    if (builder.Environment.IsDevelopment() && hangfireSchema == HangfireStorageSchema.Production)
        Log.Warning("Hangfire:SchemaName is the production schema: jobs queued here can run on the production server.");
    Log.Information("Hangfire storage schema: {HangfireSchema}", hangfireSchema);

    var hangfireStorageOptions = new PostgreSqlStorageOptions
    {
        SchemaName = hangfireSchema,
        // Catalog hangfire.lock already has updatecount; auto-migrate loops on
        // "column already exists" and hangs /hangfire (504). Production schema is present — skip install.
        // Any other schema (hangfire_local) is created on first start.
        PrepareSchemaIfNecessary = HangfireStorageSchema.PrepareSchemaIfNecessary(hangfireSchema),
        // Reduce catalog DB polling so HTTP requests are not competing with Hangfire every few seconds.
        QueuePollInterval = TimeSpan.FromSeconds(15),
        JobExpirationCheckInterval = TimeSpan.FromHours(1),
    };

    builder.Services.AddHangfire(config => config
        .SetDataCompatibilityLevel(Hangfire.CompatibilityLevel.Version_180)
        .UseSimpleAssemblyNameTypeSerializer()
        .UseRecommendedSerializerSettings()
        .UsePostgreSqlStorage(hangfireConnectionString, hangfireStorageOptions));

    // Missing key: Development stays off so a laptop does not become a server.
    // Production appsettings turns the one deployed server on.
    var runServerInApi = builder.Configuration.GetValue<bool?>("Hangfire:RunServerInApi")
        ?? !builder.Environment.IsDevelopment();
    if (runServerInApi)
    {
        // API host: keep workers low — each job holds SQL + HTTP to Python (minutes). High WorkerCount
        // starves IIS/Kestrel threads and makes every API call feel slow.
        var apiWorkers = builder.Configuration.GetValue<int?>("Hangfire:ApiWorkerCount")
            ?? builder.Configuration.GetValue<int?>("Hangfire:WorkerCount")
            ?? 1;
        apiWorkers = Math.Clamp(apiWorkers, 1, 3);
        var serverName = builder.Configuration.GetValue<string>("Hangfire:ServerName");
        if (string.IsNullOrWhiteSpace(serverName))
            serverName = "v6-api";

        builder.Services.AddHangfireServer(options =>
        {
            options.WorkerCount = apiWorkers;
            // Fixed name. MachineName made every PC and every new container a different server,
            // so each API publish left the previous one Aborted.
            options.ServerName = serverName;
            // tenant-ops first: Move to App / push jobs must not wait behind long AP agent jobs.
            options.Queues = ["tenant-ops", "default"];
            options.SchedulePollingInterval = TimeSpan.FromSeconds(15);
            // Docker stop_grace_period is 30s. Unregister before the process is killed.
            options.StopTimeout = TimeSpan.FromSeconds(10);
            options.ShutdownTimeout = TimeSpan.FromSeconds(25);
            // Drop a killed process before the dashboard's 5-minute "Aborted" banner.
            options.ServerTimeout = TimeSpan.FromMinutes(2);
            options.ServerCheckInterval = TimeSpan.FromMinutes(1);
        });
        builder.Services.AddHostedService<SingleHangfireServerCleanupService>();

        Log.Information(
            "Hangfire server in API process: {ServerName}, {WorkerCount} worker(s), MaxPoolSize={MaxPoolSize}, ConnTimeout={ConnTimeout}s, CmdTimeout={CmdTimeout}s",
            serverName,
            apiWorkers,
            hangfireCsBuilder.MaxPoolSize,
            hangfireCsBuilder.Timeout,
            hangfireCsBuilder.CommandTimeout);
    }
    else
    {
        Log.Information("Hangfire server is off in this process (enqueue only).");
    }
}
else
{
    Log.Warning("Hangfire is disabled because ConnectionStrings:DefaultConnection is missing.");
}

// API controllers — keep default numeric enum serialization (workflow status = 1, not "active").
// String enums (e.g. AP dashboard period) use [JsonConverter] on those types only.
builder.Services.AddControllers(options =>
{
    options.Filters.Add<SaaSApp.Api.Filters.ServiceTokenScopeFilter>();
    options.Filters.Add<SaaSApp.Api.Filters.TenantArgumentFilter>();
    options.Filters.Add<SaaSApp.Api.Filters.CreditGateFilter>();
});
builder.Services.AddMediatR(cfg => cfg.RegisterServicesFromAssembly(Assembly.GetExecutingAssembly()));

// Swagger / OpenAPI
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen(options =>
{
    options.AddSaaSAppSwaggerDoc();
});

// Health checks
builder.Services.AddHealthChecks()
    .AddCheck<SaaSApp.Api.Services.AuditLog.LogShippingHealthCheck>("audit-log-shipping", tags: ["audit"]);

// CORS (configure for Azure API Management / SPA as needed)
builder.Services.AddCors(options =>
{
    options.AddDefaultPolicy(policy =>
    {
        policy.AllowAnyOrigin()
            .AllowAnyMethod()
            .AllowAnyHeader()
            // The viewer skips its own masking when the file was redacted on the server.
            // Accept-Ranges / Content-Range let pdf.js load large PDFs page by page (HTTP Range)
            // when the app and API are on different origins.
            .WithExposedHeaders("X-Pii-Redacted", "Accept-Ranges", "Content-Range", "Content-Length", "ETag", "X-Request-Kept")
            // Let browsers reuse the preflight: the PDF viewer and chunked uploads make many
            // cross-origin requests, and each uncached preflight costs a full round trip.
            .SetPreflightMaxAge(TimeSpan.FromMinutes(10));
    });
});

var app = builder.Build();

if (app.Environment.IsProduction()
    && SaaSApp.SharedKernel.Security.PilotUserBypass.IsEnabled(
        app.Configuration[SaaSApp.SharedKernel.Security.PilotUserBypass.ConfigKey]))
    Log.Warning("ServiceAuth:AllowPilotEmailBypass is on: a user with the pilot email is treated as unrestricted. " +
                "Set it to false once every agent uses service tokens (see AZURE_AGENTS_APP_SETTINGS.md).");

// Fail at start-up, not on the first service-token call, if the route contract is missing or malformed.
Log.Information("Service route contract: {Count} routes", SaaSApp.Api.Services.ServiceRouteGuard.Validate());

var platformStaffSettings = app.Services.GetRequiredService<Microsoft.Extensions.Options.IOptions<SaaSApp.Security.PlatformStaffOptions>>().Value;
if (!platformStaffSettings.TenantIds.Any(x => !string.IsNullOrWhiteSpace(x)) && !platformStaffSettings.Emails.Any(x => !string.IsNullOrWhiteSpace(x)))
    Log.Warning("Neither PlatformStaff:Emails nor PlatformStaff:TenantIds is set: nobody is platform staff, so /api/admin/* is unavailable to everyone. " +
                "Set PlatformStaff__Emails__0 (a named EZOFIS person) or PlatformStaff__TenantIds__0 (the EZOFIS staff tenant id); see docs/operations/PLATFORM_STAFF.md.");

using (var authScope = app.Services.CreateScope())
{
    var apAuth = authScope.ServiceProvider.GetRequiredService<SaaSApp.Workflow.Application.Contracts.IApAgentPilotAuthProvider>();
    Log.Information("AP agent auth provider: {Provider}", apAuth.GetType().Name);
}

var showDetailedErrors = app.Configuration.GetValue<bool>("Diagnostics:ShowDetailedErrors")
    || app.Environment.IsDevelopment();
if (showDetailedErrors)
{
    app.UseDeveloperExceptionPage();
}

app.UseSerilogRequestLogging();

// IIS virtual directory support (example: /V6API). Also reads ASPNETCORE_PATHBASE env var.
var pathBase = builder.Configuration["PathBase"]
    ?? Environment.GetEnvironmentVariable("ASPNETCORE_PATHBASE");
if (!string.IsNullOrWhiteSpace(pathBase))
{
    app.UsePathBase(pathBase);
}

// HTTPS redirection (off by default: Azure/nginx terminate TLS and proxy HTTP :5000.
// Enabling this without forwarded headers 307-loops /swagger and /hangfire.)
var httpsRedirectionEnabled = builder.Configuration.GetValue<bool?>("HttpsRedirection:Enabled") ?? false;
if (httpsRedirectionEnabled)
{
    app.UseHttpsRedirection();
}

// Secure headers
app.UseSecureHeaders();

// Correlation ID (must run early)
app.UseCorrelationId();
// Unhandled errors: report to PostHog (no message text) and answer with a generic body. Needs the correlation id above.
app.UseMiddleware<ExceptionCaptureMiddleware>();
app.UseMiddleware<RequestPerformanceLoggingMiddleware>();

app.UseCors();

var swaggerEnabled = app.Environment.IsDevelopment() || (builder.Configuration.GetValue<bool?>("Swagger:Enabled") ?? true);
if (swaggerEnabled)
{
    app.UseSwagger(options =>
    {
        options.RouteTemplate = "swagger/{documentName}/swagger.json";
    });
    app.UseSwaggerUI(options =>
    {
        options.RoutePrefix = "swagger";
        // Relative endpoint works correctly under IIS virtual directories/path base.
        options.SwaggerEndpoint("v1/swagger.json", "SaaSApp API v1");
    });
}

// X-API-Key (API Playground key) -> checked, rate-limited, swapped for the owner's token. Must run before sign-in.
app.UseMiddleware<PlaygroundApiKeyMiddleware>();
app.UseAuthentication();
app.UseAuthorization();

// X-Tenant-Id may be an email: resolve to Guid via catalog.UserTenants before tenant DB connection
app.UseMiddleware<EmailTenantResolutionMiddleware>();
// Resolve tenant DB connection from catalog (must run after auth so JWT/tid is available)
app.UseMiddleware<TenantConnectionMiddleware>();
app.UseMiddleware<SandboxLockMiddleware>();
app.UseMiddleware<RepositoryShareMiddleware>();
app.UseMiddleware<UsersPermissionSchemaEnsuringMiddleware>();
// Ensure workflow schema exists in tenant DB before workflow operations
app.UseMiddleware<WorkflowSchemaEnsuringMiddleware>();
// Master-form access lists (wForm."viewUser") before /api/form calls
app.UseMiddleware<FormSchemaEnsuringMiddleware>();
app.UseMiddleware<DmsSchemaEnsuringMiddleware>();
app.UseMiddleware<RepositorySchemaEnsuringMiddleware>();

var activityLogEnabled = builder.Configuration.GetValue("ActivityLog:Enabled", false);
var eventLogEnabled = builder.Configuration.GetValue("EventLog:Enabled", false);
if (activityLogEnabled || eventLogEnabled)
    app.UseMiddleware<ActivityLogSchemaEnsuringMiddleware>();
if (activityLogEnabled)
    app.UseMiddleware<ApiActivityLoggingMiddleware>();
if (eventLogEnabled)
    app.UseMiddleware<ApiEventLoggingMiddleware>();

// N-04: writes with an Idempotency-Key on routes the MCP manifest marks `idempotency: required` run once; a retry gets
// the first answer. Innermost, so the activity and event logs still see every call (also a replayed one).
app.UseMiddleware<IdempotencyMiddleware>();
app.MapControllers();
app.MapHealthChecks("/health");

// Hangfire dashboard: password-protected (HTTP Basic). Without both settings it is not mapped at all.
if (hangfireEnabled)
{
    var dashboardAuth = HangfireDashboardBasicAuthFilter.TryCreate(
        app.Configuration["Hangfire:DashboardUser"],
        app.Configuration["Hangfire:DashboardPassword"]);
    if (dashboardAuth is not null)
    {
        app.MapHangfireDashboard("/hangfire", new DashboardOptions
        {
            Authorization = new IDashboardAuthorizationFilter[] { dashboardAuth },
            IgnoreAntiforgeryToken = true
        });
    }
    else
    {
        Log.Warning(
            "Hangfire dashboard is off: set Hangfire:DashboardUser and Hangfire:DashboardPassword (at least {MinLength} characters) to enable /hangfire.",
            HangfireDashboardBasicAuthFilter.MinimumPasswordLength);
    }

    try
    {
        // Daily: trials past TrialEndsAtUtc -> expired (+ Brevo TRIAL_STATUS=expired).
        RecurringJob.AddOrUpdate<SaaSApp.Api.Services.Brevo.TenantSubscriptionService>(
            "tenant-trial-expiry", s => s.ExpireTrialsAsync(CancellationToken.None), "15 0 * * *");
        // Daily: sandbox trial reminder mails (2 days and 1 day left by default; catch-up safe).
        RecurringJob.AddOrUpdate<SaaSApp.Api.Services.Sandbox.SandboxService>(
            "sandbox-trial-reminders", s => s.SendTrialRemindersAsync(CancellationToken.None), "0 4 * * *");
        // Hourly: remove the bytes of ended upload sessions (MCP file tools).
        RecurringJob.AddOrUpdate<SaaSApp.Api.Services.Files.UploadSessionCleanupJob>(
            SaaSApp.Api.Services.Files.UploadSessionCleanupJob.JobId, j => j.Execute(), "17 * * * *");
        // Nightly: Audit & Logs partitions, archive and clean-up (does nothing while AuditLogDatabase:Enabled is off).
        RecurringJob.AddOrUpdate<SaaSApp.Api.Services.AuditLog.AuditLogNightlyJob>(
            SaaSApp.Api.Services.AuditLog.AuditLogNightlyJob.JobId, j => j.RunAsync(CancellationToken.None),
            app.Configuration[SaaSApp.Api.Services.AuditLog.AuditLogArchiveOptions.SectionName + ":NightlyCron"] is { Length: > 0 } auditCron ? auditCron : "0 2 * * *");
        // Every 5 minutes: Monitoring alert rules (does nothing while AuditLogDatabase:Enabled is off).
        RecurringJob.AddOrUpdate<SaaSApp.Api.Services.AuditLog.AlertCheckJob>(
            SaaSApp.Api.Services.AuditLog.AlertCheckJob.JobId, j => j.RunAsync(CancellationToken.None), "*/5 * * * *");
    }
    catch (Exception ex)
    {
        Log.Warning(ex, "Hangfire storage could not be reached. API will start without the tenant-trial-expiry job.");
    }

    var emailIngestHangfire = app.Configuration.GetValue("EmailIngest:HangfireEnabled", false);
    try
    {
        if (emailIngestHangfire)
        {
            var cron = app.Configuration.GetValue("EmailIngest:HangfireCron", "*/30 * * * * *")
                       ?? "*/30 * * * * *";
            RecurringJob.AddOrUpdate<RunEmailIngestPollJob>(
                "email-ingest-poll",
                job => job.Execute(null),
                cron);
            Log.Information(
                "Registered Hangfire email-ingest-poll cron={Cron} (only tenants with enabled mailboxes)",
                cron);
        }
        else
        {
            RecurringJob.RemoveIfExists("email-ingest-poll");
            Log.Information("Email ingest Hangfire job disabled (EmailIngest:HangfireEnabled=false)");
        }
    }
    catch (Exception ex)
    {
        Log.Warning(ex, "Hangfire storage could not be reached. API will start without the email-ingest recurring job.");
    }

    try
    {
        if (app.Configuration.GetValue("MobilePush:Enabled", false))
        {
            var cron = app.Configuration.GetValue("MobilePush:Cron", "* * * * *") ?? "* * * * *";
            RecurringJob.AddOrUpdate<RunMobilePushPollJob>("mobile-push-poll", job => job.Execute(), cron);
            Log.Information("Registered Hangfire mobile-push-poll cron={Cron}", cron);
        }
        else
        {
            RecurringJob.RemoveIfExists("mobile-push-poll");
            Log.Information("Mobile push disabled (MobilePush:Enabled=false)");
        }
    }
    catch (Exception ex)
    {
        Log.Warning(ex, "Hangfire storage could not be reached. API will start without the mobile-push recurring job.");
    }
}

try
{
    Log.Information("Starting SaaSApp API");
    app.Run();
}
catch (Exception ex)
{
    Log.Fatal(ex, "Application terminated unexpectedly");
}
finally
{
    await Log.CloseAndFlushAsync();
}
