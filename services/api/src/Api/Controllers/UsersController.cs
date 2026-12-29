using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text.Json.Serialization;
using MediatR;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using SaaSApp.ActivityLog.Application.Contracts;
using SaaSApp.ActivityLog.Infrastructure.Options;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;
using SaaSApp.Catalog;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Application.Users.Commands.AddSetupGuideSteps;
using SaaSApp.Users.Application.Users.Commands.CompleteUserConfiguration;
using SaaSApp.Users.Application.Users.Commands.CreateUser;
using SaaSApp.Users.Application.Users.Commands.DeleteUser;
using SaaSApp.Users.Application.Users.Commands.UpdateUser;
using SaaSApp.Users.Application.Roles.Commands.CreateRole;
using SaaSApp.Users.Application.Roles.Commands.DeleteRole;
using SaaSApp.Users.Application.Roles.Commands.UpdateRole;
using SaaSApp.Users.Application.Roles.Queries.ListPermissionCatalog;
using SaaSApp.Users.Application.Roles.Queries.ListRoles;
using SaaSApp.Users.Application.Roles.Queries.GetRoleById;
using SaaSApp.Users.Application.Groups.Commands.CreateGroup;
using SaaSApp.Users.Application.Groups.Commands.UpdateGroup;
using SaaSApp.Users.Application.Groups.Commands.DeleteGroup;
using SaaSApp.Users.Application.Groups.Queries.ListGroups;
using SaaSApp.Users.Application.Groups.Queries.GetGroupById;
using SaaSApp.Users.Application.Menus.Commands.CreateMenu;
using SaaSApp.Users.Application.Menus.Commands.UpdateMenu;
using SaaSApp.Users.Application.Menus.Commands.DeleteMenu;
using SaaSApp.Users.Application.Menus.Queries.ListMenus;
using SaaSApp.Users.Application.Menus.Queries.GetMenuById;
using SaaSApp.Users.Application.Roles.Commands.SetRoleMenus;
using SaaSApp.Users.Application.Roles.Queries.GetRoleMenus;
using SaaSApp.Users.Application.Users;
using SaaSApp.Users.Application.Users.Queries.GetCurrentUser;
using SaaSApp.Users.Application.Users.Queries.GetUserById;
using SaaSApp.Users.Application.Users.Queries.ListUsers;
using SaaSApp.Users.Domain;

namespace SaaSApp.Api.Controllers;

