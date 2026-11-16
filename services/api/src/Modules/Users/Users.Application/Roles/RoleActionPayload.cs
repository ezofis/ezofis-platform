using SaaSApp.Users.Domain;

namespace SaaSApp.Users.Application.Roles;

/// <summary>Validation of the <c>actions</c> part of a role create/update payload: <c>{"agent-builder": ["view","edit"]}</c>.</summary>
public static class RoleActionPayload
{
    /// <summary>
    /// Checks every category in the payload takes actions, every action is one of <see cref="PermissionActions"/>, and the role
    /// holds the category. Returns the normalised map (lower-case keys, catalogue-ordered distinct actions).
    /// </summary>
    public static (IReadOnlyDictionary<string, IReadOnlyList<string>> Actions, string? Error) Validate(
        IReadOnlyDictionary<string, IReadOnlyList<string>>? raw,
        IReadOnlyCollection<string> grantedCategoryKeys)
    {
        var result = new Dictionary<string, IReadOnlyList<string>>(StringComparer.OrdinalIgnoreCase);
        if (raw == null)
            return (result, null);

        var granted = new HashSet<string>(grantedCategoryKeys, StringComparer.OrdinalIgnoreCase);
        foreach (var (rawKey, rawActions) in raw)
        {
            var key = (rawKey ?? string.Empty).Trim().ToLowerInvariant();
            if (!PermissionCategoryActionCatalog.SupportsActions(key))
                return (result, $"Category '{rawKey}' does not take actions.");
            if (!granted.Contains(key))
                return (result, $"Actions were sent for '{key}' but the role does not hold that permission category.");

            var (actions, invalid) = PermissionCategoryActionCatalog.Normalize(rawActions);
            if (invalid != null)
                return (result, $"Unknown action '{invalid}'. Use: {string.Join(", ", PermissionCategoryActionCatalog.AllActionKeys)}.");

            result[key] = actions;
        }

        return (result, null);
    }
}
