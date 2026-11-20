namespace SaaSApp.Workflow.Application.Forms;

/// <summary>
/// Per-form access roles for Master forms (wForm superUser / entryUser / viewUser lists).
/// The creator is always <see cref="Owner"/> and has the same rights as a coordinator.
/// </summary>
public static class FormAccessRoles
{
    public const string Owner = "owner";
    public const string Coordinator = "coordinator";
    public const string Editor = "editor";
    public const string Viewer = "viewer";
    public const string None = "none";
}

/// <summary>
/// The current user's access to one form. <see cref="Role"/> is null for non-Master forms,
/// which keep their existing (unrestricted) behaviour.
/// </summary>
public sealed record FormAccessResult(string FormId, string? Type, string? Role, bool HasAccessLists)
{
    public bool IsMaster => Role != null;

    /// <summary>Open the form builder and save / delete the form.</summary>
    public bool CanEditForm =>
        Role is null or FormAccessRoles.Owner or FormAccessRoles.Coordinator;

    /// <summary>
    /// Add, edit and delete entries. A Master form with no access lists configured keeps the
    /// old open behaviour for entry writes (e.g. request screens that save into a master).
    /// </summary>
    public bool CanAddEntries =>
        Role is null or FormAccessRoles.Owner or FormAccessRoles.Coordinator or FormAccessRoles.Editor
        || (Role == FormAccessRoles.None && !HasAccessLists);

    public bool CanViewEntries =>
        Role != FormAccessRoles.None || !HasAccessLists;
}
