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

    // ---- Sandbox / Live pairing (see TenantEnvironment) ----
    /// <summary>live | sandbox. Signup creates the App (live, 7-day trial); "Create sandbox" adds the sandbox of a paid App.</summary>
    public string Environment { get; set; } = TenantEnvironment.Live;
    /// <summary>The other tenant of the App/Sandbox pair (null until a sandbox is created).</summary>
    public Guid? PairedTenantId { get; set; }
    /// <summary>Unused since the trial became the App (kept: catalog column).</summary>
    public DateTime? GoLiveRequestedAtUtc { get; set; }
    /// <summary>Sandbox: what Create sandbox copied, as JSON. Older rows: the Move to App request.</summary>
    public string? GoLiveRequestJson { get; set; }
    public DateTime? GoLiveAtUtc { get; set; }
    public DateTime? ReminderFirstSentAtUtc { get; set; }
    public DateTime? ReminderFinalSentAtUtc { get; set; }
    /// <summary>Set when the trial ended and the sandbox was paused.</summary>
    public DateTime? LockedAtUtc { get; set; }
    /// <summary>Set when the one-time trial extension was used.</summary>
    public DateTime? TrialExtendedAtUtc { get; set; }
    /// <summary>A paused, never-live sandbox is deleted after this date.</summary>
    public DateTime? DeleteAfterUtc { get; set; }
    public string? SchemaVersion { get; set; }
    /// <summary>
    /// App only: first time the App itself was opened (Switch to App, or a sign-up without a sandbox). While it is null
    /// and the App has a sandbox, sign-in opens the sandbox; from then on sign-in opens the App.
    /// </summary>
    public DateTime? AppOpenedAtUtc { get; set; }
}

/// <summary>
/// catalog.PendingSignups: the details typed on "Complete setup" (Create account). Only these are saved then; the App
/// (and Sandbox) databases are created at "Activate workspace". Signing in before that resumes at Personalize.
/// </summary>
public sealed class PendingSignup
{
    public Guid Id { get; set; }
    /// <summary>Lower-case email. One row per email.</summary>
    public string Email { get; set; } = null!;
    public string? FirstName { get; set; }
    public string? LastName { get; set; }
    public string? Organisation { get; set; }
    /// <summary>EZOFIS | GOOGLE | MICROSOFT</summary>
    public string LoginType { get; set; } = "EZOFIS";
    /// <summary>BCrypt hash (EZOFIS login only).</summary>
    public string? PasswordHash { get; set; }
    /// <summary>
    /// Onboarding progress as JSON: {"step": 6, "answers": {...}}. Saved when Personalize is done, so signing in again
    /// opens Activate with the answers kept. Null until then (sign-in opens Personalize).
    /// </summary>
    public string? ProgressJson { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public DateTime? ModifiedAtUtc { get; set; }
}

/// <summary>catalog.TenantJobs: long tenant operations (Move to App, later push) and their progress.</summary>
public sealed class TenantJob
{
    public Guid Id { get; set; }
    public Guid TenantId { get; set; }
    /// <summary>create-sandbox</summary>
    public string Kind { get; set; } = null!;
    /// <summary>queued | running | done | failed</summary>
    public string Status { get; set; } = "queued";
    public string? Step { get; set; }
    public int Progress { get; set; }
    public string? PayloadJson { get; set; }
    public string? Error { get; set; }
    public string? RequestedBy { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public DateTime? StartedAtUtc { get; set; }
    public DateTime? FinishedAtUtc { get; set; }
}

/// <summary>Allowed values for <see cref="Tenant.Environment"/>.</summary>
public static class TenantEnvironment
{
    public const string Sandbox = "sandbox";
    public const string Live = "live";

    /// <summary>Added to a sandbox's <see cref="Tenant.Name"/> so it can be told apart from its App ("ezofis" / "ezofis-SB").</summary>
    public const string SandboxNameSuffix = "-SB";

    /// <summary>The sandbox name for an organization name: "ezofis" → "ezofis-SB" (never "ezofis-SB-SB").</summary>
    public static string SandboxName(string name)
    {
        var app = AppName(name);
        return app + SandboxNameSuffix;
    }

    /// <summary>The App name for a sandbox name: "ezofis-SB" → "ezofis". Other names come back trimmed.</summary>
    public static string AppName(string name)
    {
        var n = (name ?? "").Trim();
        return n.EndsWith(SandboxNameSuffix, StringComparison.OrdinalIgnoreCase)
            ? n[..^SandboxNameSuffix.Length].TrimEnd()
            : n;
    }
}

/// <summary>Allowed values for <see cref="Tenant.SubscriptionStatus"/>.</summary>
public static class TenantSubscriptionStatus
{
    public const string Trial = "trial";
    public const string Paid = "paid";
    public const string Expired = "expired";
}
