namespace SaaSApp.Users.Application.Contracts;

/// <summary>Actions per role and category (users."RoleCategoryActions"), for categories that declare actions.</summary>
public interface IRoleActionRepository
{
    /// <summary>category key -> actions, for one role (only categories that have rows).</summary>
    Task<IReadOnlyDictionary<string, IReadOnlyList<string>>> GetForRoleAsync(Guid roleId, CancellationToken cancellationToken = default);

    /// <summary>Replace the actions of one role in one category (empty list = category granted with no action).</summary>
    Task ReplaceAsync(Guid tenantId, Guid roleId, string categoryKey, IReadOnlyList<string> actions, CancellationToken cancellationToken = default);

    /// <summary>Drop every action of a role in a category (the category was taken away).</summary>
    Task RemoveCategoryAsync(Guid roleId, string categoryKey, CancellationToken cancellationToken = default);

    /// <summary>
    /// Record that a role created from now on already had its one-time default grant considered, so the tenant ensure does
    /// not grant it again behind an admin's back.
    /// </summary>
    Task RecordInitialGrantAsync(Guid roleId, CancellationToken cancellationToken = default);

    /// <summary>
    /// The actions the user holds in <paramref name="categoryKey"/>: the union over the user's roles (UserRoles, plus the role
    /// names in Users.Role) that hold the category itself. Data only; no role name is special.
    /// </summary>
    Task<IReadOnlySet<string>> GetEffectiveAsync(Guid userId, string categoryKey, CancellationToken cancellationToken = default);
}
