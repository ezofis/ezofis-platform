using MediatR;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Application.Roles;
using SaaSApp.Users.Domain;
using SaaSApp.Users.Domain.Entities;

namespace SaaSApp.Users.Application.Roles.Commands.UpdateRole;

public sealed class UpdateRoleCommandHandler : IRequestHandler<UpdateRoleCommand, UpdateRoleCommandResult>
{
    private const string SettingsCategoryKey = "settings";

    private readonly IRoleRepository _roleRepository;
    private readonly IUserRepository _userRepository;
    private readonly IPermissionCategoryRepository _categoryRepository;
    private readonly IUserTenantRoleSync _userTenantRoleSync;
    private readonly ITenantContext _tenantContext;
    private readonly IRoleActionRepository _actionRepository;

    public UpdateRoleCommandHandler(
        IRoleRepository roleRepository,
        IUserRepository userRepository,
        IPermissionCategoryRepository categoryRepository,
        IUserTenantRoleSync userTenantRoleSync,
        ITenantContext tenantContext,
        IRoleActionRepository actionRepository)
    {
        _roleRepository = roleRepository;
        _userRepository = userRepository;
        _categoryRepository = categoryRepository;
        _userTenantRoleSync = userTenantRoleSync;
        _tenantContext = tenantContext;
        _actionRepository = actionRepository;
    }

    public async Task<UpdateRoleCommandResult> Handle(UpdateRoleCommand request, CancellationToken cancellationToken)
    {
        var hasName = !string.IsNullOrWhiteSpace(request.Name);
        var hasDescription = request.Description != null;
        var hasUsers = request.UserIds != null;
        var hasPermissions = request.PermissionKeys != null;
        var hasActions = request.Actions != null;

        if (!hasName && !hasDescription && !hasUsers && !hasPermissions && !hasActions)
            return Fail("No fields to update.");

        var role = await _roleRepository.GetByIdAsync(request.RoleId, cancellationToken);
        if (role == null)
            return Fail("Role not found.", 404);

        var isBuiltin = Role.IsReservedName(role.Name);

        if (hasName)
        {
            var roleName = request.Name!.Trim();
            if (isBuiltin)
            {
                if (!string.Equals(role.Name, roleName, StringComparison.OrdinalIgnoreCase))
                    return Fail("Built-in role names cannot be renamed.");
            }
            else
            {
                if (Role.IsReservedName(roleName))
                    return Fail($"Role name '{roleName}' is reserved.");

                if (await _roleRepository.ExistsByNameAsync(roleName, request.RoleId, cancellationToken))
                    return Fail($"A role named '{roleName}' already exists.");

                var oldName = role.Name;
                if (!string.Equals(oldName, roleName, StringComparison.OrdinalIgnoreCase))
                {
                    role.UpdateName(roleName);

                    var tenantId = _tenantContext.TenantId
                        ?? throw new InvalidOperationException("TenantId is required to rename a role.");

                    var affectedEmails = await _userRepository.RenameRoleForUsersAsync(oldName, roleName, cancellationToken);
                    foreach (var email in affectedEmails)
                        await _userTenantRoleSync.SyncRoleForUserAsync(email, tenantId, roleName, cancellationToken);
                }
            }
        }

        if (hasDescription)
            role.UpdateDescription(request.Description);

        if (hasUsers)
        {
            var userIds = request.UserIds!.Distinct().ToList();
            if (userIds.Count > 0)
            {
                var existingUserCount = await _userRepository.CountExistingByIdsAsync(userIds, cancellationToken);
                if (existingUserCount != userIds.Count)
                    return Fail("One or more users were not found in this tenant.", 404);
            }

            var previousUserIds = role.UserRoles.Select(ur => ur.UserId).ToHashSet();
            role.ReplaceUsers(userIds);

            var tenantId = _tenantContext.TenantId
                ?? throw new InvalidOperationException("TenantId is required to sync role membership.");

            var removedIds = previousUserIds.Where(id => !userIds.Contains(id)).ToList();
            if (removedIds.Count > 0 && !isBuiltin)
            {
                var removed = await _userRepository.RemoveRoleNameFromUserIdsAsync(
                    removedIds, role.Name, cancellationToken);
                foreach (var (email, newRole) in removed)
                    await _userTenantRoleSync.SyncRoleForUserAsync(email, tenantId, newRole, cancellationToken);
            }

            if (userIds.Count > 0 && !isBuiltin)
            {
                var emails = await _userRepository.SetRoleNameForUsersAsync(userIds, role.Name, cancellationToken);
                foreach (var email in emails)
                    await _userTenantRoleSync.SyncRoleForUserAsync(email, tenantId, role.Name, cancellationToken);
            }
        }

        if (hasPermissions)
        {
            if (request.PermissionKeys!.Count == 0)
                return Fail("At least one permission is required.");

            var (categoryKeys, permissionError) = await PermissionCategoryResolver.ResolveAsync(
                request.PermissionKeys,
                _categoryRepository,
                cancellationToken);
            if (permissionError != null)
                return Fail(permissionError);
            if (categoryKeys.Count == 0)
                return Fail("At least one permission is required.");

            // Save exactly what the Roles screen sent (built-in roles included; previously built-ins
            // were merged with the full catalog, so unchecking e.g. Settings on TenantUser did nothing).
            // Lock-out guards: TenantAdmin (tenant owner) always keeps every category, and Admin
            // always keeps Settings so admins can still reach Roles to fix permissions.
            if (string.Equals(role.Name, User.RoleTenantAdmin, StringComparison.OrdinalIgnoreCase))
            {
                var allActive = await _categoryRepository.ListActiveAsync(cancellationToken);
                categoryKeys = allActive
                    .Select(c => c.Key)
                    .Concat(categoryKeys)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();
            }
            else if (string.Equals(role.Name, User.RoleAdmin, StringComparison.OrdinalIgnoreCase)
                     && !categoryKeys.Contains(SettingsCategoryKey, StringComparer.OrdinalIgnoreCase))
            {
                categoryKeys = categoryKeys.Append(SettingsCategoryKey).ToList();
            }

            // Actions sent together with the categories: validate against the categories being saved.
            var (actionMap, actionError) = RoleActionPayload.Validate(request.Actions, categoryKeys);
            if (actionError != null)
                return Fail(actionError);

            var existingActions = await _actionRepository.GetForRoleAsync(role.Id, cancellationToken);
            role.ReplacePermissions(categoryKeys);
            await SyncActionsAsync(role, categoryKeys, actionMap, existingActions, cancellationToken);
        }
        else if (hasActions)
        {
            // Actions only: the role keeps its categories; actions may be set for categories it holds.
            var held = role.Permissions.Select(p => p.PermissionKey).ToList();
            var (actionMap, actionError) = RoleActionPayload.Validate(request.Actions, held);
            if (actionError != null)
                return Fail(actionError);

            var existingActions = await _actionRepository.GetForRoleAsync(role.Id, cancellationToken);
            await SyncActionsAsync(role, held, actionMap, existingActions, cancellationToken);
        }

        return new UpdateRoleCommandResult(Success: true, StatusCode: 204);
    }

