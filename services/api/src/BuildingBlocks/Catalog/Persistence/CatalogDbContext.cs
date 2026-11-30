using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog.Entities;

namespace SaaSApp.Catalog.Persistence;

public sealed class CatalogDbContext : DbContext
{
    public const string SchemaName = "catalog";

    public CatalogDbContext(DbContextOptions<CatalogDbContext> options)
        : base(options)
    {
    }

    public DbSet<Tenant> Tenants => Set<Tenant>();
    public DbSet<UserTenant> UserTenants => Set<UserTenant>();
    public DbSet<TenantJob> TenantJobs => Set<TenantJob>();
    public DbSet<PendingSignup> PendingSignups => Set<PendingSignup>();
    public DbSet<MailSetting> MailSettings => Set<MailSetting>();
    public DbSet<OtpVerification> OtpVerifications => Set<OtpVerification>();
    public DbSet<RepositoryItemShare> RepositoryItemShares => Set<RepositoryItemShare>();
    public DbSet<CreditMaster> CreditMasters => Set<CreditMaster>();
    public DbSet<LaCustomer> LaCustomers => Set<LaCustomer>();
    public DbSet<LaEntity> LaEntities => Set<LaEntity>();
    public DbSet<LaDeployment> LaDeployments => Set<LaDeployment>();
    public DbSet<LaPlan> LaPlans => Set<LaPlan>();
    public DbSet<LaFeature> LaFeatures => Set<LaFeature>();
    public DbSet<LaLicenseKey> LaLicenseKeys => Set<LaLicenseKey>();
    public DbSet<LaApproval> LaApprovals => Set<LaApproval>();
    public DbSet<LaAuditEntry> LaAuditLog => Set<LaAuditEntry>();
    public DbSet<LaBillingSubscription> LaBillingSubscriptions => Set<LaBillingSubscription>();
    public DbSet<LaStripeEvent> LaStripeEvents => Set<LaStripeEvent>();
    public DbSet<LicSubscription> LicSubscriptions => Set<LicSubscription>();
    public DbSet<LicAppliedKey> LicAppliedKeys => Set<LicAppliedKey>();
    public DbSet<LicAuditEntry> LicAuditLog => Set<LicAuditEntry>();
    public DbSet<ConnectorProvider> ConnectorProviders => Set<ConnectorProvider>();
    public DbSet<Branding> Brandings => Set<Branding>();
    public DbSet<PortalJsonSnapshot> PortalJsonSnapshots => Set<PortalJsonSnapshot>();
    public DbSet<FolderCreationDraft> FolderCreationDrafts => Set<FolderCreationDraft>();
    public DbSet<UserCreationDraft> UserCreationDrafts => Set<UserCreationDraft>();
    public DbSet<ReportBuilderDraft> ReportBuilderDrafts => Set<ReportBuilderDraft>();
    public DbSet<DashboardSchemaSnapshot> DashboardSchemaSnapshots => Set<DashboardSchemaSnapshot>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.HasDefaultSchema(SchemaName);

