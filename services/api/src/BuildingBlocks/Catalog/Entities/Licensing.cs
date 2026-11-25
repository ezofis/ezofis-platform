namespace SaaSApp.Catalog.Entities;

// EZOFIS V6 License Module. Tables are created by scripts/2026-11-23_license_module.sql
// (schemas license_authority and license, snake_case columns), never by an EF migration.
// JSON columns are kept as raw strings, like Tenant.GoLiveRequestJson.

/// <summary>Issuing side: customer that owns entities. license_authority.la_customers.</summary>
public sealed class LaCustomer
{
    public string CustomerId { get; set; } = null!;
    public string Name { get; set; } = null!;
    public string? Region { get; set; }
    public string? CrmRef { get; set; }
    public string? ContactEmail { get; set; }
    public DateTime CreatedAt { get; set; }
    public string? CreatedBy { get; set; }
}

/// <summary>Subsidiary / region / business unit of a customer. license_authority.la_entities.</summary>
public sealed class LaEntity
{
    public string EntityId { get; set; } = null!;
    public string CustomerId { get; set; } = null!;
    public string LegalName { get; set; } = null!;
    public string? Country { get; set; }
    public DateTime CreatedAt { get; set; }
}

/// <summary>A Cloud tenant or On-prem install a key is bound to. license_authority.la_deployments.</summary>
public sealed class LaDeployment
{
    public string DeploymentId { get; set; } = null!;
    public string EntityId { get; set; } = null!;
    public string Mode { get; set; } = LicenseDeploymentMode.Cloud;
    public Guid? TenantId { get; set; }
    public string? InstallationId { get; set; }
    public string? FingerprintHash { get; set; }
    public DateTime? LastCheckin { get; set; }
    public DateTime CreatedAt { get; set; }
}

/// <summary>Plan defaults, editable without a release. license_authority.la_plan_catalogue.</summary>
public sealed class LaPlan
{
    public string PlanCode { get; set; } = null!;
    public string Name { get; set; } = null!;
    public int Rank { get; set; }
    public int MinUsers { get; set; }
    public int? MaxUsers { get; set; }
    public int MinCredits { get; set; }
    public int? CreditsPerUser { get; set; }
    public string CreditCycle { get; set; } = null!;
    public int DefaultTermDays { get; set; }
    public int DefaultGraceDays { get; set; }
    public int MaxExtensions { get; set; }
    public int? BaselineActionsLow { get; set; }
    public int? BaselineActionsHigh { get; set; }
    public string FeaturesJson { get; set; } = "[]";
    public bool IsActive { get; set; }
}

/// <summary>Add-on / included feature definitions. license_authority.la_feature_catalogue.</summary>
public sealed class LaFeature
{
    public string FeatureCode { get; set; } = null!;
    public string Name { get; set; } = null!;
    public string QtyType { get; set; } = null!;
    public string[] AllowedPlans { get; set; } = [];
}

/// <summary>An issued (or pending) license key. license_authority.la_license_keys.</summary>
public sealed class LaLicenseKey
{
    public string KeyId { get; set; } = null!;
    public string DeploymentId { get; set; } = null!;
    public string Type { get; set; } = null!;
    public string? PlanCode { get; set; }
    public string PayloadJson { get; set; } = null!;
    public string? SignedToken { get; set; }
    public string? Kid { get; set; }
    public string? CodeHash { get; set; }
    public string Status { get; set; } = LicenseKeyStatus.PendingApproval;
    public string? OrderRef { get; set; }
    public string Source { get; set; } = LicenseKeySource.LicenseCenter;
    public DateOnly? ActivationWindowEnd { get; set; }
    public string CreatedBy { get; set; } = null!;
    public DateTime CreatedAt { get; set; }
    public DateTime? IssuedAt { get; set; }
    public DateTime? ActivatedAt { get; set; }
    public string? ActivatedBy { get; set; }
    public DateTime? RevokedAt { get; set; }
    public string? RevokedBy { get; set; }
    public string? RevokeReason { get; set; }

    /// <summary>
    /// Contact details a customer gave with an upgrade request (organisation name, phone, email; JSON). Kept out of the
    /// signed payload. Null for keys staff created. Column request_contact.
    /// </summary>
    public string? RequestContactJson { get; set; }
}

/// <summary>Approval request for a key above the set limits. license_authority.la_approvals.</summary>
public sealed class LaApproval
{
    public Guid ApprovalId { get; set; }
    public string KeyId { get; set; } = null!;
    public string[] Reasons { get; set; } = [];
    public string Status { get; set; } = LicenseApprovalStatus.Pending;
    public string RequestedBy { get; set; } = null!;
    public DateTime RequestedAt { get; set; }
    public string? DecidedBy { get; set; }
    public DateTime? DecidedAt { get; set; }
    public string? Comment { get; set; }
}

/// <summary>Append-only issuing audit. license_authority.la_audit_log.</summary>
public sealed class LaAuditEntry
{
    public long Id { get; set; }
    public DateTime At { get; set; }
    public string? Actor { get; set; }
    public string Action { get; set; } = null!;
    public string? KeyId { get; set; }
    public string? DeploymentId { get; set; }
    public string? DetailJson { get; set; }
}

