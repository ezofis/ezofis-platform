using System.Text.Json;
using Hangfire;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Api.Services.Brevo;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.Sandbox;

/// <summary>
/// Go live: the first "Push everything to App" of a sandbox made at sign-up (no App yet). Started in-process at once by
/// SandboxService; a Hangfire run on the tenant-ops queue is only the backup. Creates the App tenant (7-day trial),
/// copies every sandbox user with their password and ALL the sandbox setup (workflows, forms, folders; no documents),
/// links Sandbox ⇄ App, and starts the Brevo welcome / trial mails for the App. Each step is safe to rerun: the App
/// tenant id is fixed in the payload and reused.
/// </summary>
public sealed class GoLiveJob(
    IDbContextFactory<CatalogDbContext> catalogFactory,
    ITenantSignupService signup,
    SandboxSetupCopier copier,
    SandboxService sandbox,
    BrevoQueue brevo,
    ILogger<GoLiveJob> logger)
{
    public const string Kind = "go-live";

    [Queue("tenant-ops")]
    [AutomaticRetry(Attempts = 0)]
    public async Task RunAsync(Guid jobId, CancellationToken ct)
    {
        await using var db = await catalogFactory.CreateDbContextAsync(ct);

        // Claim the job in one statement: the in-process start and the Hangfire backup may both call this.
        var now0 = DateTime.UtcNow;
        var takeOver = now0.AddMinutes(-10);
        var claimed = await db.TenantJobs
            .Where(j => j.Id == jobId && (j.Status == "queued" || (j.Status == "running" && j.StartedAtUtc < takeOver)))
            .ExecuteUpdateAsync(s => s
                .SetProperty(j => j.Status, "running")
                .SetProperty(j => j.Step, "Starting")
                .SetProperty(j => j.StartedAtUtc, now0), ct);
        if (claimed == 0) return;

        var job = await db.TenantJobs.FirstOrDefaultAsync(j => j.Id == jobId, ct);
        if (job is null) return;
        var p = JsonSerializer.Deserialize<GoLivePayload>(job.PayloadJson ?? "{}")!;
        var sbx = await db.Tenants.FirstAsync(t => t.Id == job.TenantId, ct);

        async Task Step(string step, int progress)
        {
            job.Status = "running";
            job.Step = step;
            job.Progress = progress;
            await db.SaveChangesAsync(ct);
        }

        try
        {
            await Step("Creating your App", 10);
            var app = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == p.AppTenantId, ct);
            if (app is null)
            {
                // No admin here (Email = null): the sandbox users are copied with their passwords in the next step.
                await signup.SignupAsync(new TenantSignupRequest(
                    p.AppTenantId, sbx.Name, sbx.Name, null, null, sbx.LoginType, null,
                    sbx.OwnerFirstName, sbx.OwnerLastName, null, "go-live", sbx.Platform, sbx.AppVersion,
                    AppOfSandboxId: sbx.Id), ct);
                app = await db.Tenants.AsNoTracking().FirstAsync(t => t.Id == p.AppTenantId, ct);
            }

            var emails = await db.UserTenants.AsNoTracking().Where(u => u.TenantId == sbx.Id)
                .Select(u => u.Email).Distinct().ToListAsync(ct);
            await Step($"Adding {emails.Count} user(s)", 40);
            await signup.CopyUsersAsync(sbx.ConnectionString, sbx.Id, app.ConnectionString, app.Id, emails, ct);

            await Step("Copying your workflows, forms and folders", 60);
            var copy = await copier.CopyAllAsync(sbx.ConnectionString, sbx.Id, app.ConnectionString, app.Id,
                sbx.Email ?? job.RequestedBy ?? "", ct);
            // The App now has the setup: its users go straight to the dashboard, not the setup wizard.
            await using (var appDb = new Npgsql.NpgsqlConnection(app.ConnectionString))
            {
                await appDb.OpenAsync(ct);
                await using var cmd = new Npgsql.NpgsqlCommand("UPDATE users.\"Users\" SET \"Configuration\" = 1 WHERE \"Configuration\" = 0", appDb);
                await cmd.ExecuteNonQueryAsync(ct);
            }

            await Step("Linking Sandbox and App", 90);
            var appRow = await db.Tenants.FirstAsync(t => t.Id == p.AppTenantId, ct);
            var now = DateTime.UtcNow;
            appRow.Email = sbx.Email ?? job.RequestedBy;
            appRow.SignupSource = sbx.SignupSource;
            appRow.PairedTenantId = sbx.Id;
            appRow.ModifiedAtUtc = now;
            // From now on the sandbox follows the App's trial (its own 30 days no longer apply).
            sbx.PairedTenantId = appRow.Id;
            sbx.LockedAtUtc = null;
            sbx.DeleteAfterUtc = null;
            sbx.GoLiveRequestJson = JsonSerializer.Serialize(new { wentLiveBy = job.RequestedBy, wentLiveAtUtc = now, setupCopied = copy });
            sbx.ModifiedAtUtc = now;

            job.Status = "done";
            job.Step = "Your App is live";
            job.Progress = 100;
            job.FinishedAtUtc = now;
            await db.SaveChangesAsync(ct);
            sandbox.ForgetLock(sbx.Id);
            sandbox.ForgetLock(appRow.Id);

            // "Welcome to EZOFIS" and the 7-day trial mails (Brevo) start with the live App, not at sign-up.
            brevo.Signup(appRow.Id);
            logger.LogInformation("Sandbox {Sandbox} went live as App {App} by {Email}: {Workflows} workflows, {Folders} folders, {Forms} forms.",
                sbx.Id, appRow.Id, job.RequestedBy, copy.Workflows, copy.Folders, copy.Forms);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Go live failed for sandbox {TenantId} (job {JobId}).", job.TenantId, job.Id);
            job.Status = "failed";
            job.Error = ex.Message;
            job.FinishedAtUtc = DateTime.UtcNow;
            await db.SaveChangesAsync(CancellationToken.None);
        }
    }
}
