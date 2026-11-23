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

/// <summary>Sandbox trial settings. Config section "Sandbox". Trial length itself is Brevo:TrialDays (default 7).</summary>
public sealed class SandboxOptions
{
    public const string SectionName = "Sandbox";
    /// <summary>First reminder when this many days (or fewer) are left.</summary>
    public int FirstReminderDaysLeft { get; set; } = 2;
    /// <summary>Final reminder when this many days (or fewer) are left.</summary>
    public int FinalReminderDaysLeft { get; set; } = 1;
    /// <summary>One-time "Request 7 more days".</summary>
    public int ExtensionDays { get; set; } = 7;
    /// <summary>A paused sandbox that never went live is kept this long before deletion.</summary>
    public int RetentionDays { get; set; } = 90;
    /// <summary>Off when Brevo automations already send the trial reminder mails.</summary>
    public bool SendReminderEmails { get; set; } = true;
    /// <summary>Told when a customer moves to App (optional).</summary>
    public string? SalesEmail { get; set; }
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
    DateTime? GoLiveRequestedAtUtc,
    DateTime? DeleteAfterUtc,
    bool ExtensionUsed,
    int ExtensionDays);

public sealed record MoveToAppRequest(
    string Plan,
    int Users,
    IReadOnlyList<string>? Workflows,
    IReadOnlyList<string>? Folders,
    IReadOnlyList<string>? InviteEmails);

/// <summary>Stored in TenantJobs.PayloadJson. AppTenantId is fixed up front so a rerun reuses it.</summary>
public sealed record MoveToAppPayload(
    Guid AppTenantId,
    string Plan,
    int Users,
    IReadOnlyList<string> Workflows,
    IReadOnlyList<string> Folders,
    IReadOnlyList<string> InviteEmails);

