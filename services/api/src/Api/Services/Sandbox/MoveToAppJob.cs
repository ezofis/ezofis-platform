using System.Text.Json;
using Hangfire;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.Sandbox;

/// <summary>
/// "Move to App" (self-serve go-live). Started in-process at once by SandboxService; a Hangfire run on the
/// tenant-ops queue is only the backup. Creates the App (live) tenant with its own DB,
/// copies the chosen users with their passwords, saves the setup list and links App ⇄ Sandbox. Each step is safe to
/// rerun: the App tenant id is fixed in the payload and an existing App tenant is reused.
/// The chosen workflows with their forms and folders are copied as setup (no documents) by SandboxSetupCopier.
/// </summary>
public sealed class MoveToAppJob(
    IDbContextFactory<CatalogDbContext> catalogFactory,
    ITenantSignupService signup,
    SandboxSetupCopier copier,
    SandboxService sandbox,
    IOptions<SandboxOptions> options,
    ILogger<MoveToAppJob> logger)
{
    public const string Kind = "move-to-app";

    [Queue("tenant-ops")]
    [AutomaticRetry(Attempts = 0)]
    public async Task RunAsync(Guid jobId, CancellationToken ct)
    {
        await using var db = await catalogFactory.CreateDbContextAsync(ct);

        // Claim the job in one statement: the in-process start and the Hangfire backup may both call this, only one
        // runs it. A "running" job older than 10 minutes is taken over (its process stopped mid-move).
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
        var p = JsonSerializer.Deserialize<MoveToAppPayload>(job.PayloadJson ?? "{}")!;
        var sbx = await db.Tenants.FirstAsync(t => t.Id == job.TenantId, ct);

        async Task Step(string step, int progress)
        {
            job.Status = "running";
            job.Step = step;
            job.Progress = progress;
            job.StartedAtUtc ??= DateTime.UtcNow;
            await db.SaveChangesAsync(ct);
        }

        try
        {
            await Step("Creating your App database", 10);
            var app = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == p.AppTenantId, ct);
            if (app is null)
            {
                // No admin here (Email = null): the owner and team are copied with their passwords in the next step.
                await signup.SignupAsync(new TenantSignupRequest(
                    p.AppTenantId, sbx.Name, sbx.Name, null, null, sbx.LoginType, null,
                    sbx.OwnerFirstName, sbx.OwnerLastName, null, "move-to-app", sbx.Platform, sbx.AppVersion,
                    PairedSandboxTenantId: sbx.Id), ct);
                app = await db.Tenants.AsNoTracking().FirstAsync(t => t.Id == p.AppTenantId, ct);
            }

            await Step($"Adding {p.InviteEmails.Count} user(s)", 60);
            await signup.CopyUsersAsync(sbx.ConnectionString, sbx.Id, app.ConnectionString, app.Id, p.InviteEmails, ct);

            await Step($"Copying {p.Workflows.Count} workflow(s) and {p.Folders.Count} folder(s)", 70);
            var copy = await copier.CopyAsync(sbx.ConnectionString, sbx.Id, app.ConnectionString, app.Id,
                job.RequestedBy ?? sbx.Email ?? "", p.Workflows, p.Folders, ct);
            if (copy.Workflows > 0)
            {
                // Setup came over from the sandbox: users go straight to the dashboard, not the AP setup wizard.
                await using var appDb = new Npgsql.NpgsqlConnection(app.ConnectionString);
                await appDb.OpenAsync(ct);
                await using var cmd = new Npgsql.NpgsqlCommand("UPDATE users.\"Users\" SET \"Configuration\" = 1 WHERE \"Configuration\" = 0", appDb);
                await cmd.ExecuteNonQueryAsync(ct);
            }

            await Step("Linking App and Sandbox", 85);
            var appRow = await db.Tenants.FirstAsync(t => t.Id == p.AppTenantId, ct);
            var now = DateTime.UtcNow;
            appRow.Email = sbx.Email ?? job.RequestedBy;
            appRow.PairedTenantId = sbx.Id;
            appRow.GoLiveAtUtc ??= now;
            appRow.GoLiveRequestJson = JsonSerializer.Serialize(new { p.Plan, p.Users, p.Workflows, p.Folders, p.InviteEmails, movedBy = job.RequestedBy, movedAtUtc = now, setupCopied = copy });
            appRow.ModifiedAtUtc = now;
            sbx.PairedTenantId = appRow.Id;
            sbx.GoLiveAtUtc = now;
            sbx.GoLiveRequestedAtUtc = null;
            sbx.LockedAtUtc = null;
            sbx.DeleteAfterUtc = null;
            sbx.TrialEndsAtUtc = null; // the sandbox stays on after the move; no trial clock any more
            sbx.ModifiedAtUtc = now;

            job.Status = "done";
            job.Step = "Your App is ready";
            job.Progress = 100;
            job.FinishedAtUtc = now;
            await db.SaveChangesAsync(ct);
            sandbox.ForgetLock(sbx.Id);

            if (!string.IsNullOrWhiteSpace(options.Value.SalesEmail))
                await sandbox.TrySendAsync(db, options.Value.SalesEmail!, $"Moved to App: {sbx.Name}",
                    $"<p><b>{SandboxService.E(sbx.Name)}</b> moved from sandbox to App.</p><ul><li>Plan: {SandboxService.E(p.Plan)} · {p.Users} users</li><li>By: {SandboxService.E(job.RequestedBy)}</li><li>App tenant: {appRow.Id}</li></ul>", ct);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Move to App failed for sandbox {TenantId} (job {JobId}).", job.TenantId, job.Id);
            job.Status = "failed";
            job.Error = ex.Message;
            job.FinishedAtUtc = DateTime.UtcNow;
            sbx.GoLiveRequestedAtUtc = null; // trial runs again; the user can retry
            await db.SaveChangesAsync(CancellationToken.None);
            sandbox.ForgetLock(sbx.Id);
        }
    }
}
