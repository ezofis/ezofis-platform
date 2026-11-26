using System.Net;
using System.Net.Http.Json;
using Hangfire;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.Brevo;

/// <summary>
/// Brevo (trial nurture emails). Config section "Brevo". ApiKey is server-side only (secret / env Brevo__ApiKey).
/// Empty ApiKey = Brevo sync off (calls are skipped and logged).
/// </summary>
public sealed class BrevoOptions
{
    public const string SectionName = "Brevo";
    public string? ApiKey { get; set; }
    public string ApiUrl { get; set; } = "https://api.brevo.com/v3";
    /// <summary>Staging (dev.ezofis.com) = 4 "Test - Internal"; production = 3 "V6 - Free Trial Users".</summary>
    public long TrialListId { get; set; }
    /// <summary>Email domains never sent to Brevo, e.g. ["ezofis.com"] in production.</summary>
    public string[] SkipEmailDomains { get; set; } = [];
    /// <summary>Trial length used to set Tenants.TrialEndsAtUtc at signup.</summary>
    public int TrialDays { get; set; } = 7;

    public bool IsConfigured => !string.IsNullOrWhiteSpace(ApiKey) && TrialListId > 0;

    public bool ShouldSkip(string? email)
    {
        if (string.IsNullOrWhiteSpace(email) || !email.Contains('@')) return true;
        var domain = email[(email.LastIndexOf('@') + 1)..].Trim();
        return SkipEmailDomains.Any(d => string.Equals(d.Trim().TrimStart('@'), domain, StringComparison.OrdinalIgnoreCase));
    }
}

/// <summary>Thrown for 429 / 5xx so Hangfire retries the job.</summary>
public sealed class BrevoTransientException(string message) : Exception(message);

/// <summary>Raw Brevo v3 calls. 400/401 are logged (not retried); 429/5xx throw for retry.</summary>
public sealed class BrevoClient(HttpClient http, IOptions<BrevoOptions> options, ILogger<BrevoClient> logger)
{
    private readonly BrevoOptions _opt = options.Value;

    public Task UpsertContactAsync(string email, Dictionary<string, object?> attributes, CancellationToken ct) =>
        SendAsync(HttpMethod.Post, "contacts", new
        {
            email,
            attributes,
            listIds = new[] { _opt.TrialListId },
            updateEnabled = true
        }, email, ct);

    public Task UpdateContactAsync(string email, Dictionary<string, object?> attributes, CancellationToken ct) =>
        SendAsync(HttpMethod.Put, "contacts/" + Uri.EscapeDataString(email), new { attributes }, email, ct);

    private async Task SendAsync(HttpMethod method, string path, object body, string email, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(method, _opt.ApiUrl.TrimEnd('/') + "/" + path)
        {
            Content = JsonContent.Create(body)
        };
        req.Headers.Add("api-key", _opt.ApiKey);
        req.Headers.Add("Accept", "application/json");

        using var res = await http.SendAsync(req, ct);
        if (res.IsSuccessStatusCode)
        {
            logger.LogInformation("Brevo {Method} {Path} for {Email}: {Status}", method, path.Split('/')[0], email, (int)res.StatusCode);
            return;
        }

        var text = await res.Content.ReadAsStringAsync(ct);
        if (res.StatusCode == HttpStatusCode.TooManyRequests || (int)res.StatusCode >= 500)
            throw new BrevoTransientException($"Brevo {(int)res.StatusCode}: {text}");

        if (res.StatusCode == HttpStatusCode.NotFound && method == HttpMethod.Put)
            logger.LogWarning("Brevo contact {Email} not found (404); ignored.", email);
        else
            logger.LogError("Brevo {Method} {Path} failed {Status} for {Email}: {Body}", method, path.Split('/')[0], (int)res.StatusCode, email, text);
    }
}

