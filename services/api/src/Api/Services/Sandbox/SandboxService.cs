using System.Net;
using System.Net.Mail;
using System.Text.Json;
using Hangfire;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Services.Brevo;
using SaaSApp.Catalog;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.Sandbox;

/// <summary>Trial and sandbox settings. Config section "Sandbox". Trial length itself is Brevo:TrialDays (default 7).</summary>
public sealed class SandboxOptions
{
    public const string SectionName = "Sandbox";
    /// <summary>First reminder when this many days (or fewer) are left.</summary>
    public int FirstReminderDaysLeft { get; set; } = 2;
    /// <summary>Final reminder when this many days (or fewer) are left.</summary>
    public int FinalReminderDaysLeft { get; set; } = 1;
    /// <summary>One-time "Request 7 more days".</summary>
    public int ExtensionDays { get; set; } = 7;
    /// <summary>A trial App that ended without upgrading is kept this long (view only) before deletion.</summary>
    public int RetentionDays { get; set; } = 90;
    /// <summary>Off when Brevo automations already send the trial reminder mails.</summary>
    public bool SendReminderEmails { get; set; } = true;
    /// <summary>Told when a customer creates a sandbox (optional).</summary>
    public string? SalesEmail { get; set; }
    /// <summary>
    /// Trial rules (reminders, view-only lock, extension, delete date) apply only to unpaid App tenants created on or
    /// after this date. Older tenants were never on the 7-day trial and must not be locked.
    /// </summary>
    public DateTime TrialAppsCreatedFromUtc { get; set; } = new(2026, 11, 20, 0, 0, 0, DateTimeKind.Utc);
    /// <summary>
    /// Plan used when no license plan is known for a paid App (null = none, so Create sandbox stays off).
    /// Replaced by the license module's current plan.
    /// </summary>
    public string? DefaultPaidPlan { get; set; }
    /// <summary>Link in reminder mails.</summary>
    public string AppUrl { get; set; } = "https://app.ezofis.com";
}

public sealed record SandboxStatus(
    Guid TenantId,
    string TenantName,
    string Environment,
    string SubscriptionStatus,
    Guid? PairedTenantId,
    bool CanSwitch,
    DateTime? TrialEndsAtUtc,
    int TrialDays,
    int? TrialDaysLeft,
    bool Locked,
    DateTime? DeleteAfterUtc,
    bool ExtensionUsed,
    int ExtensionDays,
    // Unpaid App on the 7-day trial: show the days-left chip and Upgrade.
    bool IsTrial,
    // Current plan (Starter | Business | Enterprise), null when unknown.
    string? Plan,
    // Paid App on Business or Enterprise that has no sandbox yet.
    bool CanCreateSandbox);

/// <summary>Stored in TenantJobs.PayloadJson. SandboxTenantId is fixed up front so a rerun (or a retry) reuses it.</summary>
public sealed record CreateSandboxPayload(Guid SandboxTenantId);

