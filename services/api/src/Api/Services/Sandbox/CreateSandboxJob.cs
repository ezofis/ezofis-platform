using System.Text.Json;
using Hangfire;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.Sandbox;

/// <summary>
/// "Create sandbox" for an App on a paid plan (Starter, Business or Enterprise). Started in-process at once by SandboxService; a Hangfire run
/// on the tenant-ops queue is only the backup. Creates the sandbox tenant with its own DB (no trial), copies every App
/// user with their password, copies ALL the App's setup (workflows, forms, folders; no documents) and links
/// App ⇄ Sandbox. Each step is safe to rerun: the sandbox tenant id is fixed in the payload and reused.
/// </summary>
public sealed class CreateSandboxJob(
    IDbContextFactory<CatalogDbContext> catalogFactory,
    ITenantSignupService signup,
    SandboxSetupCopier copier,
    SandboxService sandbox,
    IOptions<SandboxOptions> options,
    ILogger<CreateSandboxJob> logger)
{
    public const string Kind = "create-sandbox";

    [Queue("tenant-ops")]
    [AutomaticRetry(Attempts = 0)]
    public async Task RunAsync(Guid jobId, CancellationToken ct)
    {
        await using var db = await catalogFactory.CreateDbContextAsync(ct);

        // Claim the job in one statement: the in-process start and the Hangfire backup may both call this, only one
        // runs it. A "running" job older than 10 minutes is taken over (its process stopped mid-run).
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
        var p = JsonSerializer.Deserialize<CreateSandboxPayload>(job.PayloadJson ?? "{}")!;
        var app = await db.Tenants.FirstAsync(t => t.Id == job.TenantId, ct);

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
            await Step("Creating your sandbox database", 10);
            var sbx = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == p.SandboxTenantId, ct);
            if (sbx is null)
            {
                // No admin here (Email = null): the App's users are copied with their passwords in the next step.
                await signup.SignupAsync(new TenantSignupRequest(
                    p.SandboxTenantId, app.Name, app.Name, null, null, app.LoginType, null,
                    app.OwnerFirstName, app.OwnerLastName, null, "create-sandbox", app.Platform, app.AppVersion,
                    SandboxOfTenantId: app.Id), ct);
                sbx = await db.Tenants.AsNoTracking().FirstAsync(t => t.Id == p.SandboxTenantId, ct);
            }

            var emails = await db.UserTenants.AsNoTracking().Where(u => u.TenantId == app.Id)
                .Select(u => u.Email).Distinct().ToListAsync(ct);
            await Step($"Adding {emails.Count} user(s)", 50);
            await signup.CopyUsersAsync(app.ConnectionString, app.Id, sbx.ConnectionString, sbx.Id, emails, ct);

            await Step("Copying your workflows, forms and folders", 65);
            var copy = await copier.CopyAllAsync(app.ConnectionString, app.Id, sbx.ConnectionString, sbx.Id,
                app.Email ?? job.RequestedBy ?? "", ct);
            if (copy.Workflows > 0 || await AppIsSetUpAsync(app.ConnectionString, ct))
            {
                // Setup came over from the App: users go straight to the dashboard, not the AP setup wizard.
                await using var sbxDb = new Npgsql.NpgsqlConnection(sbx.ConnectionString);
                await sbxDb.OpenAsync(ct);
                await using var cmd = new Npgsql.NpgsqlCommand("UPDATE users.\"Users\" SET \"Configuration\" = 1 WHERE \"Configuration\" = 0", sbxDb);
                await cmd.ExecuteNonQueryAsync(ct);
            }

            await Step("Linking App and Sandbox", 90);
            var sbxRow = await db.Tenants.FirstAsync(t => t.Id == p.SandboxTenantId, ct);
            var now = DateTime.UtcNow;
            sbxRow.Email = app.Email ?? job.RequestedBy;
            sbxRow.PairedTenantId = app.Id;
            sbxRow.GoLiveRequestJson = JsonSerializer.Serialize(new { createdBy = job.RequestedBy, createdAtUtc = now, setupCopied = copy });
            sbxRow.ModifiedAtUtc = now;
            app.PairedTenantId = sbxRow.Id;
            app.ModifiedAtUtc = now;

            job.Status = "done";
            job.Step = "Your sandbox is ready";
            job.Progress = 100;
            job.FinishedAtUtc = now;
            await db.SaveChangesAsync(ct);
            sandbox.ForgetLock(app.Id);

            if (!string.IsNullOrWhiteSpace(options.Value.SalesEmail))
                await sandbox.TrySendAsync(db, options.Value.SalesEmail!, $"Sandbox created: {app.Name}",
                    $"<p><b>{SandboxService.E(app.Name)}</b> created a sandbox.</p><ul><li>By: {SandboxService.E(job.RequestedBy)}</li><li>App tenant: {app.Id}</li><li>Sandbox tenant: {sbxRow.Id}</li></ul>", ct);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Create sandbox failed for App {TenantId} (job {JobId}).", job.TenantId, job.Id);
            job.Status = "failed";
            job.Error = ex.Message;
            job.FinishedAtUtc = DateTime.UtcNow;
            await db.SaveChangesAsync(CancellationToken.None);
        }
    }

    /// <summary>True when the App's users are past the first-run setup wizard (users."Users"."Configuration" = 1).</summary>
    private static async Task<bool> AppIsSetUpAsync(string appConnectionString, CancellationToken ct)
    {
        await using var conn = new Npgsql.NpgsqlConnection(appConnectionString);
        await conn.OpenAsync(ct);
        await using var cmd = new Npgsql.NpgsqlCommand("SELECT EXISTS (SELECT 1 FROM users.\"Users\" WHERE \"Configuration\" = 1)", conn);
        return await cmd.ExecuteScalarAsync(ct) is true;
    }
}