        modelBuilder.Entity<Tenant>(entity =>
        {
            entity.ToTable("Tenants");
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Name).HasMaxLength(256).IsRequired();
            entity.Property(e => e.ConnectionString).IsRequired();
            entity.Property(e => e.IsActive);
            entity.Property(e => e.CreatedAtUtc);
            entity.Property(e => e.ModifiedAtUtc);
            entity.Property(e => e.Email).HasMaxLength(256);
            entity.Property(e => e.SignupSource).HasMaxLength(128);
            entity.Property(e => e.Platform).HasMaxLength(64);
            entity.Property(e => e.AppVersion).HasMaxLength(64);
            entity.Property(e => e.LoginType).HasMaxLength(64);
            entity.Property(e => e.OwnerFirstName).HasMaxLength(128);
            entity.Property(e => e.OwnerLastName).HasMaxLength(128);
            entity.Property(e => e.SubscriptionStatus).HasMaxLength(16).IsRequired().HasDefaultValue(TenantSubscriptionStatus.Trial);
            entity.Property(e => e.TrialEndsAtUtc);
            entity.Property(e => e.UpgradedAtUtc);
            entity.HasIndex(e => new { e.SubscriptionStatus, e.TrialEndsAtUtc });
            entity.Property(e => e.Environment).HasMaxLength(16).IsRequired().HasDefaultValue(TenantEnvironment.Live);
            entity.Property(e => e.GoLiveRequestJson).HasColumnType("jsonb");
            entity.Property(e => e.SchemaVersion).HasMaxLength(64);
            entity.HasIndex(e => e.PairedTenantId);
        });

        modelBuilder.Entity<PendingSignup>(entity =>
        {
            entity.ToTable("PendingSignups", t => t.ExcludeFromMigrations());
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Email).HasMaxLength(256).IsRequired();
            entity.Property(e => e.FirstName).HasMaxLength(128);
            entity.Property(e => e.LastName).HasMaxLength(128);
            entity.Property(e => e.Organisation).HasMaxLength(256);
            entity.Property(e => e.LoginType).HasMaxLength(32).IsRequired();
            entity.Property(e => e.ProgressJson).HasColumnType("jsonb");
            entity.HasIndex(e => e.Email).IsUnique();
        });

        modelBuilder.Entity<TenantJob>(entity =>
        {
            entity.ToTable("TenantJobs");
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Kind).HasMaxLength(32).IsRequired();
            entity.Property(e => e.Status).HasMaxLength(16).IsRequired();
            entity.Property(e => e.Step).HasMaxLength(128);
            entity.Property(e => e.PayloadJson).HasColumnType("jsonb");
            entity.Property(e => e.RequestedBy).HasMaxLength(256);
            entity.HasIndex(e => new { e.TenantId, e.CreatedAtUtc });
        });

        modelBuilder.Entity<UserTenant>(entity =>
        {
            entity.ToTable("UserTenants");
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Email).HasMaxLength(256).IsRequired();
            entity.Property(e => e.Role).HasMaxLength(64).IsRequired();
            entity.Property(e => e.CreatedAtUtc);
            entity.Property(e => e.UserId);
            entity.Property(e => e.PreQuestionsJson);
            entity.HasIndex(e => new { e.Email, e.TenantId }).IsUnique();
            entity.HasIndex(e => new { e.UserId, e.TenantId });
        });

        modelBuilder.Entity<RepositoryItemShare>(entity =>
        {
            // Table is created by scripts/Create_RepositoryItemShares.sql (with defaults/PK
            // naming EF's Fluent API here doesn't replicate), never by an EF migration on
            // SQL Server either -- excluded from Migrations so EF only queries/writes it,
            // matching the existing architecture instead of introducing a second,
            // subtly-different definition of this table.
            entity.ToTable("RepositoryItemShares", t => t.ExcludeFromMigrations());
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ShareToken).HasMaxLength(128).IsRequired();
            entity.Property(e => e.RecipientEmail).HasMaxLength(256).IsRequired();
            entity.Property(e => e.Message).HasMaxLength(2000);
            entity.Property(e => e.Status).HasMaxLength(32).IsRequired();
            entity.HasIndex(e => e.ShareToken).IsUnique();
            entity.HasIndex(e => new { e.RecipientEmail, e.Status });
            entity.HasIndex(e => new { e.SourceTenantId, e.SourceRepositoryId, e.SourceItemId });
            entity.Property(e => e.AutoProvisionGuest);
            entity.Property(e => e.WorkflowInstanceId);
            entity.Property(e => e.Action);
            entity.Property(e => e.ShareKind).HasMaxLength(32);
            entity.Property(e => e.FiltersJson);
            entity.Property(e => e.SourceDashboardId);
        });

        modelBuilder.Entity<CreditMaster>(entity =>
        {
            // Table is created by scripts/AddCreditMaster.sql (legacy dbo schema, INT IDENTITY
            // PK), never by an EF migration on SQL Server either -- excluded from Migrations,
            // same reasoning as RepositoryItemShares above.
            entity.ToTable("creditMaster", "dbo", t => t.ExcludeFromMigrations());
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Id).HasColumnName("id");
            entity.Property(e => e.TenantId).HasColumnName("tenantId");
            entity.Property(e => e.AllocationMonth).HasColumnName("allocationMonth");
            entity.Property(e => e.AllocationYear).HasColumnName("allocationYear");
            entity.Property(e => e.CreditType).HasColumnName("creditType").HasMaxLength(100);
            entity.Property(e => e.InitialCredit).HasColumnName("initialCredit");
            entity.Property(e => e.BalanceCredit).HasColumnName("balanceCredit");
            entity.Property(e => e.Remarks).HasColumnName("remarks").HasMaxLength(500);
            entity.Property(e => e.CreatedAt).HasColumnName("createdAt");
            entity.Property(e => e.ModifiedAt).HasColumnName("modifiedAt");
            entity.Property(e => e.CreatedBy).HasColumnName("createdBy").HasMaxLength(50);
            entity.Property(e => e.ModifiedBy).HasColumnName("modifiedBy").HasMaxLength(50);
            entity.Property(e => e.IsDeleted).HasColumnName("isDeleted");
            entity.Property(e => e.ValidFrom).HasColumnName("ValidFrom");
            entity.Property(e => e.ValidTo).HasColumnName("ValidTo");
            entity.Property(e => e.ParentAllocationId).HasColumnName("parentAllocationId");
            entity.Property(e => e.SubscriptionType).HasColumnName("subscriptionType").HasMaxLength(100);
            entity.Property(e => e.ValidFromDate).HasColumnName("validFromDate");
            entity.Property(e => e.ValidToDate).HasColumnName("validToDate");
            entity.Property(e => e.IsCarryForward).HasColumnName("isCarryForward");
            entity.Property(e => e.Priority).HasColumnName("priority");
            entity.Property(e => e.Status).HasColumnName("status").HasMaxLength(50);
            entity.Property(e => e.CarryForwardCredit).HasColumnName("carryForwardCredit");
            entity.Property(e => e.ExtraConsumedCredit).HasColumnName("extraConsumedCredit");
            entity.Property(e => e.TopUpBalanceCredit).HasColumnName("topUpBalanceCredit");
            entity.Property(e => e.OverallConsumedCredit).HasColumnName("overallConsumedCredit");
            entity.HasIndex(e => new { e.TenantId, e.AllocationYear, e.AllocationMonth, e.CreditType });
        });

        modelBuilder.Entity<MailSetting>(entity =>
        {
            entity.ToTable("mailsettings", "dbo");
            entity.HasKey(e => e.SettingId);
            entity.Property(e => e.SettingId).HasColumnName("settingId");
            entity.Property(e => e.EmailId).HasColumnName("EmailId");
            entity.Property(e => e.Password).HasColumnName("Password");
            entity.Property(e => e.OutgoingServer).HasColumnName("OutgoingServer");
            entity.Property(e => e.OutgoingPort).HasColumnName("OutgoingPort");
            entity.Property(e => e.Isdeleted).HasColumnName("Isdeleted");
            entity.Property(e => e.Preference).HasColumnName("Preference");
        });

        modelBuilder.Entity<OtpVerification>(entity =>
        {
            entity.ToTable("OTPVerification", "dbo");
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Id).HasColumnName("id");
            entity.Property(e => e.Email).HasColumnName("email");
            entity.Property(e => e.OTP).HasColumnName("OTP");
            entity.Property(e => e.Status).HasColumnName("status");
            entity.Property(e => e.ValidateAt).HasColumnName("validateAt");
            entity.Property(e => e.CreatedAt).HasColumnName("createdAt");
            entity.Property(e => e.CreatedBy).HasColumnName("createdBy");
            entity.Property(e => e.ModifiedAt).HasColumnName("modifiedAt");
            entity.Property(e => e.IsDeleted).HasColumnName("isDeleted");
        });

        modelBuilder.Entity<ConnectorProvider>(entity =>
        {
            // Table is created AND seeded (7 OAuth providers via MERGE) by
            // scripts/01a_CreateCatalogDatabase.sql, never by an EF migration on SQL Server
            // either -- excluded from Migrations, same reasoning as RepositoryItemShares
            // above. Letting EF's migration create this table instead would produce it
            // without the script's DEFAULT '' / DEFAULT (1) / DEFAULT SYSUTCDATETIME()
            // column defaults and with no seed rows.
            entity.ToTable("ConnectorProviders", t => t.ExcludeFromMigrations());
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ProviderCode).HasMaxLength(64).IsRequired();
            entity.Property(e => e.DisplayName).HasMaxLength(128).IsRequired();
            entity.Property(e => e.ClientId).HasMaxLength(512).IsRequired();
            entity.Property(e => e.ClientSecret).HasMaxLength(1024).IsRequired();
            entity.Property(e => e.AuthUrl).HasMaxLength(1024).IsRequired();
            entity.Property(e => e.TokenUrl).HasMaxLength(1024).IsRequired();
            entity.Property(e => e.Scopes).HasMaxLength(2000).IsRequired();
            entity.Property(e => e.RedirectUri).HasMaxLength(1024).IsRequired();
            entity.Property(e => e.ExtraConfigJson);
            entity.Property(e => e.IsActive);
            entity.Property(e => e.CreatedAtUtc);
            entity.Property(e => e.ModifiedAtUtc);
            entity.HasIndex(e => e.ProviderCode).IsUnique();
        });

        modelBuilder.Entity<Branding>(entity =>
        {
            // Created at runtime by BrandingService.EnsureSchemaAsync (Postgres IF NOT EXISTS).
            entity.ToTable("Branding", t => t.ExcludeFromMigrations());
            entity.HasKey(e => e.Id);
            entity.Property(e => e.UserEmail).HasMaxLength(256).IsRequired();
            entity.Property(e => e.BrandingName).HasMaxLength(256).IsRequired();
            entity.Property(e => e.BrandingJson).IsRequired();
            entity.Property(e => e.CreatedAtUtc);
            entity.Property(e => e.ModifiedAtUtc);
            entity.Property(e => e.IsDeleted);
            entity.HasIndex(e => e.BrandingName);
            entity.HasIndex(e => new { e.TenantId, e.BrandingName });
        });

        modelBuilder.Entity<PortalJsonSnapshot>(entity =>
        {
            // Created at runtime by PortalJsonService.EnsureSchemaAsync (Postgres IF NOT EXISTS).
            entity.ToTable("PortalJsonSnapshots", t => t.ExcludeFromMigrations());
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Token).HasMaxLength(64).IsRequired();
            entity.Property(e => e.PortalJson).IsRequired();
            entity.Property(e => e.CreatedAtUtc);
            entity.Property(e => e.ModifiedAtUtc);
            entity.Property(e => e.IsDeleted);
            entity.HasIndex(e => e.Token).IsUnique();
            entity.HasIndex(e => new { e.TenantId, e.UserId, e.IsDeleted });
        });

        modelBuilder.Entity<FolderCreationDraft>(entity =>
        {
            entity.ToTable("FolderCreationDrafts", t => t.ExcludeFromMigrations());
            entity.HasKey(e => e.Id);
            entity.Property(e => e.CurrentStepKey).HasMaxLength(64).IsRequired();
            entity.Property(e => e.DraftJson).IsRequired();
            entity.Property(e => e.CreatedAtUtc);
            entity.Property(e => e.ModifiedAtUtc);
            entity.Property(e => e.IsCompleted);
            entity.Property(e => e.IsDeleted);
            entity.HasIndex(e => new { e.TenantId, e.UserId, e.IsDeleted, e.IsCompleted });
        });

        modelBuilder.Entity<UserCreationDraft>(entity =>
        {
            entity.ToTable("UserCreationDrafts", t => t.ExcludeFromMigrations());
            entity.HasKey(e => e.Id);
            entity.Property(e => e.CurrentStepKey).HasMaxLength(64).IsRequired();
            entity.Property(e => e.DraftJson).IsRequired();
            entity.Property(e => e.CreatedAtUtc);
            entity.Property(e => e.ModifiedAtUtc);
            entity.Property(e => e.IsCompleted);
            entity.Property(e => e.IsDeleted);
            entity.HasIndex(e => new { e.TenantId, e.UserId, e.IsDeleted, e.IsCompleted });
        });

        modelBuilder.Entity<ReportBuilderDraft>(entity =>
        {
            entity.ToTable("ReportBuilderDrafts", t => t.ExcludeFromMigrations());
            entity.HasKey(e => e.Id);
            entity.Property(e => e.CurrentStepKey).HasMaxLength(64).IsRequired();
            entity.Property(e => e.DraftJson).IsRequired();
            entity.Property(e => e.CreatedAtUtc);
            entity.Property(e => e.ModifiedAtUtc);
            entity.Property(e => e.IsCompleted);
            entity.Property(e => e.IsDeleted);
            entity.HasIndex(e => new { e.TenantId, e.UserId, e.IsDeleted, e.IsCompleted });
        });

        modelBuilder.Entity<DashboardSchemaSnapshot>(entity =>
        {
            // Created at runtime by DashboardSchemaService.EnsureSchemaAsync (Postgres IF NOT EXISTS).
            entity.ToTable("DashboardSchemaSnapshots", t => t.ExcludeFromMigrations());
            entity.HasKey(e => e.Id);
            entity.Property(e => e.SchemaJson).IsRequired();
            entity.Property(e => e.DashboardHtml);
            entity.Property(e => e.HtmlModifiedAtUtc);
            entity.Property(e => e.CreatedAtUtc);
            entity.Property(e => e.ModifiedAtUtc);
            entity.Property(e => e.IsDeleted);
            entity.HasIndex(e => new { e.TenantId, e.RepositoryId, e.IsDeleted });
            entity.HasIndex(e => new { e.TenantId, e.WorkflowId, e.IsDeleted });
        });
    
        ConfigureLicensing(modelBuilder);
    }

    // License Module tables: created by scripts/2026-11-23_license_module.sql, snake_case columns.
    private static void ConfigureLicensing(ModelBuilder modelBuilder)
    {
        const string La = "license_authority";
        const string Lic = "license";

        modelBuilder.Entity<LaCustomer>(e => { e.ToTable("la_customers", La, t => t.ExcludeFromMigrations()); e.HasKey(x => x.CustomerId); });
        modelBuilder.Entity<LaEntity>(e => { e.ToTable("la_entities", La, t => t.ExcludeFromMigrations()); e.HasKey(x => x.EntityId); });
        modelBuilder.Entity<LaDeployment>(e => { e.ToTable("la_deployments", La, t => t.ExcludeFromMigrations()); e.HasKey(x => x.DeploymentId); });
        modelBuilder.Entity<LaPlan>(e =>
        {
            e.ToTable("la_plan_catalogue", La, t => t.ExcludeFromMigrations());
            e.HasKey(x => x.PlanCode);
            e.Property(x => x.FeaturesJson).HasColumnName("features").HasColumnType("jsonb");
        });
        modelBuilder.Entity<LaFeature>(e => { e.ToTable("la_feature_catalogue", La, t => t.ExcludeFromMigrations()); e.HasKey(x => x.FeatureCode); });
        modelBuilder.Entity<LaLicenseKey>(e =>
        {
            e.ToTable("la_license_keys", La, t => t.ExcludeFromMigrations());
            e.HasKey(x => x.KeyId);
            e.Property(x => x.PayloadJson).HasColumnName("payload").HasColumnType("jsonb");
            e.Property(x => x.RequestContactJson).HasColumnName("request_contact").HasColumnType("jsonb");
        });
        modelBuilder.Entity<LaApproval>(e => { e.ToTable("la_approvals", La, t => t.ExcludeFromMigrations()); e.HasKey(x => x.ApprovalId); });
        modelBuilder.Entity<LaAuditEntry>(e =>
        {
            e.ToTable("la_audit_log", La, t => t.ExcludeFromMigrations());
            e.HasKey(x => x.Id);
            e.Property(x => x.DetailJson).HasColumnName("detail").HasColumnType("jsonb");
        });
        modelBuilder.Entity<LicSubscription>(e =>
        {
            e.ToTable("lic_subscription", Lic, t => t.ExcludeFromMigrations());
            e.HasKey(x => x.TenantId);
            e.Property(x => x.FeaturesJson).HasColumnName("features").HasColumnType("jsonb");
        });
        modelBuilder.Entity<LicAppliedKey>(e =>
        {
            e.ToTable("lic_applied_keys", Lic, t => t.ExcludeFromMigrations());
            e.HasKey(x => x.KeyId);
            e.Property(x => x.PayloadJson).HasColumnName("payload").HasColumnType("jsonb");
            e.Property(x => x.BeforeStateJson).HasColumnName("before_state").HasColumnType("jsonb");
            e.Property(x => x.AfterStateJson).HasColumnName("after_state").HasColumnType("jsonb");
        });
        modelBuilder.Entity<LicAuditEntry>(e =>
        {
            e.ToTable("lic_audit_log", Lic, t => t.ExcludeFromMigrations());
            e.HasKey(x => x.Id);
            e.Property(x => x.DetailJson).HasColumnName("detail").HasColumnType("jsonb");
        });

        // Stripe billing (self-serve Starter): scripts/2026-11-25_license_billing.sql.
        modelBuilder.Entity<LaBillingSubscription>(e => { e.ToTable("la_billing_subscriptions", La, t => t.ExcludeFromMigrations()); e.HasKey(x => x.TenantId); });
        modelBuilder.Entity<LaStripeEvent>(e => { e.ToTable("la_stripe_events", La, t => t.ExcludeFromMigrations()); e.HasKey(x => x.EventId); });

        // Foreign keys (as in the SQL script), so EF orders inserts parent-first in one SaveChanges.
        modelBuilder.Entity<LaEntity>().HasOne<LaCustomer>().WithMany().HasForeignKey(x => x.CustomerId);
        modelBuilder.Entity<LaDeployment>().HasOne<LaEntity>().WithMany().HasForeignKey(x => x.EntityId);
        modelBuilder.Entity<LaLicenseKey>().HasOne<LaDeployment>().WithMany().HasForeignKey(x => x.DeploymentId);
        modelBuilder.Entity<LaApproval>().HasOne<LaLicenseKey>().WithMany().HasForeignKey(x => x.KeyId);
        modelBuilder.Entity<LicAppliedKey>().HasOne<LicSubscription>().WithMany().HasForeignKey(x => x.TenantId);

        // Remaining columns: PascalCase property -> snake_case column (unless set above).
        foreach (var type in modelBuilder.Model.GetEntityTypes()
                     .Where(t => t.GetSchema() is La or Lic))
        {
            foreach (var prop in type.GetProperties())
            {
                if (prop.GetColumnName() == prop.Name)
                    prop.SetColumnName(ToSnakeCase(prop.Name));
            }
        }
    }

    public static string ToSnakeCase(string name)
    {
        var sb = new System.Text.StringBuilder(name.Length + 8);
        for (var i = 0; i < name.Length; i++)
        {
            var c = name[i];
            if (char.IsUpper(c))
            {
                if (i > 0) sb.Append('_');
                sb.Append(char.ToLowerInvariant(c));
            }
            else sb.Append(c);
        }
        return sb.ToString();
    }
}