/// <summary>Sandbox trial state, extension, go-live request and the daily reminder job (catalog.Tenants only).</summary>
public sealed class SandboxService(
    IDbContextFactory<CatalogDbContext> catalogFactory,
    IOptions<SandboxOptions> options,
    IOptions<BrevoOptions> brevoOptions,
    IMemoryCache cache,
    IBackgroundJobClient jobs,
    IServiceScopeFactory scopeFactory,
    ILogger<SandboxService> logger)
{
    private readonly SandboxOptions _opt = options.Value;
    private static readonly string[] Plans = ["Starter", "Business", "Enterprise"];

    /// <summary>True when the sandbox trial is over and no go-live request is waiting.</summary>
    public static bool IsLocked(Tenant t, DateTime now) =>
        t.Environment == TenantEnvironment.Sandbox
        && t.SubscriptionStatus != TenantSubscriptionStatus.Paid
        && t.PairedTenantId == null
        && t.GoLiveRequestedAtUtc == null
        && (t.LockedAtUtc != null || (t.TrialEndsAtUtc != null && t.TrialEndsAtUtc < now));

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
        return new SandboxStatus(
            t.Id, t.Name, t.Environment, t.SubscriptionStatus, t.PairedTenantId, canSwitch,
            t.TrialEndsAtUtc, brevoOptions.Value.TrialDays, DaysLeft(t, now), IsLocked(t, now),
            t.GoLiveRequestedAtUtc, t.DeleteAfterUtc, t.TrialExtendedAtUtc != null, _opt.ExtensionDays);
    }

    /// <summary>One-time trial extension. Returns an error text, or null when done.</summary>
    public async Task<string?> ExtendAsync(Guid tenantId, CancellationToken ct)
    {
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var t = await db.Tenants.FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        if (t is null || t.Environment != TenantEnvironment.Sandbox || t.PairedTenantId != null) return "Only a trial sandbox can be extended.";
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
    /// Self-serve "Move to App": validates the plan, queues a move-to-app job (tenant-ops queue) and pauses the trial
    /// while it runs. Returns (job, null) or (null, error).
    /// </summary>
    public async Task<(TenantJob? Job, string? Error)> StartMoveToAppAsync(Guid tenantId, string requestedBy, MoveToAppRequest req, CancellationToken ct)
    {
        var plan = Plans.FirstOrDefault(p => string.Equals(p, req.Plan, StringComparison.OrdinalIgnoreCase));
        if (plan is null) return (null, "Choose Starter, Business or Enterprise.");
        if (req.Users < 1) return (null, "Enter the number of users.");
        if (plan == "Starter" && req.Users > 10) return (null, "Starter allows up to 10 users. Choose Business for more.");
        if (plan == "Business" && req.Users < 25) return (null, "Business starts at 25 users.");
        if (plan == "Enterprise" && req.Users < 100) return (null, "Enterprise starts at 100 users.");
        if (string.IsNullOrWhiteSpace(requestedBy)) return (null, "Your email is missing from the sign-in.");

        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var t = await db.Tenants.FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        if (t is null || t.Environment != TenantEnvironment.Sandbox || t.PairedTenantId != null) return (null, "Only a trial sandbox can move to App.");
        // A run that has not finished within 15 minutes is treated as stopped (e.g. the app restarted mid-move).
        var stale = DateTime.UtcNow.AddMinutes(-15);
        if (await db.TenantJobs.AnyAsync(j => j.TenantId == tenantId && j.Kind == MoveToAppJob.Kind
                && (j.Status == "queued" || j.Status == "running") && j.CreatedAtUtc > stale, ct))
            return (null, "Move to App is already running.");

        var invite = (req.InviteEmails ?? []).Append(requestedBy)
            .Where(e => !string.IsNullOrWhiteSpace(e)).Select(e => e.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var now = DateTime.UtcNow;
        var job = new TenantJob
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            Kind = MoveToAppJob.Kind,
            Status = "queued",
            Step = "Queued",
            RequestedBy = requestedBy,
            CreatedAtUtc = now,
            PayloadJson = JsonSerializer.Serialize(new MoveToAppPayload(Guid.NewGuid(), plan, req.Users, req.Workflows ?? [], req.Folders ?? [], invite))
        };
        db.TenantJobs.Add(job);
        t.GoLiveRequestedAtUtc = now; // trial paused while the move runs
        t.LockedAtUtc = null;
        t.ModifiedAtUtc = now;
        await db.SaveChangesAsync(ct);
        ForgetLock(tenantId);
        StartNow(job.Id);
        return (job, null);
    }

    /// <summary>
    /// Runs the move in this process right away, so it never waits behind other background jobs (on dev the single
    /// Hangfire worker once sat idle for 16 minutes). A Hangfire run scheduled 2 minutes later is only a backup: it
    /// does nothing once the move has been claimed, so it only helps if this process stopped before starting it.
    /// </summary>
    private void StartNow(Guid jobId)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                await using var scope = scopeFactory.CreateAsyncScope();
                await scope.ServiceProvider.GetRequiredService<MoveToAppJob>().RunAsync(jobId, CancellationToken.None);
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Move to App job {JobId} failed to run in-process; the Hangfire backup will retry it.", jobId);
            }
        });
        try
        {
            jobs.Schedule<MoveToAppJob>(x => x.RunAsync(jobId, CancellationToken.None), TimeSpan.FromMinutes(2));
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Could not schedule the Hangfire backup for Move to App job {JobId}.", jobId);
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
            .Where(t => t.Environment == TenantEnvironment.Sandbox && t.PairedTenantId == null && t.GoLiveRequestedAtUtc == null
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
                    <p>Go live to keep your folders, forms and workflows. Documents in the sandbox do not move to live.</p>
                    <p><a href="{E(_opt.AppUrl)}">Open EZOFIS and go live</a></p>
                    """;
                await TrySendAsync(db, t.Email!, $"Your EZOFIS trial ends in {dayText}", body, ct);
            }
            if (final) t.ReminderFinalSentAtUtc = now;
            t.ReminderFirstSentAtUtc ??= now;
        }
        await db.SaveChangesAsync(ct);
    }

    /// <summary>Applied by the expiry job to a sandbox whose trial ended.</summary>
    public void Lock(Tenant t, DateTime now)
    {
        if (t.Environment != TenantEnvironment.Sandbox || t.PairedTenantId != null) return;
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