/// <summary>User CRUD for the current tenant. Requires JWT and X-Tenant-Id.</summary>
[ApiController]
[Route("api/[controller]")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class UsersController : ControllerBase
{
    private readonly IMediator _mediator;
    private readonly ITenantContext _tenantContext;
    private readonly IUserTenantRegistry _userTenantRegistry;
    private readonly IActivityLogQueryService _activityLogQuery;
    private readonly ActivityLogOptions _activityLogOptions;
    private readonly TenantPilotUserOptions _pilotUserOptions;
    private readonly IBrandingService _branding;
    private readonly ILogger<UsersController> _logger;

    public UsersController(
        IMediator mediator,
        ITenantContext tenantContext,
        IUserTenantRegistry userTenantRegistry,
        IActivityLogQueryService activityLogQuery,
        IOptions<ActivityLogOptions> activityLogOptions,
        IOptions<TenantPilotUserOptions> pilotUserOptions,
        IBrandingService branding,
        ILogger<UsersController> logger)
    {
        _logger = logger;
        _mediator = mediator;
        _tenantContext = tenantContext;
        _userTenantRegistry = userTenantRegistry;
        _activityLogQuery = activityLogQuery;
        _activityLogOptions = activityLogOptions.Value;
        _pilotUserOptions = pilotUserOptions.Value;
        _branding = branding;
    }

    /// <summary>Create a new user in the current tenant. Admin only. Optionally set password for Ezofis login.</summary>
    [HttpPost]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(CreateUserCommandResult), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Create(
        [FromBody] CreateUserRequest request,
        [FromServices] SaaSApp.Api.Services.Licensing.LicenseApplyService licenses,
        CancellationToken cancellationToken)
    {
        var tenantId = _tenantContext.TenantId ?? throw new InvalidOperationException("Tenant context is required.");

        // Starter is a flat 10-user plan: no user beyond its limit (the App's users; a sandbox shares the App's license).
        var license = await licenses.GetCurrentAsync(tenantId, cancellationToken);
        if (license is { Plan: SaaSApp.Catalog.Entities.LicensePlanCode.Starter, MaxUsers: > 0 }
            && license.UsersInUse >= license.MaxUsers)
        {
            return BadRequest(new
            {
                error = $"The Starter plan includes up to {license.MaxUsers} users. Remove a user or upgrade your plan to add more.",
                code = "user_limit_reached"
            });
        }

        var createdBy = GetCurrentUserId();
        var command = new CreateUserCommand(
            request.Email,
            request.DisplayName,
            request.Password,
            request.Role,
            request.FirstName,
            request.LastName,
            request.AuthStrategy,
            request.UserName,
            request.LoginType,
            request.PasswordExpiryDays,
            request.AccountExpiryDate,
            request.ForcePasswordResetOnLogin,
            request.JobTitle,
            request.EmployeeId,
            request.Department,
            request.BusinessUnit,
            request.Manager,
            request.Location,
            request.Group,
            request.MfAuthentication,
            request.MfaMethods,
            request.PhoneNo,
            request.Language,
            request.CountryCode,
            request.AvatarPath,
            request.UiPreference,
            request.SecondaryEmail,
            request.UserType,
            request.IdCardPath,
            request.SignaturePath,
            createdBy);
        var result = await _mediator.Send(command, cancellationToken);
        if (!result.Success)
            return StatusCode(result.StatusCode, new { error = result.Error });

        await _userTenantRegistry.AddOrUpdateAsync(
            request.Email.Trim(),
            tenantId,
            result.RoleName ?? SaaSApp.Users.Domain.Entities.User.RoleBusinessUser,
            result.UserId,
            cancellationToken);
        if (!string.IsNullOrWhiteSpace(request.UserName) && result.UserId is { } newUserId)
            await _userTenantRegistry.SetLoginNameAsync(tenantId, newUserId, request.Email.Trim(), request.UserName, cancellationToken);
        return CreatedAtAction(nameof(GetById), new { id = result.UserId }, new { userId = result.UserId });
    }

    /// <summary>Current user profile and custom-role permissions (path is /api/usersession). Includes permissionCount and permissionKeys as full catalog items with visible flags.</summary>
    [HttpGet("/api/usersession")]
    [ProducesResponseType(typeof(UserExtendedResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetUserSession(CancellationToken cancellationToken)
    {
        var userId = GetCurrentUserId();
        if (userId == null)
            return Unauthorized();

        if (_tenantContext.TenantId == null)
            return BadRequest(new { error = "Tenant not resolved. Send X-Tenant-Id header or ensure JWT includes tid." });

        var result = await _mediator.Send(new GetCurrentUserQuery(userId.Value), cancellationToken);
        if (result == null)
            return NotFound(new { error = "User not found in this tenant." });

        // The tenant's saved branding (name and last change only). The app loads the images by name when this changed.
        // Branding must never break the session, so a failure here just leaves it out.
        try
        {
            result.Branding = await _branding.GetSummaryForTenantAsync(_tenantContext.TenantId.Value, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "The tenant's branding could not be read for the user session.");
        }

        return Ok(result);
    }

    /// <summary>List all users in the current tenant (excluding soft-deleted and the tenant pilot service account).</summary>
    [HttpGet]
    [ProducesResponseType(typeof(ListUsersQueryResult), StatusCodes.Status200OK)]
    public async Task<IActionResult> List(CancellationToken cancellationToken)
    {
        // Portal/share guests must not enumerate the tenant's users.
        if (User.IsInRole(SaaSApp.Users.Domain.Entities.User.RoleExternalUser))
            return Forbid();

        var result = await _mediator.Send(new ListUsersQuery(), cancellationToken);
        var pilotEmail = _pilotUserOptions.Email?.Trim();
        if (string.IsNullOrWhiteSpace(pilotEmail))
            return Ok(result);

        var filtered = result.Items
            .Where(u => !string.Equals(u.Email, pilotEmail, StringComparison.OrdinalIgnoreCase))
            .ToList();
        return Ok(new ListUsersQueryResult(filtered));
    }

    /// <summary>List permission categories (key + name) for the role Permissions tab. Admin only.</summary>
    [HttpGet("roles/permissions")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(ListPermissionCatalogQueryResult), StatusCodes.Status200OK)]
    public async Task<IActionResult> ListRolePermissions(CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new ListPermissionCatalogQuery(), cancellationToken);
        return Ok(result);
    }

    /// <summary>List custom roles in the current tenant. Admin only.</summary>
    [HttpGet("roles")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(ListRolesQueryResult), StatusCodes.Status200OK)]
    public async Task<IActionResult> ListRoles(CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new ListRolesQuery(_pilotUserOptions.Email), cancellationToken);
        return Ok(result);
    }

    /// <summary>Create a custom role with assigned users and category-level permissions. Admin only.</summary>
    [HttpPost("roles")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(CreateRoleResponse), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> CreateRole([FromBody] CreateRoleRequest request, CancellationToken cancellationToken)
    {
        var command = new CreateRoleCommand(
            request.RoleName,
            request.Description,
            request.Users ?? [],
            request.Permissions ?? [],
            request.Actions);
        var result = await _mediator.Send(command, cancellationToken);
        if (!result.Success)
            return StatusCode(result.StatusCode, new { error = result.Error });

        return CreatedAtAction(
            nameof(GetRoleById),
            new { roleId = result.RoleId },
            new CreateRoleResponse(result.RoleId!.Value, result.RoleName!, result.UserCount, result.PermissionCount));
    }

    /// <summary>Get a custom role by ID with assigned users and permissionKeys (full catalog with visible flags). Admin only.</summary>
    [HttpGet("roles/{roleId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(GetRoleByIdQueryResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetRoleById(Guid roleId, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new GetRoleByIdQuery(roleId), cancellationToken);
        if (result == null)
            return NotFound();
        ContentEtag.Set(this, ContentEtagViews.Of(result));
        return Ok(result);
    }

    /// <summary>Update a custom role name, description, assigned users, and category-level permissions. Admin only.</summary>
    [HttpPut("roles/{roleId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> UpdateRole(Guid roleId, [FromBody] UpdateRoleRequest request, CancellationToken cancellationToken)
    {
        // Optional If-Match with the ETag of GET: 409 stale_etag when the role changed since.
        var ifMatch = ContentEtag.IfMatch(this);
        using var gate = ifMatch is null ? null : await ContentEtag.LockAsync($"role:{roleId}", cancellationToken);
        if (ifMatch is not null && await _mediator.Send(new GetRoleByIdQuery(roleId), cancellationToken) is { } current
            && ContentEtag.Stale(ifMatch, ContentEtagViews.Of(current)) is { } stale)
            return stale;

        var command = new UpdateRoleCommand(
            roleId,
            request.RoleName,
            request.Description,
            request.Users,
            request.Permissions,
            request.Actions);
        var result = await _mediator.Send(command, cancellationToken);
        if (!result.Success)
            return StatusCode(result.StatusCode, new { error = result.Error });
        if (request.Actions is { Count: > 0 })
            LogRoleActionChange(roleId, request.Actions);
        return NoContent();
    }

    /// <summary>
    /// The Agent Builder actions a role holds (<c>view, create, edit, delete, approve, export, manage</c>) and the full list that can
    /// be chosen. Admin only. Same data as <c>actions["agent-builder"]</c> on the role detail.
    /// </summary>
    [HttpGet("roles/{roleId:guid}/agent-actions")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(RoleAgentActionsResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetRoleAgentActions(Guid roleId, CancellationToken cancellationToken)
    {
        var role = await _mediator.Send(new GetRoleByIdQuery(roleId), cancellationToken);
        if (role == null)
            return NotFound();
        return Ok(ToAgentActionsResponse(roleId, role.Actions));
    }

    /// <summary>Replace the Agent Builder actions of a role (a subset of the seven actions; may be empty). Admin only. The role must hold the Agent Builder category.</summary>
    [HttpPut("roles/{roleId:guid}/agent-actions")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(RoleAgentActionsResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> SetRoleAgentActions(Guid roleId, [FromBody] RoleAgentActionsRequest request, CancellationToken cancellationToken)
    {
        var map = new Dictionary<string, IReadOnlyList<string>>
        {
            [PermissionCategoryActionCatalog.AgentBuilderKey] = request.Actions ?? [],
        };
        var result = await _mediator.Send(
            new UpdateRoleCommand(roleId, null, null, null, null, map), cancellationToken);
        if (!result.Success)
            return StatusCode(result.StatusCode, new { error = result.Error });

        LogRoleActionChange(roleId, map);
        var role = await _mediator.Send(new GetRoleByIdQuery(roleId), cancellationToken);
        return Ok(ToAgentActionsResponse(roleId, role?.Actions));
    }

    private static RoleAgentActionsResponse ToAgentActionsResponse(
        Guid roleId, IReadOnlyDictionary<string, IReadOnlyList<string>>? actions)
    {
        IReadOnlyList<string> current = actions != null
            && actions.TryGetValue(PermissionCategoryActionCatalog.AgentBuilderKey, out var held) ? held : [];
        return new RoleAgentActionsResponse(
            roleId,
            PermissionCategoryActionCatalog.AgentBuilderKey,
            current,
            PermissionCategoryActionCatalog.AllActionKeys);
    }

    /// <summary>Audit line: who changed which role's actions. Action names only (no personal data).</summary>
    private void LogRoleActionChange(Guid roleId, IReadOnlyDictionary<string, IReadOnlyList<string>> actions)
    {
        foreach (var (category, list) in actions)
            _logger.LogInformation(
                "Role actions changed: userId={UserId} tenant={TenantId} role={RoleId} category={Category} actions={Actions}",
                GetCurrentUserId()?.ToString() ?? "unknown", _tenantContext.TenantId, roleId, category, string.Join(",", list));
    }

    /// <summary>
    /// Soft-delete a custom role. Unassigns users (removes UserRoles, updates Users.Role).
    /// Built-in Admin/TenantUser roles cannot be deleted. Admin only.
    /// </summary>
    [HttpDelete("roles/{roleId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> DeleteRole(Guid roleId, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new DeleteRoleCommand(roleId), cancellationToken);
        if (!result.Found)
            return NotFound();
        if (!string.IsNullOrWhiteSpace(result.Error))
            return StatusCode(result.StatusCode, new { error = result.Error });
        return NoContent();
    }

    /// <summary>
    /// List user groups in the current tenant (id, name, description, member count; no member lists).
    /// Any signed-in tenant user, like <see cref="List"/>; external portal/share guests are refused.
    /// Group members stay Admin-only (<see cref="GetGroupById"/>).
    /// </summary>
    [HttpGet("groups")]
    [ProducesResponseType(typeof(ListGroupsQueryResult), StatusCodes.Status200OK)]
    public async Task<IActionResult> ListGroups(CancellationToken cancellationToken)
    {
        // Portal/share guests must not enumerate the tenant's groups (same rule as the users list).
        if (User.IsInRole(SaaSApp.Users.Domain.Entities.User.RoleExternalUser))
            return Forbid();

        var result = await _mediator.Send(new ListGroupsQuery(), cancellationToken);
        return Ok(result);
    }

    /// <summary>
    /// Members of a group (id, email, display name) for any signed-in tenant user. Used by form
    /// fields that list "User Directory" people limited to one group. Guests are refused, the
    /// same rule as the users list.
    /// </summary>
    [HttpGet("groups/{groupId:guid}/members")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> ListGroupMembers(Guid groupId, CancellationToken cancellationToken)
    {
        if (User.IsInRole(SaaSApp.Users.Domain.Entities.User.RoleExternalUser))
            return Forbid();

        var result = await _mediator.Send(new GetGroupByIdQuery(groupId), cancellationToken);
        if (result == null)
            return NotFound();
        return Ok(new
        {
            groupId = result.Id,
            name = result.Name,
            users = result.Users.Select(u => new { id = u.Id, email = u.Email, displayName = u.DisplayName })
        });
    }

    /// <summary>Get a user group by ID with member users. Admin only.</summary>
    [HttpGet("groups/{groupId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(GetGroupByIdQueryResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetGroupById(Guid groupId, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new GetGroupByIdQuery(groupId), cancellationToken);
        if (result == null)
            return NotFound();
        return Ok(result);
    }

    /// <summary>Create a user group with assigned members. Admin only.</summary>
    [HttpPost("groups")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(CreateGroupResponse), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> CreateGroup([FromBody] CreateGroupRequest request, CancellationToken cancellationToken)
    {
        var command = new CreateGroupCommand(
            request.GroupName,
            request.Description,
            request.Users ?? []);
        var result = await _mediator.Send(command, cancellationToken);
        if (!result.Success)
            return StatusCode(result.StatusCode, new { error = result.Error });

        return CreatedAtAction(
            nameof(GetGroupById),
            new { groupId = result.GroupId },
            new CreateGroupResponse(result.GroupId!.Value, result.GroupName!, result.UserCount));
    }

    /// <summary>Update a user group. Admin only. Only provided fields are updated. Users replaces member list when included (may be empty to clear).</summary>
    [HttpPut("groups/{groupId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> UpdateGroup(Guid groupId, [FromBody] UpdateGroupRequest request, CancellationToken cancellationToken)
    {
        var command = new UpdateGroupCommand(
            groupId,
            request.GroupName,
            request.Description,
            request.Users);
        var result = await _mediator.Send(command, cancellationToken);
        if (!result.Success)
            return StatusCode(result.StatusCode, new { error = result.Error });
        return NoContent();
    }

    /// <summary>Soft-delete a user group. Admin only.</summary>
    [HttpDelete("groups/{groupId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> DeleteGroup(Guid groupId, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new DeleteGroupCommand(groupId), cancellationToken);
        if (!result.Found)
            return NotFound();
        return NoContent();
    }

    /// <summary>List navigation menus. Admin only.</summary>
    [HttpGet("menus")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(ListMenusQueryResult), StatusCodes.Status200OK)]
    public async Task<IActionResult> ListMenus(CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new ListMenusQuery(), cancellationToken);
        return Ok(result);
    }

    /// <summary>Get a navigation menu by ID. Admin only.</summary>
    [HttpGet("menus/{menuId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(GetMenuByIdQueryResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetMenuById(Guid menuId, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new GetMenuByIdQuery(menuId), cancellationToken);
        if (result == null)
            return NotFound();
        return Ok(result);
    }

    /// <summary>Create a custom navigation menu. Admin only.</summary>
    [HttpPost("menus")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(CreateMenuResponse), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> CreateMenu([FromBody] CreateMenuRequest request, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(
            new CreateMenuCommand(request.Key, request.Label, request.RoutePath, request.SortOrder),
            cancellationToken);
        if (!result.Success)
            return StatusCode(result.StatusCode, new { error = result.Error });

        return CreatedAtAction(
            nameof(GetMenuById),
            new { menuId = result.MenuId },
            new CreateMenuResponse(result.MenuId!.Value, result.Key!, result.Label!));
    }

    /// <summary>Update a navigation menu label, route, and sort order. Admin only.</summary>
    [HttpPut("menus/{menuId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> UpdateMenu(Guid menuId, [FromBody] UpdateMenuRequest request, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(
            new UpdateMenuCommand(menuId, request.Label, request.RoutePath, request.SortOrder),
            cancellationToken);
        if (!result.Success)
            return StatusCode(result.StatusCode, new { error = result.Error });
        return NoContent();
    }

    /// <summary>Soft-delete a custom navigation menu. System menus cannot be deleted. Admin only.</summary>
    [HttpDelete("menus/{menuId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> DeleteMenu(Guid menuId, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new DeleteMenuCommand(menuId), cancellationToken);
        if (!result.Found)
            return NotFound();
        if (result.Error != null)
            return StatusCode(result.StatusCode, new { error = result.Error });
        return NoContent();
    }

    /// <summary>Get menus assigned to a role with default landing page. Admin only.</summary>
    [HttpGet("roles/{roleId:guid}/menus")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(typeof(GetRoleMenusQueryResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetRoleMenus(Guid roleId, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new GetRoleMenusQuery(roleId), cancellationToken);
        if (result == null)
            return NotFound();
        return Ok(result);
    }

    /// <summary>Assign menus to a role and set the default landing page. Admin only.</summary>
    [HttpPut("roles/{roleId:guid}/menus")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> SetRoleMenus(Guid roleId, [FromBody] SetRoleMenusRequest request, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(
            new SetRoleMenusCommand(roleId, request.Menus ?? [], request.DefaultLandingMenuId),
            cancellationToken);
        if (!result.Success)
            return StatusCode(result.StatusCode, new { error = result.Error });
        return NoContent();
    }

    /// <summary>Get onboarding pre-questions saved for a user in catalog.UserTenants.</summary>
    [HttpGet("{userId:guid}/pre-questions")]
    [ProducesResponseType(typeof(UserPreQuestionsResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetPreQuestions(Guid userId, CancellationToken cancellationToken)
    {
        if (!CanAccessUserProfile(userId))
            return Forbid();

        var tenantId = _tenantContext.TenantId ?? throw new InvalidOperationException("Tenant context is required.");
        var user = await _mediator.Send(new GetUserByIdQuery(userId), cancellationToken);
        if (user == null)
            return NotFound(new { error = "User not found in this tenant." });

        var result = await _userTenantRegistry.GetPreQuestionsAsync(userId, tenantId, user.Email, cancellationToken);
        if (result == null)
            return NotFound(new { error = "User tenant membership not found in catalog." });

        return Ok(result);
    }

    /// <summary>Save the user's first-run setup state: completed (Configuration = 1) or put off for later (Configuration = 2).</summary>
    [HttpPost("{userId:guid}/configuration")]
    [ProducesResponseType(typeof(UserConfigurationResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> CompleteConfiguration(
        Guid userId,
        [FromBody] CompleteUserConfigurationRequest request,
        CancellationToken cancellationToken)
    {
        if (!CanAccessUserProfile(userId))
            return Forbid();

        var result = await _mediator.Send(
            new CompleteUserConfigurationCommand(userId, request.Message ?? string.Empty),
            cancellationToken);

        if (!string.IsNullOrEmpty(result.Error))
            return BadRequest(new { error = result.Error });

        if (!result.Found)
            return NotFound(new { error = "User not found in this tenant." });

        return Ok(new UserConfigurationResponse(userId, result.Configuration, request.Message));
    }

    /// <summary>Save setup guide steps the signed-in user has finished. Saved steps are kept; the full list comes back and is also in /api/usersession.</summary>
    [HttpPost("setup-guide/steps")]
    [ProducesResponseType(typeof(SetupGuideStepsResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> AddSetupGuideSteps(
        [FromBody] AddSetupGuideStepsRequest request,
        CancellationToken cancellationToken)
    {
        var userId = GetCurrentUserId();
        if (userId == null)
            return Unauthorized();

        var result = await _mediator.Send(
            new AddSetupGuideStepsCommand(userId.Value, request.Steps ?? []),
            cancellationToken);

        if (!string.IsNullOrEmpty(result.Error))
            return BadRequest(new { error = result.Error });

        if (!result.Found)
            return NotFound(new { error = "User not found in this tenant." });

        return Ok(new SetupGuideStepsResponse(result.Steps));
    }

    /// <summary>Save onboarding pre-questions and answers as JSON in catalog.UserTenants for the user.</summary>
    [HttpPut("{userId:guid}/pre-questions")]
    [ProducesResponseType(typeof(UserPreQuestionsResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> UpdatePreQuestions(
        Guid userId,
        [FromBody] UpdateUserPreQuestionsRequest request,
        CancellationToken cancellationToken)
    {
        if (!CanAccessUserProfile(userId))
            return Forbid();

        var tenantId = _tenantContext.TenantId ?? throw new InvalidOperationException("Tenant context is required.");
        var user = await _mediator.Send(new GetUserByIdQuery(userId), cancellationToken);
        if (user == null)
            return NotFound(new { error = "User not found in this tenant." });

        try
        {
            var updated = await _userTenantRegistry.UpdatePreQuestionsAsync(
                userId,
                tenantId,
                user.Email,
                request.Questions ?? [],
                cancellationToken);

            if (!updated)
                return NotFound(new { error = "User tenant membership could not be updated in catalog." });

            var result = await _userTenantRegistry.GetPreQuestionsAsync(userId, tenantId, user.Email, cancellationToken);
            return Ok(result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Get a user by ID in the current tenant. Includes permissionCount and permissionKeys as full catalog items with visible flags.</summary>
    [HttpGet("{id:guid}")]
    [ProducesResponseType(typeof(UserExtendedResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetById(Guid id, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new GetUserByIdQuery(id), cancellationToken);
        if (result == null)
            return NotFound();
        return Ok(result);
    }

    /// <summary>Update a user's profile. Admin only. Only provided fields are updated.</summary>
    [HttpPut("{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Update(Guid id, [FromBody] UpdateUserRequest request, CancellationToken cancellationToken)
    {
        var modifiedBy = GetCurrentUserId();
        var result = await _mediator.Send(new UpdateUserCommand(
            id,
            request.Email,
            request.DisplayName,
            request.Password,
            request.Role,
            request.FirstName,
            request.LastName,
            request.AuthStrategy,
            request.UserName,
            request.LoginType,
            request.PasswordExpiryDays,
            request.AccountExpiryDate,
            request.ForcePasswordResetOnLogin,
            request.JobTitle,
            request.EmployeeId,
            request.Department,
            request.BusinessUnit,
            request.Manager,
            request.Location,
            request.Group,
            request.MfAuthentication,
            request.MfaMethods,
            request.PhoneNo,
            request.Language,
            request.CountryCode,
            request.AvatarPath,
            request.UiPreference,
            request.SecondaryEmail,
            request.UserType,
            request.IdCardPath,
            request.SignaturePath,
            modifiedBy), cancellationToken);

        if (!result.Success)
            return StatusCode(result.StatusCode, new { error = result.Error });
        if (!result.Found)
            return NotFound();

        if (result.RegistryEmail != null && result.RegistryRole != null)
        {
            var tenantId = _tenantContext.TenantId ?? throw new InvalidOperationException("Tenant context is required.");
            await _userTenantRegistry.AddOrUpdateAsync(result.RegistryEmail, tenantId, result.RegistryRole, id, cancellationToken);
        }

        // Keep the username sign-in uses in step with the user's (null UserName = not changed).
        if (request.UserName != null)
        {
            var tenantId = _tenantContext.TenantId ?? throw new InvalidOperationException("Tenant context is required.");
            await _userTenantRegistry.SetLoginNameAsync(tenantId, id, result.Email, result.LoginName, cancellationToken);
        }

        return NoContent();
    }

    /// <summary>Soft-delete a user. Admin only.</summary>
    [HttpDelete("{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken cancellationToken)
    {
        var result = await _mediator.Send(new DeleteUserCommand(id), cancellationToken);
        if (!result.Found)
            return NotFound();
        return NoContent();
    }

    /// <summary>Paginated API access history for a user. Admin only. Disabled while ActivityLog:Enabled is false.</summary>
    [HttpGet("{id:guid}/activity-logs")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    [ApiExplorerSettings(IgnoreApi = true)]
    [ProducesResponseType(typeof(PagedResult<ActivityLogEntryDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<PagedResult<ActivityLogEntryDto>>> GetActivityLogs(
        Guid id,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 50,
        [FromQuery] string? method = null,
        [FromQuery] string? path = null,
        [FromQuery] int? statusCode = null,
        [FromQuery] DateTime? dateFrom = null,
        [FromQuery] DateTime? dateTo = null,
        CancellationToken cancellationToken = default)
    {
        if (!_activityLogOptions.Enabled)
            return NotFound();

        var tenantId = _tenantContext.TenantId;
        if (tenantId == null)
            return BadRequest(new { error = "Tenant not resolved." });

        var query = new ListActivityLogsQuery(page, pageSize, id, method, path, statusCode, dateFrom, dateTo);
        var result = await _activityLogQuery.ListAsync(tenantId.Value, query, cancellationToken);
        return Ok(result);
    }

    private Guid? GetCurrentUserId()
    {
        var user = HttpContext.User;
        var sub = user.FindFirstValue(JwtRegisteredClaimNames.Sub)
            ?? user.FindFirstValue("sub")
            ?? user.FindFirstValue(ClaimTypes.NameIdentifier)
            ?? user.FindFirstValue("userId");
        return Guid.TryParse(sub, out var id) ? id : null;
    }

    private bool CanAccessUserProfile(Guid userId)
    {
        var currentUserId = GetCurrentUserId();
        if (currentUserId == userId)
            return true;

        return User.IsInRole(SaaSApp.Users.Domain.Entities.User.RoleAdmin)
            || User.HasClaim(ClaimTypes.Role, SaaSApp.Users.Domain.Entities.User.RoleAdmin);
    }
}

/// <summary>Request to create a user with extended profile and auth settings.</summary>
public sealed class CreateUserRequest
{
    public string Email { get; set; } = "";
    public string DisplayName { get; set; } = "";
    public string? Password { get; set; }
    public string? Role { get; set; }
    public string? FirstName { get; set; }
    public string? LastName { get; set; }
    public string? AuthStrategy { get; set; }
    public string? UserName { get; set; }

    [JsonPropertyName("LoginType")]
    public string? LoginType { get; set; }

    public int? PasswordExpiryDays { get; set; }

    // Optional: the web form sends "" when left empty, which is read as not set.
    [JsonConverter(typeof(SaaSApp.Api.Helpers.OptionalDateTimeJsonConverter))]
    public DateTime? AccountExpiryDate { get; set; }
    public string? ForcePasswordResetOnLogin { get; set; }

    [JsonPropertyName("Job Title")]
    public string? JobTitle { get; set; }

    [JsonPropertyName("Employee Id")]
    public string? EmployeeId { get; set; }

    public string? Department { get; set; }

    [JsonPropertyName("Bussiness Unit")]
    public string? BusinessUnit { get; set; }

    [JsonPropertyName("Manager")]
    public string? Manager { get; set; }

    public string? Location { get; set; }
    public string[]? Group { get; set; }

    [JsonPropertyName("MFAuthentication")]
    public string? MfAuthentication { get; set; }

    [JsonPropertyName("MFA Methods")]
    public string? MfaMethods { get; set; }

    public string? PhoneNo { get; set; }
    public string? Language { get; set; }
    public string? CountryCode { get; set; }
    public string? AvatarPath { get; set; }
    public string? UiPreference { get; set; }
    public string? SecondaryEmail { get; set; }
    public string? UserType { get; set; }
    public string? IdCardPath { get; set; }
    public string? SignaturePath { get; set; }
}

/// <summary>Request to update a user. Only non-null fields are updated.</summary>
public sealed class UpdateUserRequest
{
    public string? Email { get; set; }
    public string? DisplayName { get; set; }
    public string? Password { get; set; }
    public string? Role { get; set; }
    public string? FirstName { get; set; }
    public string? LastName { get; set; }
    public string? AuthStrategy { get; set; }
    public string? UserName { get; set; }

    [JsonPropertyName("LoginType")]
    public string? LoginType { get; set; }

    public int? PasswordExpiryDays { get; set; }

    // Optional: the web form sends "" when left empty, which is read as not set.
    [JsonConverter(typeof(SaaSApp.Api.Helpers.OptionalDateTimeJsonConverter))]
    public DateTime? AccountExpiryDate { get; set; }
    public string? ForcePasswordResetOnLogin { get; set; }

    [JsonPropertyName("Job Title")]
    public string? JobTitle { get; set; }

    [JsonPropertyName("Employee Id")]
    public string? EmployeeId { get; set; }

    public string? Department { get; set; }

    [JsonPropertyName("Bussiness Unit")]
    public string? BusinessUnit { get; set; }

    [JsonPropertyName("Manager")]
    public string? Manager { get; set; }

    public string? Location { get; set; }
    public string[]? Group { get; set; }

    [JsonPropertyName("MFAuthentication")]
    public string? MfAuthentication { get; set; }

    [JsonPropertyName("MFA Methods")]
    public string? MfaMethods { get; set; }

    public string? PhoneNo { get; set; }
    public string? Language { get; set; }
    public string? CountryCode { get; set; }
    public string? AvatarPath { get; set; }
    public string? UiPreference { get; set; }
    public string? SecondaryEmail { get; set; }
    public string? UserType { get; set; }
    public string? IdCardPath { get; set; }
    public string? SignaturePath { get; set; }
}

/// <summary>
/// Request to create a custom role with assigned users and category-level permissions.
/// <paramref name="Permissions"/> accepts module category names or keys (e.g. ["Dashboard","workflow","Folder"]), not dotted keys like dashboard.view.
/// </summary>
public record CreateRoleRequest(
    string RoleName,
    IReadOnlyList<Guid> Users,
    IReadOnlyList<string> Permissions,
    string? Description = null,
    IReadOnlyDictionary<string, IReadOnlyList<string>>? Actions = null);

/// <summary>Body of <c>PUT api/users/roles/{id}/agent-actions</c>: a subset of view, create, edit, delete, approve, export, manage.</summary>
public record RoleAgentActionsRequest(IReadOnlyList<string>? Actions);

/// <summary>Contract <c>roleAgentActions</c>.</summary>
public record RoleAgentActionsResponse(Guid RoleId, string Category, IReadOnlyList<string> Actions, IReadOnlyList<string> Available);

/// <summary>
/// Request to update a custom role and replace its users and category-level permissions.
/// When provided, <paramref name="Permissions"/> is category names/keys only (e.g. ["Dashboard","workflow"]).
/// </summary>
public record UpdateRoleRequest(
    string? RoleName = null,
    string? Description = null,
    IReadOnlyList<Guid>? Users = null,
    IReadOnlyList<string>? Permissions = null,
    IReadOnlyDictionary<string, IReadOnlyList<string>>? Actions = null);

/// <summary>Response after creating a custom role.</summary>
public record CreateRoleResponse(Guid RoleId, string RoleName, int UserCount, int PermissionCount);

/// <summary>Request to create a user group with assigned members.</summary>
public record CreateGroupRequest(string GroupName, IReadOnlyList<Guid> Users, string? Description = null);

/// <summary>Request to update a user group. Only provided fields are updated.</summary>
public record UpdateGroupRequest(string? GroupName = null, IReadOnlyList<Guid>? Users = null, string? Description = null);

/// <summary>Response after creating a user group.</summary>
public record CreateGroupResponse(Guid GroupId, string GroupName, int UserCount);

/// <summary>Request to create a navigation menu.</summary>
public record CreateMenuRequest(string Key, string Label, string RoutePath, int SortOrder);

/// <summary>Request to update a navigation menu.</summary>
public record UpdateMenuRequest(string Label, string RoutePath, int SortOrder);

/// <summary>Response after creating a navigation menu.</summary>
public record CreateMenuResponse(Guid MenuId, string Key, string Label);

/// <summary>Request to assign menus to a role and set default landing page.</summary>
public record SetRoleMenusRequest(IReadOnlyList<Guid> Menus, Guid? DefaultLandingMenuId = null);

/// <summary>Onboarding pre-questions to store in catalog.UserTenants.PreQuestionsJson.</summary>
public record UpdateUserPreQuestionsRequest(IReadOnlyList<PreQuestionAnswerDto> Questions);

/// <summary>Save the first-run setup state. Message is <c>configuration:completed</c> or <c>configuration:postponed</c>.</summary>
public record CompleteUserConfigurationRequest(string Message);

/// <summary>User configuration flag after update (0 = pending, 1 = completed, 2 = put off for later).</summary>
public record UserConfigurationResponse(Guid UserId, int Configuration, string? Message);

/// <summary>Setup guide step ids the user has just finished (e.g. <c>workflow</c>).</summary>
public record AddSetupGuideStepsRequest(IReadOnlyList<string>? Steps);

/// <summary>Every setup guide step the user has finished.</summary>
public record SetupGuideStepsResponse(IReadOnlyList<string> Steps);