/// <summary>Effective license of an App tenant. license.lic_subscription.</summary>
public sealed class LicSubscription
{
    public Guid TenantId { get; set; }
    public string Plan { get; set; } = LicensePlanCode.Trial;
    public string Status { get; set; } = LicenseSubscriptionStatus.Trial;
    public string CreditMode { get; set; } = LicenseCreditMode.Metered;
    public int MaxUsers { get; set; }
    public string FeaturesJson { get; set; } = "[]";
    public DateOnly? TermStart { get; set; }
    public DateOnly? TermEnd { get; set; }
    public DateOnly? GraceUntil { get; set; }
    public int GraceDays { get; set; } = 15;
    public int TrialExtensions { get; set; }
    public bool IsLegacy { get; set; }
    public DateTime UpdatedAt { get; set; }
}

/// <summary>A key applied to a tenant (once only). license.lic_applied_keys.</summary>
public sealed class LicAppliedKey
{
    public string KeyId { get; set; } = null!;
    public Guid TenantId { get; set; }
    public string Type { get; set; } = null!;
    public string SignedToken { get; set; } = null!;
    public string PayloadJson { get; set; } = null!;
    public string? BeforeStateJson { get; set; }
    public string? AfterStateJson { get; set; }
    public string AppliedBy { get; set; } = null!;
    public DateTime AppliedAt { get; set; }
    public DateTime? RevokedAt { get; set; }
}

/// <summary>Append-only deployment-side audit. license.lic_audit_log.</summary>
public sealed class LicAuditEntry
{
    public long Id { get; set; }
    public DateTime At { get; set; }
    public Guid? TenantId { get; set; }
    public string? Actor { get; set; }
    public string Action { get; set; } = null!;
    public string? KeyId { get; set; }
    public string? DetailJson { get; set; }
}

public static class LicenseDeploymentMode
{
    public const string Cloud = "CLOUD";
    public const string OnPrem = "ONPREM";
}

public static class LicensePlanCode
{
    public const string Trial = "TRIAL";
    public const string Starter = "STARTER";
    public const string Business = "BUSINESS";
    public const string Enterprise = "ENTERPRISE";
}

public static class LicenseKeyType
{
    public const string PlanActivation = "PLAN_ACTIVATION";
    public const string AddonUsers = "ADDON_USERS";
    public const string AddonCredits = "ADDON_CREDITS";
    public const string PlanUpgrade = "PLAN_UPGRADE";
    public const string Renewal = "RENEWAL";
    public const string Feature = "FEATURE";
    public const string TrialExtension = "TRIAL_EXTENSION";
    public const string Rehost = "REHOST";
}

public static class LicenseKeyStatus
{
    public const string PendingApproval = "PENDING_APPROVAL";
    public const string Rejected = "REJECTED";
    public const string Issued = "ISSUED";
    public const string Activated = "ACTIVATED";
    public const string Revoked = "REVOKED";
    public const string Superseded = "SUPERSEDED";
}

public static class LicenseKeySource
{
    public const string LicenseCenter = "LICENSE_CENTER";
    public const string MoveToApp = "MOVE_TO_APP";
    /// <summary>Customer requested an upgrade in the app; it waits in Approvals until EZOFIS staff sign it.</summary>
    public const string SelfUpgrade = "SELF_UPGRADE";
    /// <summary>Customer paid in Stripe Checkout (Starter); issued and applied automatically.</summary>
    public const string Stripe = "STRIPE";
}

/// <summary>
/// A workspace's Stripe subscription (self-serve Starter). license_authority.la_billing_subscriptions, one row per App
/// tenant. Created when Checkout starts; activation, renewals and cancellation update it from Stripe.
/// </summary>
public sealed class LaBillingSubscription
{
    public Guid TenantId { get; set; }
    public string StripeCustomerId { get; set; } = null!;
    public string? StripeSubscriptionId { get; set; }
    public string? LastCheckoutSessionId { get; set; }
    public string PlanCode { get; set; } = LicensePlanCode.Starter;
    /// <summary>checkout (not paid yet), then Stripe's subscription status: active, past_due, unpaid, canceled …</summary>
    public string Status { get; set; } = "checkout";
    public DateTime? CurrentPeriodEnd { get; set; }
    public bool CancelAtPeriodEnd { get; set; }
    /// <summary>The one-time setup fee is charged once per workspace.</summary>
    public bool SetupFeePaid { get; set; }
    /// <summary>The activation key issued for the subscription; "CLAIMED" while it is being issued.</summary>
    public string? KeyId { get; set; }
    public string? LastError { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
}

/// <summary>A Stripe webhook event already handled (idempotency). license_authority.la_stripe_events.</summary>
public sealed class LaStripeEvent
{
    public string EventId { get; set; } = null!;
    public string Type { get; set; } = null!;
    public DateTime ReceivedAt { get; set; }
    public DateTime? ProcessedAt { get; set; }
    public string? Error { get; set; }
}

public static class LicenseApprovalStatus
{
    public const string Pending = "PENDING";
    public const string Approved = "APPROVED";
    public const string Rejected = "REJECTED";
}

public static class LicenseSubscriptionStatus
{
    public const string Trial = "TRIAL";
    public const string Active = "ACTIVE";
    public const string Grace = "GRACE";
    public const string ReadOnly = "READ_ONLY";
    public const string Expired = "EXPIRED";
}

public static class LicenseCreditMode
{
    public const string Metered = "METERED";
    public const string FairUsage = "FAIR_USAGE";
}