/// <summary>Hangfire jobs. Retries 3 times (1 min, 5 min, 30 min) on transient errors only.</summary>
public sealed class BrevoSyncJobs(
    BrevoClient client,
    IOptions<BrevoOptions> options,
    IDbContextFactory<CatalogDbContext> catalogFactory,
    ILogger<BrevoSyncJobs> logger)
{
    [AutomaticRetry(Attempts = 3, DelaysInSeconds = [60, 300, 1800])]
    public async Task SendSignupAsync(Guid tenantId, CancellationToken ct)
    {
        var tenant = await LoadAsync(tenantId, ct);
        if (tenant is null) return;
        await client.UpsertContactAsync(tenant.Email!, new()
        {
            ["FIRSTNAME"] = tenant.OwnerFirstName ?? "",
            ["LASTNAME"] = tenant.OwnerLastName ?? "",
            ["COMPANY"] = tenant.Name,
            ["EXT_ID"] = tenant.Id.ToString(),
            ["TRIAL_START_DATE"] = tenant.CreatedAtUtc.ToString("yyyy-MM-dd"),
            ["TRIAL_STATUS"] = "active"
        }, ct);
    }

    /// <summary>status: "upgraded" or "expired".</summary>
    [AutomaticRetry(Attempts = 3, DelaysInSeconds = [60, 300, 1800])]
    public async Task SendStatusAsync(Guid tenantId, string status, CancellationToken ct)
    {
        var tenant = await LoadAsync(tenantId, ct);
        if (tenant is null) return;
        await client.UpdateContactAsync(tenant.Email!, new() { ["TRIAL_STATUS"] = status }, ct);
    }

    private async Task<Tenant?> LoadAsync(Guid tenantId, CancellationToken ct)
    {
        var opt = options.Value;
        if (!opt.IsConfigured)
        {
            logger.LogInformation("Brevo not configured (Brevo:ApiKey / Brevo:TrialListId); skipped tenant {TenantId}.", tenantId);
            return null;
        }
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var tenant = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tenantId, ct);
        if (tenant is null || opt.ShouldSkip(tenant.Email))
        {
            logger.LogInformation("Brevo skipped tenant {TenantId} (missing, no email or internal domain).", tenantId);
            return null;
        }
        return tenant;
    }
}

/// <summary>Queues Brevo jobs without ever failing the caller (signup / billing).</summary>
public sealed class BrevoQueue(IServiceProvider services, IOptions<BrevoOptions> options, ILogger<BrevoQueue> logger)
{
    public void Signup(Guid tenantId) =>
        Enqueue(tenantId, c => c.Enqueue<BrevoSyncJobs>(j => j.SendSignupAsync(tenantId, CancellationToken.None)));

    public void Status(Guid tenantId, string status) =>
        Enqueue(tenantId, c => c.Enqueue<BrevoSyncJobs>(j => j.SendStatusAsync(tenantId, status, CancellationToken.None)));

    private void Enqueue(Guid tenantId, Action<IBackgroundJobClient> enqueue)
    {
        if (!options.Value.IsConfigured) return;
        try
        {
            var client = services.GetService<IBackgroundJobClient>();
            if (client is null)
            {
                logger.LogWarning("Hangfire not available; Brevo sync for tenant {TenantId} not queued.", tenantId);
                return;
            }
            enqueue(client);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Could not queue Brevo sync for tenant {TenantId}.", tenantId);
        }
    }
}

/// <summary>Trial / paid / expired changes on catalog.Tenants, each followed by a Brevo update.</summary>
public sealed class TenantSubscriptionService(
    IDbContextFactory<CatalogDbContext> catalogFactory,
    BrevoQueue brevo,
    SaaSApp.Api.Services.Sandbox.SandboxService sandbox,
    ILogger<TenantSubscriptionService> logger)
{
    /// <summary>Marks the tenant paid. Returns false if the tenant does not exist. Call from billing / webhooks.</summary>
    public async Task<bool> MarkPaidAsync(Guid tenantId, CancellationToken ct)
    {
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var tenant = await db.Tenants.FirstOrDefaultAsync(t => t.Id == tenantId, ct);
        if (tenant is null) return false;
        if (tenant.SubscriptionStatus == TenantSubscriptionStatus.Paid) return true;

        tenant.SubscriptionStatus = TenantSubscriptionStatus.Paid;
        tenant.UpgradedAtUtc = DateTime.UtcNow;
        tenant.ModifiedAtUtc = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        brevo.Status(tenantId, "upgraded");
        return true;
    }

    /// <summary>Daily job: trials past TrialEndsAtUtc become expired.</summary>
    public async Task ExpireTrialsAsync(CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        await using var db = await catalogFactory.CreateDbContextAsync(ct);
        var due = await db.Tenants
            .Where(t => t.SubscriptionStatus == TenantSubscriptionStatus.Trial && t.TrialEndsAtUtc != null && t.TrialEndsAtUtc < now)
            .ToListAsync(ct);
        foreach (var t in due)
        {
            t.SubscriptionStatus = TenantSubscriptionStatus.Expired;
            t.ModifiedAtUtc = now;
            sandbox.Lock(t, now); // trial App: view only until Upgrade + delete date
        }
        await db.SaveChangesAsync(ct);
        // Brevo knows only Apps: a sign-up sandbox has no Brevo contact until it goes live.
        foreach (var t in due.Where(t => t.Environment == TenantEnvironment.Live)) brevo.Status(t.Id, "expired");
        if (due.Count > 0) logger.LogInformation("Expired {Count} trial tenant(s).", due.Count);
    }
}
