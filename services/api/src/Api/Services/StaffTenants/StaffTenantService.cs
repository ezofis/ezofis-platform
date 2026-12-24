using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Services.Sandbox;
using SaaSApp.Api.Services.TenantDeletion;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;
using SaaSApp.Security;

namespace SaaSApp.Api.Services.StaffTenants;

/// <summary>One row of the staff console "Tenants" list.</summary>
public sealed record StaffTenantRow(
    Guid Id, string Name, string? Owner, string Environment, string Subscription, bool Active,
    DateTime CreatedAtUtc, int Users, bool Protected);

public sealed record StaffTenantPage(IReadOnlyList<StaffTenantRow> Items, int Total, int Page, int PageSize);

public sealed class StaffTenantException(string message, int status = 400) : Exception(message)
{
    public int Status { get; } = status;
}

/// <summary>What staff type on "New tenant". The password is the owner's first password; it is hashed on creation and never returned.</summary>
public sealed record CreateStaffTenantRequest(
    string? Name, string? OwnerEmail, string? FirstName, string? LastName, string? Password, int? LicenseType, bool CreateSandbox);

/// <summary>The new tenant. <c>SandboxNote</c> says what happened to the optional sandbox (null when none was asked for).</summary>
public sealed record StaffTenantCreated(Guid Id, string Name, string Environment, string Owner, bool SandboxStarted, string? SandboxNote);