    /// <summary>
    /// Brings the action rows in line with the categories the role holds: a category taken away loses its actions; one with actions
    /// in the payload gets exactly those; a category newly granted without actions in the payload gets ALL actions (permissive
    /// default); everything else is left as it is.
    /// </summary>
    private async Task SyncActionsAsync(
        Role role,
        IReadOnlyCollection<string> heldCategoryKeys,
        IReadOnlyDictionary<string, IReadOnlyList<string>> payload,
        IReadOnlyDictionary<string, IReadOnlyList<string>> existing,
        CancellationToken cancellationToken)
    {
        var held = new HashSet<string>(heldCategoryKeys, StringComparer.OrdinalIgnoreCase);
        foreach (var key in existing.Keys.Where(k => !held.Contains(k)))
            await _actionRepository.RemoveCategoryAsync(role.Id, key, cancellationToken);

        foreach (var key in heldCategoryKeys.Where(PermissionCategoryActionCatalog.SupportsActions))
        {
            if (payload.TryGetValue(key, out var chosen))
                await _actionRepository.ReplaceAsync(role.TenantId, role.Id, key.ToLowerInvariant(), chosen, cancellationToken);
            else if (!existing.ContainsKey(key))
                await _actionRepository.ReplaceAsync(
                    role.TenantId, role.Id, key.ToLowerInvariant(), PermissionCategoryActionCatalog.AllActionKeys, cancellationToken);
        }
    }

    private static UpdateRoleCommandResult Fail(string error, int statusCode = 400) =>
        new(Success: false, Error: error, StatusCode: statusCode);
}
