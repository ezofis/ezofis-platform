using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Domain.Entities;

namespace SaaSApp.Users.Infrastructure.Persistence;

public sealed class UserRepository : IUserRepository
{
    private readonly IServiceProvider _services;
    private UsersDbContext? _context;

    /// <summary>
    /// UsersDbContext requires the request tenant connection. Share and sign OTP routes are anonymous
    /// and only need this repository for login, so resolve the context on first use.
    /// </summary>
    public UserRepository(IServiceProvider services)
    {
        _services = services;
    }

    private UsersDbContext Context => _context ??= _services.GetRequiredService<UsersDbContext>();

    public async Task AddAsync(User user, CancellationToken cancellationToken = default)
    {
        await Context.Users.AddAsync(user, cancellationToken);
    }

    public async Task<User?> GetByIdAsync(Guid id, CancellationToken cancellationToken = default)
    {
        return await Context.Users
            .AsNoTracking()
            .FirstOrDefaultAsync(u => u.Id == id, cancellationToken);
    }

    public async Task<IReadOnlyList<User>> GetByIdsAsync(IReadOnlyList<Guid> ids, CancellationToken cancellationToken = default)
    {
        if (ids.Count == 0)
            return [];

        return await Context.Users
            .AsNoTracking()
            .Where(u => ids.Contains(u.Id))
            .ToListAsync(cancellationToken);
    }

    public async Task<User?> GetByEmailAsync(string email, CancellationToken cancellationToken = default)
    {
        // Pasted text may carry invisible characters (word joiner, zero-width space); drop them so the typed and pasted address match.
        var normalized = SaaSApp.SharedKernel.Text.EmailText.Clean(email).ToLower();
        if (normalized.Length == 0) return null;
        // Email addresses are not case sensitive: Microsoft returns "Raja@example.com" for an account stored as "raja@example.com".
        return await Context.Users
            .AsNoTracking()
            .FirstOrDefaultAsync(u => u.Email.ToLower() == normalized, cancellationToken);
    }

    public async Task<User?> GetByLoginNameAsync(string loginName, CancellationToken cancellationToken = default)
    {
        var normalized = SaaSApp.SharedKernel.Text.EmailText.Clean(loginName).ToLower();
        if (normalized.Length == 0) return null;
        var matches = await Context.Users
            .AsNoTracking()
            .Where(u => u.LoginName != null && u.LoginName.ToLower() == normalized)
            .Take(2)
            .ToListAsync(cancellationToken);
        return matches.Count == 1 ? matches[0] : null;
    }

    public async Task<bool> LoginNameInUseAsync(string loginName, Guid? exceptUserId, CancellationToken cancellationToken = default)
    {
        var normalized = SaaSApp.SharedKernel.Text.EmailText.Clean(loginName).ToLower();
        if (normalized.Length == 0) return false;
        return await Context.Users
            .AsNoTracking()
            .AnyAsync(
                u => u.LoginName != null && u.LoginName.ToLower() == normalized
                     && (exceptUserId == null || u.Id != exceptUserId),
                cancellationToken);
    }

    public async Task<User?> FindByEmailOrDisplayNameAsync(string emailOrDisplayName, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(emailOrDisplayName))
            return null;

        var value = emailOrDisplayName.Trim();
        var byEmail = await GetByEmailAsync(value, cancellationToken);
        if (byEmail != null)
            return byEmail;

