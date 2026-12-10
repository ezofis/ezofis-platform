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
    public int RetentionDays { get; set; } = 30;
    /// <summary>Off when Brevo automations already send the trial reminder mails.</summary>
    public bool SendReminderEmails { get; set; } = true;
    /// <summary>Told when a customer creates a sandbox (optional).</summary>
    public string? SalesEmail { get; set; }
    /// <summary>
    /// Trial rules (reminders, view-only lock, extension, delete date) apply only to unpaid App tenants created on or
    /// after this date. Older tenants were never on the 7-day trial and must not be locked.
    /// </summary>
    public DateTime TrialAppsCreatedFromUtc { get; set; } = new(2026, 11, 20, 0, 0, 0, DateTimeKind.Utc);
    /// <summary>Link in reminder mails.</summary>
    public string AppUrl { get; set; } = "https://app.ezofis.com";
    /// <summary>
    /// True = the older model: sign-up creates only a sandbox and the App comes with the first "Push everything to App".
    /// False (default): "Activate workspace" creates the App on the 7-day trial, plus its sandbox when Sandbox
    /// activation is on. App and sandbox are each set up on their own; nothing is copied between them.
    /// </summary>
    public bool SignupStartsInSandbox { get; set; } = false;
    /// <summary>How long a sandbox made at sign-up can be used before it goes live (not shown in the app).</summary>
    public int SandboxTrialDays { get; set; } = 30;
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
    // Current plan name from the license, null when unknown.
    string? Plan,
    // App without a sandbox yet, on a trial that is still open or on an active paid plan.
    bool CanCreateSandbox,
    // False only in an older sign-up sandbox that has no App yet (Switch to App is not possible there). Always true
    // otherwise: App and sandbox are set up on their own, so Switch to App never waits for a push.
    bool AppSetUp = true,
    // A sandbox made at sign-up that has no App yet: "Push everything to App" creates the App (go live).
    bool PreLive = false,
    // App with a sandbox whose own setup is not finished yet: sign-in opens the sandbox. Once the App is configured,
    // sign-in opens the App.
    bool OpenSandboxFirst = false,
    // The first setup picked at "Activate workspace" for this person: "ap" (Agentic Workflow / Accounts Payable) or
    // "dms" (AI Document Management). Null when unknown. Read from the App, so the sandbox gets the same answer.
    string? ChosenSetup = null);

/// <summary>Stored in TenantJobs.PayloadJson. SandboxTenantId is fixed up front so a rerun (or a retry) reuses it.</summary>
public sealed record CreateSandboxPayload(Guid SandboxTenantId);

/// <summary>Go-live job payload. AppTenantId is fixed up front so a rerun (or a retry) reuses it.</summary>
public sealed record GoLivePayload(Guid AppTenantId);

