using Microsoft.EntityFrameworkCore;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Domain.Entities;

namespace SaaSApp.Users.Infrastructure.Persistence;

public sealed class RoleActionRepository : IRoleActionRepository
{
    private readonly UsersDbContext _context;

    public RoleActionRepository(UsersDbContext context) => _context = context;

    public async Task<IReadOnlyDictionary<string, IReadOnlyList<string>>> GetForRoleAsync(
        Guid roleId, CancellationToken cancellationToken = default)
    {
        var rows = await _context.RoleCategoryActions
            .AsNoTracking()
            .Where(a => a.RoleId == roleId)
            .Select(a => new { a.CategoryKey, a.Action })
            .ToListAsync(cancellationToken);

        return rows
            .GroupBy(r => r.CategoryKey, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(
                g => g.Key,
                g => (IReadOnlyList<string>)g.Select(r => r.Action).OrderBy(a => a, StringComparer.Ordinal).ToList(),
                StringComparer.OrdinalIgnoreCase);
    }

    public async Task ReplaceAsync(
        Guid tenantId, Guid roleId, string categoryKey, IReadOnlyList<string> actions, CancellationToken cancellationToken = default)
    {
        var key = categoryKey.Trim().ToLowerInvariant();
        var existing = await _context.RoleCategoryActions
            .Where(a => a.RoleId == roleId && a.CategoryKey == key)
            .ToListAsync(cancellationToken);

        var wanted = new HashSet<string>(actions.Select(a => a.Trim().ToLowerInvariant()), StringComparer.Ordinal);
        foreach (var row in existing.Where(r => !wanted.Contains(r.Action)))
            _context.RoleCategoryActions.Remove(row);

        var have = existing.Select(r => r.Action).ToHashSet(StringComparer.Ordinal);
        foreach (var action in wanted.Where(a => !have.Contains(a)))
            await _context.RoleCategoryActions.AddAsync(RoleCategoryAction.Create(tenantId, roleId, key, action), cancellationToken);
    }

    public async Task RemoveCategoryAsync(Guid roleId, string categoryKey, CancellationToken cancellationToken = default)
    {
        var key = categoryKey.Trim().ToLowerInvariant();
        var rows = await _context.RoleCategoryActions
            .Where(a => a.RoleId == roleId && a.CategoryKey == key)
            .ToListAsync(cancellationToken);
        _context.RoleCategoryActions.RemoveRange(rows);
    }

    public Task RecordInitialGrantAsync(Guid roleId, CancellationToken cancellationToken = default) =>
        BuiltinRoleProvisioning.RecordAgentBuilderGrantAsync(_context, roleId, cancellationToken);

    public async Task<IReadOnlySet<string>> GetEffectiveAsync(
        Guid userId, string categoryKey, CancellationToken cancellationToken = default)
    {
        var key = categoryKey.Trim().ToLowerInvariant();

        var userRoleName = await _context.Users
            .AsNoTracking()
            .Where(u => u.Id == userId)
            .Select(u => u.Role)
            .FirstOrDefaultAsync(cancellationToken);

        var assignedRoleIds = _context.UserRoles
            .AsNoTracking()
            .Where(ur => ur.UserId == userId)
            .Select(ur => ur.RoleId);

        // Users.Role may be one role name or several, comma-separated (same rule as IRoleRepository.ListPermissionKeysForUserAsync).
        var roleNames = (userRoleName ?? string.Empty)
            .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();

        var roleIds = await _context.Roles
            .AsNoTracking()
            .Where(r => assignedRoleIds.Contains(r.Id) || roleNames.Contains(r.Name))
            .Select(r => r.Id)
            .ToListAsync(cancellationToken);

        if (roleIds.Count == 0)
            return new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        // The role must hold the category itself (switch on) AND list the action; switching the category off denies everything.
        var holders = await _context.RolePermissions
            .AsNoTracking()
            .Where(p => roleIds.Contains(p.RoleId) && p.PermissionKey.ToLower() == key)
            .Select(p => p.RoleId)
            .ToListAsync(cancellationToken);

        var actions = await _context.RoleCategoryActions
            .AsNoTracking()
            .Where(a => holders.Contains(a.RoleId) && a.CategoryKey == key)
            .Select(a => a.Action)
            .Distinct()
            .ToListAsync(cancellationToken);

        return new HashSet<string>(actions, StringComparer.OrdinalIgnoreCase);
    }
}