        return await Context.Users
            .AsNoTracking()
            .FirstOrDefaultAsync(u => u.DisplayName.ToLower() == value.ToLower(), cancellationToken);
    }

    public async Task<IReadOnlyList<User>> ListAsync(CancellationToken cancellationToken = default)
    {
        return await Context.Users
            .AsNoTracking()
            .OrderBy(u => u.DisplayName)
            .ToListAsync(cancellationToken);
    }

    public async Task<int> CountExistingByIdsAsync(IReadOnlyList<Guid> ids, CancellationToken cancellationToken = default)
    {
        if (ids.Count == 0)
            return 0;

        return await Context.Users
            .AsNoTracking()
            .CountAsync(u => ids.Contains(u.Id), cancellationToken);
    }

    public async Task<IReadOnlyList<string>> RenameRoleForUsersAsync(
        string oldRoleName,
        string newRoleName,
        CancellationToken cancellationToken = default)
    {
        var oldNormalized = oldRoleName.Trim().ToLowerInvariant();
        var users = await Context.Users
            .Where(u => u.Role.ToLower() == oldNormalized)
            .ToListAsync(cancellationToken);

        foreach (var user in users)
            user.Update(role: newRoleName);

        return users.Select(u => u.Email).ToList();
    }

    public async Task<IReadOnlyList<(string Email, string Role)>> RemoveRoleNameFromUsersAsync(
        string roleName,
        CancellationToken cancellationToken = default)
    {
        var trimmed = roleName.Trim();
        if (trimmed.Length == 0)
            return [];

        // Broad filter; exact token match is applied in memory for comma-separated Role values.
        var candidates = await Context.Users
            .Where(u => u.Role.ToLower() == trimmed.ToLower() || u.Role.ToLower().Contains(trimmed.ToLower()))
            .ToListAsync(cancellationToken);

        var updated = new List<(string Email, string Role)>();
        foreach (var user in candidates)
        {
            var remaining = user.Role
                .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
                .Where(part => !string.Equals(part, trimmed, StringComparison.OrdinalIgnoreCase))
                .ToList();

            var originalParts = user.Role
                .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
                .ToList();

            if (remaining.Count == originalParts.Count)
                continue;

            var newRole = remaining.Count == 0 ? string.Empty : string.Join(",", remaining);
            user.Update(role: newRole);
            updated.Add((user.Email, newRole));
        }

        return updated;
    }

    public async Task<IReadOnlyList<string>> SetRoleNameForUsersAsync(
        IReadOnlyList<Guid> userIds,
        string roleName,
        CancellationToken cancellationToken = default)
    {
        var trimmed = roleName?.Trim() ?? string.Empty;
        if (trimmed.Length == 0 || userIds.Count == 0)
            return [];

        var ids = userIds.Distinct().ToList();
        var users = await Context.Users
            .Where(u => ids.Contains(u.Id))
            .ToListAsync(cancellationToken);

        var updated = new List<string>();
        foreach (var user in users)
        {
            if (string.Equals(user.Role, trimmed, StringComparison.OrdinalIgnoreCase))
                continue;

            user.Update(role: trimmed);
            updated.Add(user.Email);
        }

        return updated;
    }

    public async Task<IReadOnlyList<(string Email, string Role)>> RemoveRoleNameFromUserIdsAsync(
        IReadOnlyList<Guid> userIds,
        string roleName,
        CancellationToken cancellationToken = default)
    {
        var trimmed = roleName?.Trim() ?? string.Empty;
        if (trimmed.Length == 0 || userIds.Count == 0)
            return [];

        var ids = userIds.Distinct().ToList();
        var users = await Context.Users
            .Where(u => ids.Contains(u.Id))
            .ToListAsync(cancellationToken);

        var updated = new List<(string Email, string Role)>();
        foreach (var user in users)
        {
            var remaining = user.Role
                .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
                .Where(part => !string.Equals(part, trimmed, StringComparison.OrdinalIgnoreCase))
                .ToList();

            var originalParts = user.Role
                .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
                .ToList();

            if (remaining.Count == originalParts.Count)
                continue;

            var newRole = remaining.Count == 0 ? User.RoleBusinessUser : string.Join(",", remaining);
            user.Update(role: newRole);
            updated.Add((user.Email, newRole));
        }

        return updated;
    }

    public void Update(User user)
    {
        Context.Users.Update(user);
    }

    public void Delete(User user)
    {
        Context.Users.Remove(user);
    }
}
