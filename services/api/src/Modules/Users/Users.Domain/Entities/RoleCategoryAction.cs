using SaaSApp.SharedKernel.Domain.Interfaces;

namespace SaaSApp.Users.Domain.Entities;

/// <summary>
/// One action (view, create, edit, delete, approve, export, manage) a role holds inside a permission category that declares
/// actions (see <see cref="PermissionCategoryActionCatalog"/>). Categories without rows here keep the plain on/off access.
/// </summary>
public sealed class RoleCategoryAction : ITenantEntity
{
    public Guid RoleId { get; private set; }
    public string CategoryKey { get; private set; } = null!;
    public string Action { get; private set; } = null!;
    public Guid TenantId { get; private set; }

    private RoleCategoryAction() { }

    private RoleCategoryAction(Guid tenantId, Guid roleId, string categoryKey, string action)
    {
        TenantId = tenantId;
        RoleId = roleId;
        CategoryKey = categoryKey;
        Action = action;
    }

    public static RoleCategoryAction Create(Guid tenantId, Guid roleId, string categoryKey, string action) =>
        new(tenantId, roleId, categoryKey.Trim().ToLowerInvariant(), action.Trim().ToLowerInvariant());
}
