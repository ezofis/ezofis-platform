using Npgsql;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Controllers;

/// <summary>Organizations (tenants) for the current user. Use after login for org picker.</summary>
[ApiController]
[Route("api/[controller]")]
[Authorize]
public sealed class MeController : ControllerBase
{
    private readonly IDbContextFactory<CatalogDbContext> _catalogFactory;

    public MeController(IDbContextFactory<CatalogDbContext> catalogFactory) =>
        _catalogFactory = catalogFactory;

    /// <summary>
    /// Returns the list of organizations (tenants) the current user can access. Same user can be in multiple tenants.
    /// Client: after login, call this; if multiple, show picker and send selected tenant in X-Tenant-Id header for subsequent requests.
    /// </summary>
    [HttpGet("tenants")]
    [ProducesResponseType(typeof(MyTenantsResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> GetMyTenants(CancellationToken cancellationToken)
    {
        var email = GetCurrentUserEmail();
        if (string.IsNullOrEmpty(email))
            return Unauthorized();

        try
        {
            await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
            var items = await context.UserTenants
                .AsNoTracking()
                .Where(ut => ut.Email.ToLower() == email.ToLower())
                .Join(
                    context.Tenants.Where(t => t.IsActive),
                    ut => ut.TenantId,
                    t => t.Id,
                    (ut, t) => new MyTenantItem(t.Id, t.Name, ut.Role))
                .ToListAsync(cancellationToken);

            return Ok(new MyTenantsResponse(items));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            return Ok(new MyTenantsResponse(Array.Empty<MyTenantItem>()));
        }
    }

    /// <summary>
    /// Whether the current user is only a share guest: every tenant they belong to was joined through a share
    /// (External role, or the membership was created by a share sent to their email). A colleague who was already
    /// in the tenant, or someone with an organization of their own, is not. The web app shows Sign up on shared-link
    /// pages when this is true.
    /// </summary>
    [HttpGet("share-guest")]
    [ProducesResponseType(typeof(ShareGuestStatusResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> GetShareGuestStatus(CancellationToken cancellationToken)
    {
        var email = GetCurrentUserEmail()?.ToLowerInvariant();
        if (string.IsNullOrEmpty(email))
            return Unauthorized();

        try
        {
            await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
            var memberships = await context.UserTenants
                .AsNoTracking()
                .Where(ut => ut.Email.ToLower() == email)
                .Select(ut => new { ut.TenantId, ut.Role, ut.CreatedAtUtc })
                .ToListAsync(cancellationToken);

            if (memberships.Count == 0)
                return Ok(new ShareGuestStatusResponse(true));

            var firstShareByTenant = await context.RepositoryItemShares
                .AsNoTracking()
                .Where(s => s.RecipientEmail.ToLower() == email)
                .GroupBy(s => s.SourceTenantId)
                .Select(g => new { TenantId = g.Key, FirstAt = g.Min(s => s.CreatedAtUtc) })
                .ToDictionaryAsync(x => x.TenantId, x => x.FirstAt, cancellationToken);

            var isExternal = memberships.All(m =>
                string.Equals(m.Role, "ExternalUser", StringComparison.OrdinalIgnoreCase)
                || (firstShareByTenant.TryGetValue(m.TenantId, out var firstShareAt)
                    && firstShareAt >= m.CreatedAtUtc.AddMinutes(-1)
                    && firstShareAt <= m.CreatedAtUtc.Add(ShareProvisionWindow)));

            return Ok(new ShareGuestStatusResponse(isExternal));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            return Ok(new ShareGuestStatusResponse(false));
        }
    }

    /// <summary>A share creates the guest's membership and then the share row in the same request.</summary>
    private static readonly TimeSpan ShareProvisionWindow = TimeSpan.FromMinutes(2);

    private string? GetCurrentUserEmail()
    {
        var user = HttpContext.User;
        var email = user.FindFirst("email")?.Value
            ?? user.FindFirst("preferred_username")?.Value
            ?? user.FindFirst("http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress")?.Value;
        return email?.Trim();
    }
}

/// <summary>List of organizations the current user can access.</summary>
public record MyTenantsResponse(IReadOnlyList<MyTenantItem> Tenants);

/// <summary>True when the user only belongs to tenants through shares (no organization of their own).</summary>
public record ShareGuestStatusResponse(bool IsExternal);

/// <summary>Organization (tenant) with user's role in it.</summary>
public record MyTenantItem(Guid TenantId, string Name, string Role);
