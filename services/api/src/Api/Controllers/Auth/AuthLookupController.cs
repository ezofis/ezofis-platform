using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Controllers.Auth;

/// <summary>Unauthenticated auth lookups. Use on login page to show org picker before password.</summary>
[ApiController]
[Route("api/auth")]
[AllowAnonymous]
public sealed class AuthLookupController : ControllerBase
{
    private readonly IDbContextFactory<CatalogDbContext> _catalogFactory;

    public AuthLookupController(IDbContextFactory<CatalogDbContext> catalogFactory)
    {
        _catalogFactory = catalogFactory;
    }

    /// <summary>
    /// Returns organizations (tenants) for an email. Call this on the login page after user enters email.
    /// </summary>
    [HttpGet("tenants")]
    [ProducesResponseType(typeof(TenantLookupResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> GetTenantsByEmail([FromQuery] string? email, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(email))
            return BadRequest(new { error = "Email is required." });

        // Postgres text cannot hold a NUL character: the query failed with 22021 and returned a 500.
        if (email.Contains('\0'))
            return BadRequest(new { error = "Email is invalid." });

        var normalizedEmail = email.Trim().ToLowerInvariant();

        try
        {
            await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
            var rows = await (
                    from ut in context.UserTenants.AsNoTracking()
                    join t in context.Tenants.AsNoTracking() on ut.TenantId equals t.Id
                    where t.IsActive && ut.Email.ToLower() == normalizedEmail
                    orderby t.Name
                    select new { t.Id, t.Name, ut.Role, t.Environment, t.PairedTenantId })
                .ToListAsync(cancellationToken);

            // A sandbox is opened from inside its App (the App ⇄ Sandbox switcher), so it is not a separate account
            // to pick at sign-in. It is listed only when the person has no access to its App.
            var ids = rows.Select(r => r.Id).ToHashSet();
            var items = rows
                .Where(r => r.Environment != TenantEnvironment.Sandbox || r.PairedTenantId is not { } app || !ids.Contains(app))
                .Select(r => new TenantLookupItem(r.Id, r.Name, r.Role))
                .ToList();

            return Ok(new TenantLookupResponse(
                items,
                RequiresOrgSelection: items.Count > 1));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            return Ok(new TenantLookupResponse(Array.Empty<TenantLookupItem>(), RequiresOrgSelection: false));
        }
    }

    // GET /api/auth/emails was removed: it listed every user's email (for one tenant, or all
    // tenants) without sign-in. Its only caller was the external V6 Playground's account picker.
}

public record TenantLookupResponse(
    IReadOnlyList<TenantLookupItem> Tenants,
    bool RequiresOrgSelection = false);

public record TenantLookupItem(Guid TenantId, string Name, string Role);
