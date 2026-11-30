using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog.Persistence;
using SaaSApp.MultiTenancy;
using SaaSApp.Users.Domain.Entities;
using SaaSApp.Users.Infrastructure.Persistence;

namespace SaaSApp.Api.Services.PasswordReset;

/// <summary>
/// Looks up an email across the active organisations in the catalog, then reads or changes the user row in each
/// organisation's own database. It works without a signed-in request, like the share-invite password setup.
/// </summary>
public sealed class PasswordResetDirectory : IPasswordResetDirectory
{
    private readonly IDbContextFactory<CatalogDbContext> _catalogFactory;
    private readonly ITenantConnectionStringResolver _connectionResolver;
    private readonly ILogger<PasswordResetDirectory> _logger;

    public PasswordResetDirectory(
        IDbContextFactory<CatalogDbContext> catalogFactory,
        ITenantConnectionStringResolver connectionResolver,
        ILogger<PasswordResetDirectory> logger)
    {
        _catalogFactory = catalogFactory;
        _connectionResolver = connectionResolver;
        _logger = logger;
    }

    public async Task<IReadOnlyList<ResetOrganisation>> FindAccountsAsync(string email, CancellationToken cancellationToken)
    {
        var normalized = email.Trim().ToLowerInvariant();

        List<ResetOrganisation> candidates;
        await using (var catalog = await _catalogFactory.CreateDbContextAsync(cancellationToken))
        {
            candidates = await (
                    from ut in catalog.UserTenants.AsNoTracking()
                    join t in catalog.Tenants.AsNoTracking() on ut.TenantId equals t.Id
                    where t.IsActive && ut.Email.ToLower() == normalized
                    orderby t.Name
                    select new ResetOrganisation(t.Id, t.Name))
                .Distinct()
                .ToListAsync(cancellationToken);
        }

        var accounts = new List<ResetOrganisation>();
        foreach (var organisation in candidates)
        {
            try
            {
                await using var users = await CreateUsersContextAsync(organisation.TenantId, cancellationToken);
                var user = await users.Users
                    .AsNoTracking()
                    .FirstOrDefaultAsync(u => u.Email.ToLower() == normalized && !u.IsDeleted, cancellationToken);

                if (user != null && IsPasswordAccount(user))
                    accounts.Add(organisation);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // One organisation's database being unreachable must not hide the others.
                _logger.LogError(ex, "Password reset: could not read an organisation's users.");
            }
        }

        return accounts;
    }

    public async Task<bool> SetPasswordAsync(Guid tenantId, string email, string newPassword, CancellationToken cancellationToken)
    {
        var normalized = email.Trim().ToLowerInvariant();
        await using var users = await CreateUsersContextAsync(tenantId, cancellationToken);
        var user = await users.Users
            .FirstOrDefaultAsync(u => u.Email.ToLower() == normalized && !u.IsDeleted, cancellationToken);

        if (user == null || !IsPasswordAccount(user))
            return false;

        user.SetPasswordHash(BCrypt.Net.BCrypt.HashPassword(newPassword));
        await users.SaveChangesAsync(cancellationToken);
        return true;
    }

    /// <summary>
    /// An account that signs in with an Ezofis password. Google and Microsoft accounts have no password to reset,
    /// the same test the sign-in service uses.
    /// </summary>
    internal static bool IsPasswordAccount(User user)
    {
        var loginType = user.LoginType?.Trim();
        var authStrategy = user.AuthStrategy?.Trim();

        var ezofisLogin = string.IsNullOrWhiteSpace(loginType)
            || loginType.Equals("EZOFIS", StringComparison.OrdinalIgnoreCase);
        var ezofisStrategy = string.IsNullOrWhiteSpace(authStrategy)
            || authStrategy.Equals(User.AuthStrategyEzofis, StringComparison.OrdinalIgnoreCase);

        return ezofisLogin && ezofisStrategy;
    }

    private async Task<UsersDbContext> CreateUsersContextAsync(Guid tenantId, CancellationToken cancellationToken)
    {
        var connectionString = await _connectionResolver.GetConnectionStringAsync(tenantId, cancellationToken);
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException("Tenant connection string not found.");

        var options = new DbContextOptionsBuilder<UsersDbContext>();
        options.UseNpgsql(connectionString, npgsql =>
        {
            npgsql.MigrationsHistoryTable("__EFMigrationsHistory", UsersDbContext.SchemaName);
            npgsql.EnableRetryOnFailure(5, TimeSpan.FromSeconds(30), null);
        });

        return new UsersDbContext(options.Options, new StaticTenantProvider(tenantId));
    }
}