/// <summary>
/// Trial App state (days left, view-only lock, one extension, reminders) and "Create sandbox" for paid Business and
/// Enterprise Apps (catalog.Tenants only).
/// </summary>
public sealed class SandboxService(
    IDbContextFactory<CatalogDbContext> catalogFactory,
    ITenantPlanProvider plans,
    IOptions<SandboxOptions> options,
    IOptions<BrevoOptions> brevoOptions,
    IMemoryCache cache,
    IBackgroundJobClient jobs,
    IServiceScopeFactory scopeFactory,
    ILogger<SandboxService> logger)
{
    private readonly SandboxOptions _opt = options.Value;
    private static readonly string[] SandboxPlans = ["Business", "Enterprise"];

    /// <summary>The trial IS the App: an unpaid App (live, not paired) created under the 7-day trial model.</summary>
    public bool IsTrialApp(Tenant t) =>
        t.Environment == TenantEnvironment.Live
        && t.SubscriptionStatus != TenantSubscriptionStatus.Paid
        && t.PairedTenantId == null
        && t.CreatedAtUtc >= _opt.TrialAppsCreatedFromUtc;

    /// <summary>True when a trial App's trial is over: the App is view only until Upgrade.</summary>
    public bool IsLocked(Tenant t, DateTime now) =>
        IsTrialApp(t) && (t.LockedAtUtc != null || (t.TrialEndsAtUtc != null && t.TrialEndsAtUtc < now));

    public static int? DaysLeft(Tenant t, DateTime now) =>
        t.TrialEndsAtUtc is { } end ? Math.Max(0, (int)Math.Ceiling((end - now).TotalDays)) : null;

    /// <summary>Cached lock check for the request middleware (60 s).</summary>
    public async Task<bool> IsLockedAsync(Guid tenantId, CancellationToken ct)
    {
        var key = "sandbox-lock:" + tenantId;
        if (cache.TryGetValue(key, out bool locked)) return locked;
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var t = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        locked = t != null && IsLocked(t, DateTime.UtcNow);
        cache.Set(key, locked, TimeSpan.FromSeconds(60));
        return locked;
    }

    internal void ForgetLock(Guid tenantId) => cache.Remove("sandbox-lock:" + tenantId);

    public async Task<SandboxStatus?> GetStatusAsync(Guid tenantId, string? email, CancellationToken ct)
    {
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var t = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        if (t is null) return null;
        var now = DateTime.UtcNow;
        var canSwitch = t.PairedTenantId is { } paired && !string.IsNullOrEmpty(email)
            && await db.UserTenants.AnyAsync(u => u.TenantId == paired && u.Email.ToLower() == email.ToLower(), ct);
        var plan = t.Environment == TenantEnvironment.Live ? await plans.GetPlanAsync(t, ct) : null;
        return new SandboxStatus(
            t.Id, t.Name, t.Environment, t.SubscriptionStatus, t.PairedTenantId, canSwitch,
            t.TrialEndsAtUtc, brevoOptions.Value.TrialDays, DaysLeft(t, now), IsLocked(t, now),
            t.DeleteAfterUtc, t.TrialExtendedAtUtc != null, _opt.ExtensionDays,
            IsTrialApp(t), plan, CanCreateSandbox(t, plan));
    }

    private static bool CanCreateSandbox(Tenant t, string? plan) =>
        t.Environment == TenantEnvironment.Live
        && t.SubscriptionStatus == TenantSubscriptionStatus.Paid
        && t.PairedTenantId == null
        && SandboxPlans.Contains(plan, StringComparer.OrdinalIgnoreCase);

    /// <summary>One-time trial extension. Returns an error text, or null when done.</summary>
    public async Task<string?> ExtendAsync(Guid tenantId, CancellationToken ct)
    {
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var t = await db.Tenants.FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        if (t is null || !IsTrialApp(t)) return "Only a trial can be extended.";
        if (t.TrialExtendedAtUtc != null) return "The extra days were already used.";
        var now = DateTime.UtcNow;
        var from = t.TrialEndsAtUtc is { } end && end > now ? end : now;
        t.TrialEndsAtUtc = from.AddDays(_opt.ExtensionDays);
        t.TrialExtendedAtUtc = now;
        t.LockedAtUtc = null;
        t.DeleteAfterUtc = null;
        t.ReminderFirstSentAtUtc = null;
        t.ReminderFinalSentAtUtc = null;
        if (t.SubscriptionStatus == TenantSubscriptionStatus.Expired) t.SubscriptionStatus = TenantSubscriptionStatus.Trial;
        t.ModifiedAtUtc = now;
        await db.SaveChangesAsync(ct);
        ForgetLock(tenantId);
        return null;
    }

    /// <summary>
    /// "Create sandbox": for a paid Business or Enterprise App without a sandbox. Queues a create-sandbox job and starts
    /// it at once. A retry after a failed run reuses the sandbox tenant id, so no half-made tenant is left behind.
    /// Returns (job, null) or (null, error).
    /// </summary>
    public async Task<(TenantJob? Job, string? Error)> StartCreateSandboxAsync(Guid tenantId, string requestedBy, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(requestedBy)) return (null, "Your email is missing from the sign-in.");
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var t = await db.Tenants.FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        if (t is null || t.Environment != TenantEnvironment.Live) return (null, "A sandbox can be created from the App only.");
        if (t.PairedTenantId != null) return (null, "This App already has a sandbox.");
        if (t.SubscriptionStatus != TenantSubscriptionStatus.Paid) return (null, "Upgrade first. A sandbox comes with the Business and Enterprise plans.");
        var plan = await plans.GetPlanAsync(t, ct);
        if (!SandboxPlans.Contains(plan, StringComparer.OrdinalIgnoreCase))
            return (null, "A sandbox comes with the Business and Enterprise plans.");

        // A run that has not finished within 15 minutes is treated as stopped (e.g. the app restarted mid-run).
        var stale = DateTime.UtcNow.AddMinutes(-15);
        var ofTenant = db.TenantJobs.Where(j => j.TenantId == tenantId && j.Kind == CreateSandboxJob.Kind);
        if (await ofTenant.AnyAsync(j => (j.Status == "queued" || j.Status == "running") && j.CreatedAtUtc > stale, ct))
            return (null, "Your sandbox is already being created.");
        var previous = await ofTenant.Where(j => j.Status != "done")
            .OrderByDescending(j => j.CreatedAtUtc).Select(j => j.PayloadJson).FirstOrDefaultAsync(ct);
        var sandboxId = Guid.NewGuid();
        try
        {
            if (previous is not null && JsonSerializer.Deserialize<CreateSandboxPayload>(previous) is { } p && p.SandboxTenantId != Guid.Empty)
                sandboxId = p.SandboxTenantId;
        }
        catch (JsonException) { /* keep the new id */ }

        var job = new TenantJob
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            Kind = CreateSandboxJob.Kind,
            Status = "queued",
            Step = "Queued",
            RequestedBy = requestedBy,
            CreatedAtUtc = DateTime.UtcNow,
            PayloadJson = JsonSerializer.Serialize(new CreateSandboxPayload(sandboxId))
        };
        db.TenantJobs.Add(job);
        await db.SaveChangesAsync(ct);
        StartNow(job.Id);
        return (job, null);
    }

    /// <summary>
    /// Runs the job in this process right away, so it never waits behind other background jobs (on dev the single
    /// Hangfire worker once sat idle for 16 minutes). A Hangfire run scheduled 2 minutes later is only a backup: it
    /// does nothing once the job has been claimed, so it only helps if this process stopped before starting it.
    /// </summary>
    private void StartNow(Guid jobId)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                await using var scope = scopeFactory.CreateAsyncScope();
                await scope.ServiceProvider.GetRequiredService<CreateSandboxJob>().RunAsync(jobId, CancellationToken.None);
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Create sandbox job {JobId} failed to run in-process; the Hangfire backup will retry it.", jobId);
            }
        });
        try
        {
            jobs.Schedule<CreateSandboxJob>(x => x.RunAsync(jobId, CancellationToken.None), TimeSpan.FromMinutes(2));
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Could not schedule the Hangfire backup for create sandbox job {JobId}.", jobId);
        }
    }

    public async Task<TenantJob?> GetLatestJobAsync(Guid tenantId, CancellationToken ct)
    {
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        return await db.TenantJobs.AsNoTracking().Where(j => j.TenantId == tenantId)
            .OrderByDescending(j => j.CreatedAtUtc).FirstOrDefaultAsync(ct);
    }

    /// <summary>Daily job: reminder mails at N and 1 days left. "Not sent yet" columns make reruns and catch-up safe.</summary>
    public async Task SendTrialRemindersAsync(CancellationToken ct)
    {
        if (!_opt.SendReminderEmails) return;
        var now = DateTime.UtcNow;
        var horizon = now.AddDays(_opt.FirstReminderDaysLeft);
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var due = await db.Tenants
            .Where(t => t.Environment == TenantEnvironment.Live && t.PairedTenantId == null
                && t.CreatedAtUtc >= _opt.TrialAppsCreatedFromUtc
                && t.SubscriptionStatus == TenantSubscriptionStatus.Trial && t.TrialEndsAtUtc != null
                && t.TrialEndsAtUtc > now && t.TrialEndsAtUtc <= horizon
                && (t.ReminderFirstSentAtUtc == null || t.ReminderFinalSentAtUtc == null))
            .ToListAsync(ct);
        foreach (var t in due)
        {
            var left = DaysLeft(t, now) ?? 0;
            var final = left <= _opt.FinalReminderDaysLeft;
            if (final ? t.ReminderFinalSentAtUtc != null : t.ReminderFirstSentAtUtc != null) continue;
            if (!string.IsNullOrWhiteSpace(t.Email))
            {
                var dayText = left == 1 ? "1 day" : $"{left} days";
                var body = $"""
                    <p>Hi {E(t.OwnerFirstName ?? t.Name)},</p>
                    <p>Your EZOFIS free trial ends in <b>{dayText}</b> ({t.TrialEndsAtUtc:dd MMM yyyy}).</p>
                    <p>Upgrade to keep working. Everything you set up and every document stays as it is.
                    After the trial ends, EZOFIS is view only until you upgrade.</p>
                    <p><a href="{E(_opt.AppUrl)}">Open EZOFIS and upgrade</a></p>
                    """;
                await TrySendAsync(db, t.Email!, $"Your EZOFIS trial ends in {dayText}", body, ct);
            }
            if (final) t.ReminderFinalSentAtUtc = now;
            t.ReminderFirstSentAtUtc ??= now;
        }
        await db.SaveChangesAsync(ct);
    }

    /// <summary>Applied by the expiry job to a trial App whose trial ended: view only, plus a delete date.</summary>
    public void Lock(Tenant t, DateTime now)
    {
        if (!IsTrialApp(t)) return;
        t.LockedAtUtc ??= now;
        t.DeleteAfterUtc ??= now.AddDays(_opt.RetentionDays);
        ForgetLock(t.Id);
    }

    internal async Task TrySendAsync(CatalogDbContext db, string to, string subject, string html, CancellationToken ct)
    {
        try
        {
            var s = await db.MailSettings.AsNoTracking()
                .Where(x => x.Preference == 1 && !x.Isdeleted)
                .OrderByDescending(x => x.SettingId)
                .FirstOrDefaultAsync(ct);
            if (s == null || string.IsNullOrWhiteSpace(s.EmailId) || string.IsNullOrWhiteSpace(s.Password)
                || string.IsNullOrWhiteSpace(s.OutgoingServer) || s.OutgoingPort <= 0)
            {
                logger.LogWarning("Sandbox mail '{Subject}' not sent: mailsettings not configured.", subject);
                return;
            }
            using var mail = new MailMessage { From = EzofisMailAddress.From(s.EmailId, "EZOFIS"), Subject = subject, Body = html, IsBodyHtml = true };
            mail.To.Add(to);
            using var smtp = new SmtpClient(s.OutgoingServer, s.OutgoingPort) { EnableSsl = true, Credentials = new NetworkCredential(s.EmailId, s.Password) };
            await smtp.SendMailAsync(mail, ct);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Sandbox mail '{Subject}' to {To} failed.", subject, to);
        }
    }

    internal static string E(string? v) => WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(v) ? "—" : v);
}
