namespace SaaSApp.Users.Domain;

/// <summary>
/// Which permission categories carry the action dimension (view/create/edit/delete/approve/export/manage) on top of the
/// plain category switch. Today only Agent Builder. Adding a category here is the only code change needed to give another
/// category actions; what each role may do is role data.
/// </summary>
public static class PermissionCategoryActionCatalog
{
    public const string AgentBuilderKey = "agent-builder";

    private static readonly HashSet<string> CategoriesWithActions = new(StringComparer.OrdinalIgnoreCase)
    {
        AgentBuilderKey,
    };

    public static bool SupportsActions(string? categoryKey) =>
        !string.IsNullOrWhiteSpace(categoryKey) && CategoriesWithActions.Contains(categoryKey.Trim());

    public static IReadOnlyList<string> AllActionKeys { get; } =
        PermissionActions.AllActions.Select(a => a.Key).ToList();

    /// <summary>Normalised (trimmed, lower-case, distinct, in catalogue order) action keys, or the first invalid value.</summary>
    public static (IReadOnlyList<string> Actions, string? InvalidAction) Normalize(IEnumerable<string>? actions)
    {
        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var raw in actions ?? [])
        {
            if (!PermissionActions.IsValid(raw))
                return ([], raw);
            set.Add(raw.Trim());
        }

        return (AllActionKeys.Where(set.Contains).ToList(), null);
    }
}