/// <summary>
/// Trial App state (days left, view-only lock, one extension, reminders) and "Create sandbox" for every App: a trial
/// that is still open or a paid plan (catalog.Tenants only). A sandbox follows its App: same trial, same lock.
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
    /// <summary>
    /// The trial IS the App: an unpaid App (live) created under the 7-day trial model. It stays a trial when it has a
    /// sandbox (a sandbox is available during the trial and shares the App's trial).
    /// </summary>
    public bool IsTrialApp(Tenant t) =>
        (t.Environment == TenantEnvironment.Live || IsPreLiveSandbox(t))
        && t.SubscriptionStatus != TenantSubscriptionStatus.Paid
        && t.CreatedAtUtc >= _opt.TrialAppsCreatedFromUtc;

    /// <summary>
    /// A sandbox made at sign-up that has no App yet. It has its own (hidden) 30-day trial; the first "Push everything
    /// to App" creates the App, and from then on the sandbox follows the App's trial.
    /// </summary>
    public static bool IsPreLiveSandbox(Tenant t) =>
        t.Environment == TenantEnvironment.Sandbox && t.PairedTenantId == null
        && t.SubscriptionStatus != TenantSubscriptionStatus.Paid;

    /// <summary>True when a trial App's trial is over: the App is view only until Upgrade.</summary>
    public bool IsLocked(Tenant t, DateTime now) =>
        IsTrialApp(t) && (t.LockedAtUtc != null || (t.TrialEndsAtUtc != null && t.TrialEndsAtUtc < now));

    public static int? DaysLeft(Tenant t, DateTime now) =>
        t.TrialEndsAtUtc is { } end ? Math.Max(0, (int)Math.Ceiling((end - now).TotalDays)) : null;

    /// <summary>Cached lock check for the request middleware (60 s). A sandbox is locked when its App is.</summary>
    public async Task<bool> IsLockedAsync(Guid tenantId, CancellationToken ct)
    {
        var key = "sandbox-lock:" + tenantId;
        if (cache.TryGetValue(key, out bool locked)) return locked;
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var t = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        var app = t is null ? null : await TrialSourceAsync(db, t, ct);
        locked = app != null && IsLocked(app, DateTime.UtcNow);
        cache.Set(key, locked, TimeSpan.FromSeconds(60));
        return locked;
    }

    /// <summary>The tenant whose trial applies: the tenant itself, or the App of a sandbox.</summary>
    private static async Task<Tenant?> TrialSourceAsync(CatalogDbContext db, Tenant t, CancellationToken ct) =>
        t.Environment == TenantEnvironment.Sandbox && t.PairedTenantId is { } appId
            ? await db.Tenants.AsNoTracking().FirstOrDefaultAsync(x => x.Id == appId, ct) ?? t
            : t;

    /// <summary>Drops the cached lock of a tenant and of its paired App / sandbox (they share one trial).</summary>
    internal void ForgetLock(Guid tenantId) => cache.Remove("sandbox-lock:" + tenantId);

    private void ForgetLocks(Tenant t)
    {
        ForgetLock(t.Id);
        if (t.PairedTenantId is { } paired) ForgetLock(paired);
    }

    public async Task<SandboxStatus?> GetStatusAsync(Guid tenantId, string? email, CancellationToken ct)
    {
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var t = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        if (t is null) return null;
        var now = DateTime.UtcNow;
        var canSwitch = t.PairedTenantId is { } paired && !string.IsNullOrEmpty(email)
            && await db.UserTenants.AnyAsync(u => u.TenantId == paired && u.Email.ToLower() == email.ToLower(), ct);
        // A sandbox shares its App's trial: days left, lock, extension and plan come from the App.
        var app = await TrialSourceAsync(db, t, ct) ?? t;
        var plan = await plans.GetPlanAsync(app, ct);
        var locked = IsLocked(app, now);
        // The web reloads status right after Upgrade: drop a stale "locked" from the 60 s cache so writes work at once.
        if (!locked) ForgetLocks(t);
        // Sign-up sandbox without an App: its 30-day trial is never shown (no chip, no Upgrade); it only locks at the end.
        var preLive = IsPreLiveSandbox(t);
        return new SandboxStatus(
            t.Id, t.Name, t.Environment, app.SubscriptionStatus, t.PairedTenantId, canSwitch,
            app.TrialEndsAtUtc, preLive ? _opt.SandboxTrialDays : brevoOptions.Value.TrialDays, DaysLeft(app, now), locked,
            DeleteAfter(app, locked), app.TrialExtendedAtUtc != null, _opt.ExtensionDays,
            IsTrialApp(app) && !preLive, plan.Plan, CanCreateSandbox(t, plan, now),
            AppSetUp: !preLive,
            PreLive: preLive,
            OpenSandboxFirst: t.Environment == TenantEnvironment.Live && canSwitch
                && !await AppIsConfiguredAsync(t.ConnectionString, ct),
            ChosenSetup: await ChosenSetupAsync(db, app.Id, email, ct));
    }

    private const string SetupQuestion = "What would you like to set up?";

    /// <summary>The setup picked at Activate ("ap" or "dms"), from the App's saved onboarding answers. Null when unknown.</summary>
    private static async Task<string?> ChosenSetupAsync(CatalogDbContext db, Guid appId, string? email, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(email)) return null;
        var json = await db.UserTenants.AsNoTracking()
            .Where(u => u.TenantId == appId && u.Email.ToLower() == email.ToLower())
            .Select(u => u.PreQuestionsJson).FirstOrDefaultAsync(ct);
        if (string.IsNullOrWhiteSpace(json)) return null;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var items = doc.RootElement.ValueKind == JsonValueKind.Array ? doc.RootElement
                : doc.RootElement.TryGetProperty("questions", out var q) || doc.RootElement.TryGetProperty("Questions", out q) ? q
                : default;
            if (items.ValueKind != JsonValueKind.Array) return null;
            foreach (var item in items.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                string? question = null, answer = null;
                foreach (var p in item.EnumerateObject())
                {
                    if (p.NameEquals("question") || p.NameEquals("Question")) question = p.Value.ToString();
                    else if ((p.NameEquals("answer") || p.NameEquals("Answer")) && p.Value.ValueKind == JsonValueKind.String)
                        answer = p.Value.GetString();
                }
                if (question == SetupQuestion && answer is not null)
                    return answer.Contains("DMS", StringComparison.OrdinalIgnoreCase) ? "dms" : "ap";
            }
        }
        catch (JsonException) { /* unknown format: no choice */ }
        return null;
    }

    /// <summary>
    /// True when the App's first setup is finished: a user completed the AP or DMS setup (users.Configuration = 1).
    /// Read errors count as configured, so sign-in never gets stuck going to the sandbox.
    /// </summary>
    private async Task<bool> AppIsConfiguredAsync(string appConnectionString, CancellationToken ct)
    {
        try
        {
            await using var conn = new Npgsql.NpgsqlConnection(appConnectionString);
            await conn.OpenAsync(ct);
            await using var cmd = new Npgsql.NpgsqlCommand("SELECT EXISTS (SELECT 1 FROM users.\"Users\" WHERE \"Configuration\" = 1)", conn);
            return await cmd.ExecuteScalarAsync(ct) is true;
        }
        catch (Exception ex) when (ex is Npgsql.NpgsqlException or InvalidOperationException)
        {
            logger.LogWarning(ex, "Could not check whether the App is configured; sign-in opens the App.");
            return true;
        }
    }

    /// <summary>
    /// The App was opened (Switch to App, or a sign-up that started in the App): from now on sign-in opens the App.
    /// Never fails the caller.
    /// </summary>
    public async Task MarkAppOpenedAsync(Guid appTenantId, CancellationToken ct)
    {
        try
        {
            await using var db = await catalogFactory.CreateDbContextAsync(ct);
            await db.Tenants
                .Where(x => x.Id == appTenantId && x.Environment == TenantEnvironment.Live && x.AppOpenedAtUtc == null)
                .ExecuteUpdateAsync(s => s.SetProperty(x => x.AppOpenedAtUtc, DateTime.UtcNow), ct);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Could not mark App {TenantId} as opened.", appTenantId);
        }
    }

    /// <summary>
    /// The "your sandbox is ready: 30 days" mail is no longer sent: Brevo's 7-day trial mails are enough. Kept as a
    /// no-op only so mail jobs already queued in Hangfire finish without sending anything.
    /// </summary>
    [Obsolete("The sandbox welcome mail is no longer sent.")]
    public Task SendSandboxWelcomeAsync(Guid tenantId, CancellationToken ct) => Task.CompletedTask;

    /// <summary>
    /// Go live: a sign-up sandbox without an App creates its App (7-day trial), copies its users and all its setup into it
    /// and links the two. Runs in the background; returns (job, null) or (null, error). Allowed after the sandbox's
    /// 30 days ended too (that is how a locked sandbox moves on).
    /// </summary>
    public async Task<(TenantJob? Job, string? Error)> StartGoLiveAsync(Guid sandboxId, string requestedBy, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(requestedBy)) return (null, "Your email is missing from the sign-in.");
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var t = await db.Tenants.FirstOrDefaultAsync(x => x.Id == sandboxId, ct);
        if (t is null || !IsPreLiveSandbox(t)) return (null, "This sandbox already has an App.");

        var stale = DateTime.UtcNow.AddMinutes(-15);
        var ofTenant = db.TenantJobs.Where(j => j.TenantId == sandboxId && j.Kind == GoLiveJob.Kind);
        if (await ofTenant.AnyAsync(j => (j.Status == "queued" || j.Status == "running") && j.CreatedAtUtc > stale, ct))
            return (null, "Your App is already being created.");
        var previous = await ofTenant.Where(j => j.Status != "done")
            .OrderByDescending(j => j.CreatedAtUtc).Select(j => j.PayloadJson).FirstOrDefaultAsync(ct);
        var appId = Guid.NewGuid();
        try
        {
            if (previous is not null && JsonSerializer.Deserialize<GoLivePayload>(previous) is { } p && p.AppTenantId != Guid.Empty)
                appId = p.AppTenantId;
        }
        catch (JsonException) { /* keep the new id */ }

        var job = new TenantJob
        {
            Id = Guid.NewGuid(),
            TenantId = sandboxId,
            Kind = GoLiveJob.Kind,
            Status = "queued",
            Step = "Queued",
            RequestedBy = requestedBy,
            CreatedAtUtc = DateTime.UtcNow,
            PayloadJson = JsonSerializer.Serialize(new GoLivePayload(appId))
        };
        db.TenantJobs.Add(job);
        await db.SaveChangesAsync(ct);
        StartNow(job.Id, goLive: true);
        return (job, null);
    }

    /// <summary>
    /// Every App can have one sandbox: on a trial that is still open, or on an active paid plan (the license decides).
    /// The App must not have a sandbox yet.
    /// </summary>
    private bool CanCreateSandbox(Tenant t, TenantPlan? plan, DateTime now) =>
        t.Environment == TenantEnvironment.Live && t.PairedTenantId == null
        && (plan is { CanCreateSandbox: true } || (IsTrialApp(t) && !IsLocked(t, now)));

    /// <summary>One-time trial extension. Returns an error text, or null when done.</summary>
    public async Task<string?> ExtendAsync(Guid tenantId, CancellationToken ct)
    {
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var t = await db.Tenants.FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        // From a sandbox, the request extends its App's trial (they share one).
        if (t is { Environment: TenantEnvironment.Sandbox, PairedTenantId: { } appId })
            t = await db.Tenants.FirstOrDefaultAsync(x => x.Id == appId, ct);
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
        ForgetLocks(t);
        return null;
    }

    /// <summary>
    /// "Create sandbox": for an App without a sandbox, on an open trial or a paid plan. Queues a create-sandbox job and starts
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
        var plan = await plans.GetPlanAsync(t, ct);
        if (!CanCreateSandbox(t, plan, DateTime.UtcNow))
            return (null, IsTrialApp(t)
                ? "Your trial has ended. Upgrade or request more days to create a sandbox."
                : "A sandbox needs an active plan. Renew your plan to create one.");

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
        StartNow(job.Id, goLive: false);
        return (job, null);
    }

    /// <summary>
    /// Runs the job in this process right away, so it never waits behind other background jobs (on dev the single
    /// Hangfire worker once sat idle for 16 minutes). A Hangfire run scheduled 2 minutes later is only a backup: it
    /// does nothing once the job has been claimed, so it only helps if this process stopped before starting it.
    /// </summary>
    private void StartNow(Guid jobId, bool goLive)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                await using var scope = scopeFactory.CreateAsyncScope();
                if (goLive) await scope.ServiceProvider.GetRequiredService<GoLiveJob>().RunAsync(jobId, CancellationToken.None);
                else await scope.ServiceProvider.GetRequiredService<CreateSandboxJob>().RunAsync(jobId, CancellationToken.None);
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Sandbox job {JobId} failed to run in-process; the Hangfire backup will retry it.", jobId);
            }
        });
        try
        {
            if (goLive) jobs.Schedule<GoLiveJob>(x => x.RunAsync(jobId, CancellationToken.None), TimeSpan.FromMinutes(2));
            else jobs.Schedule<CreateSandboxJob>(x => x.RunAsync(jobId, CancellationToken.None), TimeSpan.FromMinutes(2));
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Could not schedule the Hangfire backup for sandbox job {JobId}.", jobId);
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
            .Where(t => t.Environment == TenantEnvironment.Live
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
                var name = string.IsNullOrWhiteSpace(t.OwnerFirstName) ? t.Name : t.OwnerFirstName!.Trim();
                var body = SandboxMail.Layout(
                    $"Your free trial ends in <strong>{dayText}</strong>",
                    SandboxMail.P($"Hi {SandboxMail.H(name)},") +
                    SandboxMail.P($"Your EZOFIS free trial ends on <strong>{t.TrialEndsAtUtc:dd MMM yyyy}</strong>.") +
                    SandboxMail.P("Upgrade to keep working. Everything you set up and every document stays as it is. " +
                        "After the trial ends, EZOFIS is view only until you upgrade."),
                    _opt.AppUrl, "Open EZOFIS and upgrade",
                    "You're receiving this email because your EZOFIS trial is ending.");
                await TrySendAsync(db, t.Email!, $"Your EZOFIS trial ends in {dayText}", body, ct);
            }
            if (final) t.ReminderFinalSentAtUtc = now;
            t.ReminderFirstSentAtUtc ??= now;
        }
        await db.SaveChangesAsync(ct);
    }

    /// <summary>
    /// The delete date to show. The daily expiry job stores it; until that job has run for a trial that already ended,
    /// the same date is worked out here (trial end + retention), so the trial-ended screen always has one.
    /// </summary>
    private DateTime? DeleteAfter(Tenant app, bool locked) =>
        app.DeleteAfterUtc
        ?? (locked && IsTrialApp(app) && app.TrialEndsAtUtc is { } end ? end.AddDays(_opt.RetentionDays) : null);

    /// <summary>Applied by the expiry job to a trial App whose trial ended: view only, plus a delete date.</summary>
    public void Lock(Tenant t, DateTime now)
    {
        if (!IsTrialApp(t)) return;
        t.LockedAtUtc ??= now;
        t.DeleteAfterUtc ??= (t.TrialEndsAtUtc ?? now).AddDays(_opt.RetentionDays);
        ForgetLocks(t); // the sandbox follows its App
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
