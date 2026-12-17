using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using SaaSApp.Catalog;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;
using SaaSApp.SharedKernel.Text;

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

        // Text copied from Word, PDFs or chat apps can carry invisible characters; drop them so a pasted and a typed address match.
        var normalizedEmail = EmailText.Clean(email).ToLowerInvariant();
        if (normalizedEmail.Length == 0)
            return BadRequest(new { error = "Email is required." });

        try
        {
            await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
            // The sign-in box also takes a username: memberships whose user has that username count as well.
            var byLoginName = await UserTenantLoginNames.FindMembershipIdsAsync(context, email, cancellationToken);
            var rows = await (
                    from ut in context.UserTenants.AsNoTracking()
                    join t in context.Tenants.AsNoTracking() on ut.TenantId equals t.Id
                    where t.IsActive && (ut.Email.ToLower() == normalizedEmail || byLoginName.Contains(ut.Id))
                    orderby t.Name
                    select new { t.Id, t.Name, ut.Role, t.Environment, t.PairedTenantId })
                .ToListAsync(cancellationToken);

            // External users (share / sign-request recipients) only open what was shared with them; that is not a
            // workspace to pick at sign-in. Leave those out when the person belongs to any workspace as a real user.
            // Someone who is only an external user anywhere keeps them, so their sign-in still works.
            rows = WithoutExternalUsers(rows, r => r.Role);

            // A sandbox is opened from inside its App (the App ⇄ Sandbox switcher), so it is not a separate account
            // to pick at sign-in. It is listed only when the person has no access to its App.
            var ids = rows.Select(r => r.Id).ToHashSet();
            var items = rows
                .Where(r => r.Environment != TenantEnvironment.Sandbox || r.PairedTenantId is not { } app || !ids.Contains(app))
                // One entry per tenant: several membership rows for the same email in one tenant must not list it repeatedly.
                .GroupBy(r => r.Id)
                .Select(g => g.OrderBy(r => string.Equals(r.Role, "Admin", StringComparison.OrdinalIgnoreCase) ? 0 : 1).First())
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

    /// <summary>
    /// The memberships to list at sign-in: external-user ones are dropped when there is any other membership.
    /// </summary>
    internal static List<T> WithoutExternalUsers<T>(List<T> rows, Func<T, string?> role) =>
        rows.Any(r => !IsExternalUser(role(r)))
            ? rows.Where(r => !IsExternalUser(role(r))).ToList()
            : rows;

    private static bool IsExternalUser(string? role) =>
        string.Equals(role?.Trim(), SaaSApp.Users.Domain.Entities.User.RoleExternalUser, StringComparison.OrdinalIgnoreCase);

    // GET /api/auth/emails was removed: it listed every user's email (for one tenant, or all
    // tenants) without sign-in. Its only caller was the external V6 Playground's account picker.
}

public record TenantLookupResponse(
    IReadOnlyList<TenantLookupItem> Tenants,
    bool RequiresOrgSelection = false);

public record TenantLookupItem(Guid TenantId, string Name, string Role);