/// <summary>
/// Staff console → Tenants: every customer tenant with filters, and Suspend / Resume. Suspending turns the catalog
/// <c>IsActive</c> flag off, which the tenant resolver already honours, so nobody can sign in or call the API for that
/// tenant until it is resumed. Nothing is deleted. The tenants the staff "Delete tenant" tool protects are protected here too.
/// </summary>
public sealed class StaffTenantService(
    IDbContextFactory<CatalogDbContext> dbFactory,
    IOptions<TenantDeletionOptions> options,
    IOptions<PlatformStaffOptions> staffOptions,
    ITenantSignupService signup,
    SandboxService sandbox,
    ILogger<StaffTenantService> logger)
{
    public const int MinPasswordLength = 8;
    public const int MaxPasswordLength = 128;

    /// <summary>
    /// Creates a customer tenant the same way the public sign-up does (its own database, the owner as its Admin, the trial),
    /// with the password staff typed. Optionally also starts the linked sandbox. Throws <see cref="StaffTenantException"/> for
    /// anything staff can fix (a missing name, a weak password, a tenant the owner already has).
    /// </summary>
    public async Task<StaffTenantCreated> CreateAsync(CreateStaffTenantRequest request, string actor, CancellationToken ct)
    {
        var name = (request.Name ?? string.Empty).Trim();
        var email = (request.OwnerEmail ?? string.Empty).Trim().ToLowerInvariant();
        var password = (request.Password ?? string.Empty).Trim();
        if (name.Length is 0 or > 120)
            throw new StaffTenantException("Enter a tenant name (up to 120 characters).");
        if (!ValidEmail(email))
            throw new StaffTenantException("Enter a valid owner email.");
        if (password.Length < MinPasswordLength || password.Length > MaxPasswordLength)
            throw new StaffTenantException($"The password must be {MinPasswordLength} to {MaxPasswordLength} characters.");
        if (request.LicenseType is < 1 or > 3)
            throw new StaffTenantException("Choose DMS, Workflow or both.");

        await using (var db = await dbFactory.CreateDbContextAsync(ct))
        {
            var lowerName = name.ToLowerInvariant();
            if (await db.Tenants.AnyAsync(t => t.Email != null && t.Email.ToLower() == email && t.Name.ToLower() == lowerName, ct))
                throw new StaffTenantException("This owner already has a tenant with this name.", StatusCodes.Status409Conflict);
        }

        TenantSignupResult created;
        try
        {
            created = await signup.SignupAsync(
                new TenantSignupRequest(
                    null, name, name, email, password, "EZOFIS", request.LicenseType ?? 3,
                    Clean(request.FirstName), Clean(request.LastName), null, "staff-console", null, null),
                ct);
        }
        catch (ArgumentException ex)
        {
            throw new StaffTenantException(ex.Message);
        }
        catch (InvalidOperationException ex)
        {
            logger.LogWarning(ex, "Staff {Actor} could not create tenant {Name}.", actor, name);
            throw new StaffTenantException("The tenant could not be created: " + ex.Message, StatusCodes.Status409Conflict);
        }
        logger.LogWarning("Staff {Actor} created tenant {TenantId} ({Name}) for {Owner}.", actor, created.TenantId, created.Name, email);

        var environment = TenantEnvironment.Live;
        bool started = false;
        string? note = null;
        if (request.CreateSandbox)
        {
            var (job, error) = await sandbox.StartCreateSandboxAsync(created.TenantId, actor, ct);
            started = job is not null;
            note = started ? "The sandbox is being created. It appears in the list when it is ready." : error;
        }
        return new StaffTenantCreated(created.TenantId, created.Name, environment, email, started, note);
    }

    private static string? Clean(string? v) => string.IsNullOrWhiteSpace(v) ? null : v.Trim()[..Math.Min(v.Trim().Length, 128)];

    private static bool ValidEmail(string email) =>
        email.Length is > 3 and <= 256 && System.Text.RegularExpressions.Regex.IsMatch(email, @"^[^@\s]+@[^@\s]+\.[^@\s]+$");

    /// <summary>The status filter values: whether the tenant is switched on, or its subscription.</summary>
    public static readonly IReadOnlyList<string> Statuses =
        ["active", "suspended", TenantSubscriptionStatus.Trial, TenantSubscriptionStatus.Paid, TenantSubscriptionStatus.Expired];

    public async Task<StaffTenantPage> ListAsync(
        string? search, string? environment, string? status, int? page, int? pageSize, CancellationToken ct)
    {
        var size = Math.Clamp(pageSize ?? 20, 1, 100);
        var pageNo = Math.Max(page ?? 1, 1);
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var q = db.Tenants.AsNoTracking().AsQueryable();

        var s = (search ?? string.Empty).Trim();
        if (s.Length > 0)
        {
            if (Guid.TryParse(s, out var id))
                q = q.Where(t => t.Id == id);
            else
            {
                var like = "%" + s.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
                q = q.Where(t => EF.Functions.ILike(t.Name, like) || (t.Email != null && EF.Functions.ILike(t.Email, like)));
            }
        }

        var env = (environment ?? string.Empty).Trim().ToLowerInvariant();
        if (env is TenantEnvironment.Live or TenantEnvironment.Sandbox)
            q = q.Where(t => t.Environment == env);

        switch ((status ?? string.Empty).Trim().ToLowerInvariant())
        {
            case "active": q = q.Where(t => t.IsActive); break;
            case "suspended": q = q.Where(t => !t.IsActive); break;
            case TenantSubscriptionStatus.Trial: q = q.Where(t => t.SubscriptionStatus == TenantSubscriptionStatus.Trial); break;
            case TenantSubscriptionStatus.Paid: q = q.Where(t => t.SubscriptionStatus == TenantSubscriptionStatus.Paid); break;
            case TenantSubscriptionStatus.Expired: q = q.Where(t => t.SubscriptionStatus == TenantSubscriptionStatus.Expired); break;
        }

        var total = await q.CountAsync(ct);
        var rows = await q
            .OrderByDescending(t => t.CreatedAtUtc)
            .ThenBy(t => t.Id)
            .Skip((pageNo - 1) * size)
            .Take(size)
            .Select(t => new { t.Id, t.Name, t.Email, t.Environment, t.SubscriptionStatus, t.IsActive, t.CreatedAtUtc })
            .ToListAsync(ct);

        var ids = rows.Select(r => r.Id).ToList();
        var users = await db.UserTenants.AsNoTracking()
            .Where(u => ids.Contains(u.TenantId))
            .GroupBy(u => u.TenantId)
            .Select(g => new { g.Key, Count = g.Count() })
            .ToDictionaryAsync(g => g.Key, g => g.Count, ct);

        var protectedIds = ProtectedIds();
        var protectedEmails = ProtectedEmails();
        var items = rows.Select(r => new StaffTenantRow(
            r.Id, r.Name, r.Email, r.Environment, r.SubscriptionStatus, r.IsActive, r.CreatedAtUtc,
            users.GetValueOrDefault(r.Id), IsProtected(r.Id, r.Email, protectedIds, protectedEmails))).ToList();
        return new StaffTenantPage(items, total, pageNo, size);
    }

    /// <summary>Switches a tenant off (<paramref name="active"/> false) or back on. Protected tenants and the caller's own tenant are refused.</summary>
    public async Task<StaffTenantRow> SetActiveAsync(
        Guid tenantId, bool active, Guid? callerTenantId, string actor, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var tenant = await db.Tenants.FirstOrDefaultAsync(t => t.Id == tenantId, ct)
            ?? throw new StaffTenantException("Tenant not found.", StatusCodes.Status404NotFound);

        if (!active)
        {
            if (IsProtected(tenant.Id, tenant.Email, ProtectedIds(), ProtectedEmails()))
                throw new StaffTenantException("This tenant is protected and cannot be suspended.", StatusCodes.Status409Conflict);
            if (callerTenantId == tenant.Id)
                throw new StaffTenantException("You cannot suspend the tenant you are signed in to.", StatusCodes.Status409Conflict);
        }

        if (tenant.IsActive != active)
        {
            tenant.IsActive = active;
            tenant.ModifiedAtUtc = DateTime.UtcNow;
            await db.SaveChangesAsync(ct);
            logger.LogWarning("Staff {Actor} {Action} tenant {TenantId} ({Name}).", actor, active ? "resumed" : "suspended", tenant.Id, tenant.Name);
        }

        var users = await db.UserTenants.AsNoTracking().CountAsync(u => u.TenantId == tenantId, ct);
        return new StaffTenantRow(
            tenant.Id, tenant.Name, tenant.Email, tenant.Environment, tenant.SubscriptionStatus, tenant.IsActive,
            tenant.CreatedAtUtc, users, IsProtected(tenant.Id, tenant.Email, ProtectedIds(), ProtectedEmails()));
    }

    public static bool IsProtected(Guid id, string? email, HashSet<Guid> protectedIds, HashSet<string> protectedEmails) =>
        protectedIds.Contains(id) || (email != null && protectedEmails.Contains(email.Trim()));

    private HashSet<Guid> ProtectedIds()
    {
        var ids = new HashSet<Guid> { TenantDeletionOptions.EzofisAdminTenantId };
        foreach (var raw in options.Value.ProtectedTenantIds.Concat(staffOptions.Value.TenantIds))
            if (Guid.TryParse(raw?.Trim(), out var id)) ids.Add(id);
        return ids;
    }

    private HashSet<string> ProtectedEmails()
    {
        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { TenantDeletionOptions.EzofisAdminEmail };
        foreach (var e in options.Value.ProtectedEmails)
            if (!string.IsNullOrWhiteSpace(e)) set.Add(e.Trim());
        return set;
    }
}
