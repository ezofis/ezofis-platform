using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.OAuth;

/// <summary>One organization the consent page can connect to: the signed-in one, or its paired App or Sandbox.</summary>
/// <param name="Connection">The organization database, pooled like other tenant connections.</param>
public sealed record OAuthEnvironment(Guid TenantId, string Name, string Environment, string Connection);

/// <summary>
/// Where a connection may go. Only the organization of the sign-in and its paired App or Sandbox, and the paired one only
/// when the same person belongs to it and it is active. Never any other organization.
/// </summary>
public interface IOAuthEnvironments
{
    /// <summary>The paired App or Sandbox the person may connect to instead, or null.</summary>
    Task<OAuthEnvironment?> PairedAsync(Guid tenantId, string email, CancellationToken ct);
}

public sealed class OAuthEnvironments(IDbContextFactory<CatalogDbContext> catalog) : IOAuthEnvironments
{
    public async Task<OAuthEnvironment?> PairedAsync(Guid tenantId, string email, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(email))
            return null;
        await using var db = await catalog.CreateDbContextAsync(ct);
        var own = await db.Tenants.AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => new { t.PairedTenantId })
            .FirstOrDefaultAsync(ct);
        if (own is null)
            return null;

        // The pair is stored on both rows; older rows may have it on one side only.
        var pairedId = own.PairedTenantId
            ?? await db.Tenants.AsNoTracking().Where(t => t.PairedTenantId == tenantId).Select(t => (Guid?)t.Id).FirstOrDefaultAsync(ct);
        if (pairedId is not { } id || id == tenantId)
            return null;

        var paired = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == id && t.IsActive, ct);
        if (paired is null || string.IsNullOrWhiteSpace(paired.ConnectionString))
            return null;
        var lower = email.Trim().ToLower();
        if (!await db.UserTenants.AsNoTracking().AnyAsync(u => u.TenantId == id && u.Email.ToLower() == lower, ct))
            return null;

        var environment = paired.Environment == TenantEnvironment.Sandbox ? TenantEnvironment.Sandbox : TenantEnvironment.Live;
        return new OAuthEnvironment(paired.Id, paired.Name, environment, TenantConnectionPool.Apply(paired.ConnectionString));
    }
}
