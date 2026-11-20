namespace SaaSApp.Catalog.Entities;

/// <summary>
/// Tenant registry: maps TenantId to its dedicated database connection string.
/// Stored in the catalog (main) database.
/// </summary>
public sealed class Tenant
{
    public Guid Id { get; set; }
    public string Name { get; set; } = null!;
    public string ConnectionString { get; set; } = null!;
    public bool IsActive { get; set; } = true;
    public DateTime CreatedAtUtc { get; set; }
    public DateTime? ModifiedAtUtc { get; set; }
    public string? Email { get; set; }
    public string? SignupSource { get; set; }
    public string? Platform { get; set; }
    public string? AppVersion { get; set; }
    public string? LoginType { get; set; }
    /// <summary>Sign-up owner first name (for Brevo greeting / signups report).</summary>
    public string? OwnerFirstName { get; set; }
    public string? OwnerLastName { get; set; }
    /// <summary>trial | paid | expired. See TenantSubscriptionStatus.</summary>
    public string SubscriptionStatus { get; set; } = TenantSubscriptionStatus.Trial;
    public DateTime? TrialEndsAtUtc { get; set; }
    public DateTime? UpgradedAtUtc { get; set; }
}

/// <summary>Allowed values for <see cref="Tenant.SubscriptionStatus"/>.</summary>
public static class TenantSubscriptionStatus
{
    public const string Trial = "trial";
    public const string Paid = "paid";
    public const string Expired = "expired";
}
