using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Application.Roles.Commands.CreateRole;
using SaaSApp.Users.Application.Roles.Commands.UpdateRole;
using SaaSApp.Users.Application.Roles.Queries.GetRoleById;
using SaaSApp.Users.Domain;
using SaaSApp.Users.Domain.Entities;
using SaaSApp.Users.Infrastructure.Persistence;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Package P2-D, Users module against a real Postgres. Runs only when <c>AB_TEST_PG</c> holds an admin connection string
/// (for example <c>Host=localhost;Username=postgres;Password=...;Database=postgres</c>); each test gets its own scratch database.
/// Covers: the new category reaching existing tenants, the permissive default for built-in and custom roles, the once-only grant,
/// action persistence round trips through the create/update handlers, and "removing an action denies access".
/// </summary>
public class RoleActionsPostgresTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");
    private static readonly string[] All = { "approve", "create", "delete", "edit", "export", "manage", "view" };

    private sealed class Fixture : IAsyncDisposable
    {
        public Guid Tenant { get; } = Guid.NewGuid();
        public string Db { get; } = "ab_p2d_" + Guid.NewGuid().ToString("N")[..12];
        public string Conn => new NpgsqlConnectionStringBuilder(Admin!) { Database = Db }.ConnectionString;

        public UsersDbContext NewContext()
        {
            var b = new DbContextOptionsBuilder<UsersDbContext>();
            b.UseNpgsql(Conn, n => n.MigrationsHistoryTable("__EFMigrationsHistory", UsersDbContext.SchemaName));
            b.ConfigureWarnings(w => w.Ignore(RelationalEventId.PendingModelChangesWarning));
            return new UsersDbContext(b.Options, new StaticTenantProvider(Tenant));
        }

        public static async Task<Fixture> CreateAsync()
        {
            var f = new Fixture();
            await using (var admin = new NpgsqlConnection(Admin))
            {
                await admin.OpenAsync();
                await using var cmd = new NpgsqlCommand($"CREATE DATABASE \"{f.Db}\"", admin);
                await cmd.ExecuteNonQueryAsync();
            }

            // The same steps a tenant database gets at signup.
            await using var ctx = f.NewContext();
            await ctx.Database.MigrateAsync();
            await UsersSchemaEnsurer.EnsureExtendedUserColumnsAsync(ctx);
            await UsersSchemaEnsurer.EnsureGroupsTablesAsync(ctx);
            await UsersSchemaEnsurer.EnsurePermissionCategoriesAsync(ctx);
            await UsersSchemaEnsurer.EnsureRoleMenusTablesAsync(ctx);
            return f;
        }

        public async ValueTask DisposeAsync()
        {
            NpgsqlConnection.ClearAllPools();
            await using var admin = new NpgsqlConnection(Admin);
            await admin.OpenAsync();
            await using var cmd = new NpgsqlCommand($"DROP DATABASE IF EXISTS \"{Db}\" WITH (FORCE)", admin);
            await cmd.ExecuteNonQueryAsync();
        }

        public async Task<Guid> AddUserAsync(string role)
        {
            await using var ctx = NewContext();
            var user = User.Create(Tenant, $"{Guid.NewGuid():N}@example.com", "Test User", role);
            await ctx.Users.AddAsync(user);
            await ctx.SaveChangesAsync();
            return user.Id;
        }

        public async Task<IReadOnlySet<string>> EffectiveAsync(Guid userId)
        {
            await using var ctx = NewContext();
            return await new RoleActionRepository(ctx).GetEffectiveAsync(userId, "agent-builder");
        }

        public async Task EnsureAsync()
        {
            await using var ctx = NewContext();
            await BuiltinRoleProvisioning.EnsureAsync(ctx, Tenant);
        }

        public async Task<Guid> RoleIdAsync(string name)
        {
            await using var ctx = NewContext();
            return await ctx.Roles.Where(r => r.Name == name).Select(r => r.Id).SingleAsync();
        }

        public async Task<string[]> ActionsOfAsync(Guid roleId)
        {
            await using var ctx = NewContext();
            return (await ctx.RoleCategoryActions.Where(a => a.RoleId == roleId && a.CategoryKey == "agent-builder").Select(a => a.Action).ToListAsync())
                .OrderBy(a => a, StringComparer.Ordinal).ToArray();
        }

        public async Task<bool> HoldsCategoryAsync(Guid roleId)
        {
            await using var ctx = NewContext();
            return await ctx.RolePermissions.AnyAsync(p => p.RoleId == roleId && p.PermissionKey == "agent-builder");
        }

        public async Task RawAsync(string sql)
        {
            await using var c = new NpgsqlConnection(Conn);
            await c.OpenAsync();
            await using var cmd = new NpgsqlCommand(sql, c);
            await cmd.ExecuteNonQueryAsync();
        }

        /// <summary>Command handlers wired the way the API wires them (real repositories, a unit of work that only saves).</summary>
        public ServiceProvider Services(UsersDbContext ctx)
        {
            var s = new ServiceCollection();
            s.AddSingleton(ctx);
            s.AddSingleton<ITenantProvider>(new StaticTenantProvider(Tenant));
            s.AddSingleton<IUserRepository, UserRepository>();
            s.AddSingleton<IRoleRepository, RoleRepository>();
            s.AddSingleton<IPermissionCategoryRepository, PermissionCategoryRepository>();
            s.AddSingleton<IRoleActionRepository, RoleActionRepository>();
            s.AddSingleton<IUserTenantRoleSync, NoSync>();
            s.AddSingleton<ITenantContext>(new FixedTenant(Tenant));
            return s.BuildServiceProvider();
        }
    }

    private sealed class NoSync : IUserTenantRoleSync
    {
        public Task SyncRoleForUserAsync(string email, Guid tenantId, string role, CancellationToken cancellationToken = default) => Task.CompletedTask;
    }

    private sealed class FixedTenant : ITenantContext
    {
        public FixedTenant(Guid id) => TenantId = id;
        public Guid? TenantId { get; }
    }

    // ------------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task NewCategory_ReachesTheTenant_AndEveryBuiltInProfileGetsAllActions()
    {
        if (Admin == null) return;
        await using var f = await Fixture.CreateAsync();
        await f.EnsureAsync();

        await using var ctx = f.NewContext();
        var category = await ctx.PermissionCategories.SingleAsync(c => c.Key == "agent-builder");
        Assert.Equal(PermissionCategoryDefaults.AgentBuilderId, category.Id);
        Assert.Equal("Agent Builder", category.Name);

        foreach (var name in new[] { User.RoleTenantAdmin, User.RoleAdmin, User.RoleTenantUser })
        {
            var id = await f.RoleIdAsync(name);
            Assert.True(await f.HoldsCategoryAsync(id), name);
            Assert.Equal(All, await f.ActionsOfAsync(id));
        }

        // "Settings" stays admin-only for TenantUser (unchanged); Agent Builder is NOT admin-only (decision 5).
        var tenantUser = await f.RoleIdAsync(User.RoleTenantUser);
        await using var check = f.NewContext();
        Assert.False(await check.RolePermissions.AnyAsync(p => p.RoleId == tenantUser && p.PermissionKey == "settings"));
    }

    [Fact]
    public async Task ABuiltInTenantUser_HasEveryAction_ByDefault()
    {
        if (Admin == null) return;
        await using var f = await Fixture.CreateAsync();
        var user = await f.AddUserAsync(User.RoleTenantUser);
        var admin = await f.AddUserAsync(User.RoleAdmin);
        await f.EnsureAsync();

        Assert.Equal(All, (await f.EffectiveAsync(user)).OrderBy(a => a, StringComparer.Ordinal));
        Assert.Equal(All, (await f.EffectiveAsync(admin)).OrderBy(a => a, StringComparer.Ordinal));
    }

    [Fact]
    public async Task ExistingCustomRoles_GetItOnce_AndALaterRemovalSticks()
    {
        if (Admin == null) return;
        await using var f = await Fixture.CreateAsync();
        await f.EnsureAsync(); // an "old" tenant after its first provisioning

        // A custom role as it exists today: holds 'workflow' only, nothing about agents.
        var custom = Role.Create(f.Tenant, "Old Custom Role");
        var userId = await f.AddUserAsync("Old Custom Role");
        custom.AssignPermissions(new[] { "workflow" });
        custom.AssignUsers(new[] { userId });
        await using (var ctx = f.NewContext())
        {
            await ctx.Roles.AddAsync(custom);
            await ctx.SaveChangesAsync();
        }

        Assert.Empty(await f.EffectiveAsync(userId)); // before the upgrade pass: nothing

        await f.EnsureAsync();                        // the tenant ensure that follows the deploy
        Assert.True(await f.HoldsCategoryAsync(custom.Id));
        Assert.Equal(All, await f.ActionsOfAsync(custom.Id));
        Assert.Equal(All, (await f.EffectiveAsync(userId)).OrderBy(a => a, StringComparer.Ordinal));

        // An admin removes an action; the next ensure must NOT add it back (grant log).
        await f.RawAsync($"DELETE FROM users.\"RoleCategoryActions\" WHERE \"RoleId\" = '{custom.Id}' AND \"Action\" = 'approve'");
        await f.EnsureAsync();
        await f.EnsureAsync();
        Assert.DoesNotContain("approve", await f.ActionsOfAsync(custom.Id));
        Assert.DoesNotContain("approve", await f.EffectiveAsync(userId));
    }

    [Fact]
    public async Task RemovingAnAction_DeniesIt_AndSwitchingTheCategoryOffDeniesEverything_WithNoCodeChange()
    {
        if (Admin == null) return;
        await using var f = await Fixture.CreateAsync();
        var user = await f.AddUserAsync(User.RoleTenantUser);
        await f.EnsureAsync();
        var roleId = await f.RoleIdAsync(User.RoleTenantUser);

        await f.RawAsync($"DELETE FROM users.\"RoleCategoryActions\" WHERE \"RoleId\" = '{roleId}' AND \"Action\" IN ('delete','manage')");
        var held = await f.EffectiveAsync(user);
        Assert.DoesNotContain("delete", held);
        Assert.DoesNotContain("manage", held);
        Assert.Contains("view", held);

        await f.RawAsync($"DELETE FROM users.\"RolePermissions\" WHERE \"RoleId\" = '{roleId}' AND \"PermissionKey\" = 'agent-builder'");
        Assert.Empty(await f.EffectiveAsync(user)); // the category switch is off: actions rows do not count
    }

    [Fact]
    public async Task ActionsUnion_AcrossAUsersRoles()
    {
        if (Admin == null) return;
        await using var f = await Fixture.CreateAsync();
        await f.EnsureAsync();
        var userId = await f.AddUserAsync(User.RoleTenantUser);
        var roleId = await f.RoleIdAsync(User.RoleTenantUser);
        await f.RawAsync($"DELETE FROM users.\"RoleCategoryActions\" WHERE \"RoleId\" = '{roleId}'");
        Assert.Empty(await f.EffectiveAsync(userId));

        var extra = Role.Create(f.Tenant, "Extra");
        extra.AssignPermissions(new[] { "agent-builder" });
        extra.AssignUsers(new[] { userId });
        await using (var ctx = f.NewContext())
        {
            await ctx.Roles.AddAsync(extra);
            await ctx.RoleCategoryActions.AddAsync(RoleCategoryAction.Create(f.Tenant, extra.Id, "agent-builder", "view"));
            await ctx.RoleCategoryActions.AddAsync(RoleCategoryAction.Create(f.Tenant, extra.Id, "agent-builder", "edit"));
            await ctx.SaveChangesAsync();
        }

        Assert.Equal(new[] { "edit", "view" }, (await f.EffectiveAsync(userId)).OrderBy(a => a, StringComparer.Ordinal));
    }

    [Fact]
    public async Task CreateAndUpdateRole_PersistTheActionsPayload_RoundTrip()
    {
        if (Admin == null) return;
        await using var f = await Fixture.CreateAsync();
        await f.EnsureAsync();
        var userId = await f.AddUserAsync(User.RoleTenantUser);

        await using var ctx = f.NewContext();
        await using var sp = f.Services(ctx);
        var create = new CreateRoleCommandHandler(
            sp.GetRequiredService<IRoleRepository>(), sp.GetRequiredService<IUserRepository>(), sp.GetRequiredService<IPermissionCategoryRepository>(),
            sp.GetRequiredService<IUserTenantRoleSync>(), sp.GetRequiredService<ITenantContext>(), sp.GetRequiredService<IRoleActionRepository>());

        // 1. explicit actions
        var created = await create.Handle(new CreateRoleCommand("Reviewers", null, new[] { userId }, new[] { "workflow", "agent-builder" },
            new Dictionary<string, IReadOnlyList<string>> { ["agent-builder"] = new[] { "VIEW", "edit", "view" } }), default);
        Assert.True(created.Success, created.Error);
        await ctx.SaveChangesAsync();
        Assert.Equal(new[] { "edit", "view" }, await f.ActionsOfAsync(created.RoleId!.Value));

        // 2. no actions in the payload: a client that does not know about actions gets the permissive default
        var userB = await f.AddUserAsync(User.RoleTenantUser);
        var defaults = await create.Handle(new CreateRoleCommand("Legacy Client Role", null, new[] { userB }, new[] { "agent-builder" }), default);
        await ctx.SaveChangesAsync();
        Assert.Equal(All, await f.ActionsOfAsync(defaults.RoleId!.Value));

        // 3. the created role is in the grant log: the tenant ensure does not touch it
        await f.RawAsync($"DELETE FROM users.\"RoleCategoryActions\" WHERE \"RoleId\" = '{created.RoleId}' AND \"Action\" = 'edit'");
        await f.EnsureAsync();
        Assert.Equal(new[] { "view" }, await f.ActionsOfAsync(created.RoleId.Value));

        // 4. update: replace the actions
        await using var ctx2 = f.NewContext();
        await using var sp2 = f.Services(ctx2);
        var update = new UpdateRoleCommandHandler(
            sp2.GetRequiredService<IRoleRepository>(), sp2.GetRequiredService<IUserRepository>(), sp2.GetRequiredService<IPermissionCategoryRepository>(),
            sp2.GetRequiredService<IUserTenantRoleSync>(), sp2.GetRequiredService<ITenantContext>(), sp2.GetRequiredService<IRoleActionRepository>());
        var updated = await update.Handle(new UpdateRoleCommand(created.RoleId.Value, null, null, null, null,
            new Dictionary<string, IReadOnlyList<string>> { ["agent-builder"] = new[] { "manage", "view" } }), default);
        Assert.True(updated.Success, updated.Error);
        await ctx2.SaveChangesAsync();
        Assert.Equal(new[] { "manage", "view" }, await f.ActionsOfAsync(created.RoleId.Value));

        // 5. the detail query returns them
        await using var ctx3 = f.NewContext();
        await using var sp3 = f.Services(ctx3);
        var detail = await new GetRoleByIdQueryHandler(sp3.GetRequiredService<IRoleRepository>(), sp3.GetRequiredService<IPermissionCategoryRepository>(), sp3.GetRequiredService<IRoleActionRepository>())
            .Handle(new GetRoleByIdQuery(created.RoleId.Value), default);
        Assert.Equal(new[] { "manage", "view" }, detail!.Actions!["agent-builder"]);

        // 6. removing the category from the role drops its actions
        await using var ctx4 = f.NewContext();
        await using var sp4 = f.Services(ctx4);
        var update2 = new UpdateRoleCommandHandler(
            sp4.GetRequiredService<IRoleRepository>(), sp4.GetRequiredService<IUserRepository>(), sp4.GetRequiredService<IPermissionCategoryRepository>(),
            sp4.GetRequiredService<IUserTenantRoleSync>(), sp4.GetRequiredService<ITenantContext>(), sp4.GetRequiredService<IRoleActionRepository>());
        Assert.True((await update2.Handle(new UpdateRoleCommand(created.RoleId.Value, null, null, null, new[] { "workflow" }), default)).Success);
        await ctx4.SaveChangesAsync();
        Assert.Empty(await f.ActionsOfAsync(created.RoleId.Value));
        Assert.False(await f.HoldsCategoryAsync(created.RoleId.Value));
    }

    [Fact]
    public async Task InvalidActionPayloads_AreRefused()
    {
        if (Admin == null) return;
        await using var f = await Fixture.CreateAsync();
        await f.EnsureAsync();
        var userId = await f.AddUserAsync(User.RoleTenantUser);
        await using var ctx = f.NewContext();
        await using var sp = f.Services(ctx);
        var create = new CreateRoleCommandHandler(
            sp.GetRequiredService<IRoleRepository>(), sp.GetRequiredService<IUserRepository>(), sp.GetRequiredService<IPermissionCategoryRepository>(),
            sp.GetRequiredService<IUserTenantRoleSync>(), sp.GetRequiredService<ITenantContext>(), sp.GetRequiredService<IRoleActionRepository>());

        var bad = await create.Handle(new CreateRoleCommand("Bad1", null, new[] { userId }, new[] { "agent-builder" },
            new Dictionary<string, IReadOnlyList<string>> { ["agent-builder"] = new[] { "view", "launch-missiles" } }), default);
        Assert.False(bad.Success);
        Assert.Contains("Unknown action", bad.Error);

        var wrongCategory = await create.Handle(new CreateRoleCommand("Bad2", null, new[] { userId }, new[] { "workflow" },
            new Dictionary<string, IReadOnlyList<string>> { ["workflow"] = new[] { "view" } }), default);
        Assert.False(wrongCategory.Success);

        var notHeld = await create.Handle(new CreateRoleCommand("Bad3", null, new[] { userId }, new[] { "workflow" },
            new Dictionary<string, IReadOnlyList<string>> { ["agent-builder"] = new[] { "view" } }), default);
        Assert.False(notHeld.Success);
    }

    [Fact]
    public async Task TheEnsure_IsIdempotent_AndTheMarkersMatchTheTable()
    {
        if (Admin == null) return;
        await using var f = await Fixture.CreateAsync();
        await f.EnsureAsync();
        await f.EnsureAsync();
        await using var ctx = f.NewContext();
        Assert.Equal(1, await ctx.PermissionCategories.CountAsync(c => c.Key == "agent-builder"));
        Assert.Equal(7, await ctx.RoleCategoryActions.CountAsync(a => a.RoleId == ctx.Roles.Where(r => r.Name == User.RoleTenantUser).Select(r => r.Id).First()));
    }

    // ---- the tenant ensure markers (TenantSchemaEnsureHelper is internal to the Api assembly: called by reflection)

    private static async Task<bool> MarkerRunsApplyAsync(Fixture f, string method)
    {
        var helper = typeof(SaaSApp.Api.Controllers.AgentBuilderController).Assembly.GetType("SaaSApp.Api.Middleware.TenantSchemaEnsureHelper")!;
        var applied = false;
        Func<Task> apply = () => { applied = true; return Task.CompletedTask; };
        var task = (Task)helper.GetMethod(method)!.Invoke(null, new object[] { f.Tenant, f.Conn, apply, CancellationToken.None })!;
        await task;
        return applied;
    }

    [Fact]
    public async Task Markers_AskForTheUpgrade_OnATenantWithoutAgentBuilder_AndAreSatisfiedAfterIt()
    {
        if (Admin == null) return;
        await using var f = await Fixture.CreateAsync();
        // An old tenant: categories exist but agent-builder does not (and no action table).
        await f.RawAsync("DELETE FROM users.\"PermissionCategories\" WHERE \"Key\" = 'agent-builder'");
        await f.EnsureAsync();
        await f.RawAsync("DROP TABLE users.\"RoleCategoryActions\"");
        Assert.True(await MarkerRunsApplyAsync(f, "EnsurePermissionCategoriesAsync"));

        var f2 = await Fixture.CreateAsync();
        await using var _ = f2;
        await f2.EnsureAsync();
        Assert.False(await MarkerRunsApplyAsync(f2, "EnsurePermissionCategoriesAsync"));
        Assert.False(await MarkerRunsApplyAsync(f2, "EnsureBuiltinRolesAsync"));

        // and on f (action table dropped) the built-in marker asks for the pass again
        Assert.True(await MarkerRunsApplyAsync(f, "EnsureBuiltinRolesAsync"));
    }
}
