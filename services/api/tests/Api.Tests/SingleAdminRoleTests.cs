using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Catalog;
using SaaSApp.MultiTenancy;
using SaaSApp.Users.Domain.Entities;
using SaaSApp.Users.Infrastructure.Persistence;

namespace SaaSApp.Api.Tests;

/// <summary>
/// One admin role per organization, "Admin": the old owner role TenantAdmin ("Tenant Admin") is merged into it. Nothing creates
/// TenantAdmin any more, and a user or token that still carries the old name counts as Admin until the data is migrated.
/// </summary>
public class SingleAdminRoleTests
{
    [Theory]
    [InlineData("Admin", true)]
    [InlineData("admin", true)]
    [InlineData("TenantAdmin", true)]
    [InlineData("Tenant Admin", true)]
    [InlineData("Administrator", true)]
    [InlineData(" Admin ", true)]
    [InlineData("TenantUser", false)]
    [InlineData("ExternalUser", false)]
    [InlineData("Lawyers", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void IsAdminRole_KnowsEveryNameOfTheOneAdminRole(string? role, bool expected) =>
        Assert.Equal(expected, User.IsAdminRole(role));

    [Theory]
    [InlineData("TenantAdmin", "Admin")]
    [InlineData("Tenant Admin", "Admin")]
    [InlineData("Admin", "Admin")]
    [InlineData("TenantUser", "Business User")]
    [InlineData("Lawyers", "Lawyers")]
    public void NormalizeRole_TurnsTheOldOwnerRoleIntoAdmin(string role, string expected) =>
        Assert.Equal(expected, User.NormalizeRole(role));

    [Fact]
    public void AUser_IsNeverStoredWithTheOldOwnerRole()
    {
        var user = User.Create(Guid.NewGuid(), "owner@example.com", "Owner", User.RoleTenantAdmin);
        Assert.Equal(User.RoleAdmin, user.Role);

        var other = User.Create(Guid.NewGuid(), "user@example.com", "User", User.RoleTenantUser);
        other.Update(role: "Tenant Admin");
        Assert.Equal(User.RoleAdmin, other.Role);
    }

    [Fact]
    public void TheOldOwnerRole_IsReservedSoNobodyCreatesItAgain()
    {
        Assert.True(Role.IsReservedName("TenantAdmin"));
        Assert.True(Role.IsReservedName("Admin"));
    }

    [Theory]
    [InlineData("TenantAdmin")]
    [InlineData("Admin")]
    public void AToken_CarriesTheAdminRoleOnce(string storedRole)
    {
        var claims = EzofisAuthService.BuildClaims(Guid.NewGuid(), "a@example.com", "A", storedRole, Guid.NewGuid());

        Assert.Equal(new[] { "Admin" }, claims.Where(c => c.Type == "role").Select(c => c.Value).ToArray());
        Assert.True(new ClaimsPrincipal(new ClaimsIdentity(claims, "test", "name", "role")).IsInRole("Admin"));
    }

    [Theory]
    [InlineData("TenantAdmin", "Admin")]
    [InlineData("Tenant Admin", "Admin")]
    [InlineData(" Admin ", "Admin")]
    [InlineData("TenantUser", "Business User")]
    [InlineData(null, null)]
    public void TheCatalog_StoresTheOldOwnerRoleAsAdmin(string? role, string? expected) =>
        Assert.Equal(expected, UserTenantRegistry.CatalogRole(role));

    // ---- Against a real Postgres: runs only when AB_TEST_PG holds an admin connection string; each test gets its own scratch database.

    private static readonly string? Pg = Environment.GetEnvironmentVariable("AB_TEST_PG");

    private sealed class Db : IAsyncDisposable
    {
        public Guid Tenant { get; } = Guid.NewGuid();
        public string Name { get; } = "single_admin_" + Guid.NewGuid().ToString("N")[..12];
        public string Conn => new NpgsqlConnectionStringBuilder(Pg!) { Database = Name }.ConnectionString;

        public UsersDbContext NewContext()
        {
            var b = new DbContextOptionsBuilder<UsersDbContext>();
            b.UseNpgsql(Conn, n => n.MigrationsHistoryTable("__EFMigrationsHistory", UsersDbContext.SchemaName));
            b.ConfigureWarnings(w => w.Ignore(RelationalEventId.PendingModelChangesWarning));
            return new UsersDbContext(b.Options, new StaticTenantProvider(Tenant));
        }

        public static async Task<Db> CreateAsync()
        {
            var db = new Db();
            await using (var admin = new NpgsqlConnection(Pg))
            {
                await admin.OpenAsync();
                await using var cmd = new NpgsqlCommand($"CREATE DATABASE \"{db.Name}\"", admin);
                await cmd.ExecuteNonQueryAsync();
            }

            await using var ctx = db.NewContext();
            await ctx.Database.MigrateAsync();
            await UsersSchemaEnsurer.EnsureExtendedUserColumnsAsync(ctx);
            await UsersSchemaEnsurer.EnsureGroupsTablesAsync(ctx);
            await UsersSchemaEnsurer.EnsurePermissionCategoriesAsync(ctx);
            await UsersSchemaEnsurer.EnsureRoleMenusTablesAsync(ctx);
            return db;
        }

        public async ValueTask DisposeAsync()
        {
            NpgsqlConnection.ClearAllPools();
            await using var admin = new NpgsqlConnection(Pg);
            await admin.OpenAsync();
            await using var cmd = new NpgsqlCommand($"DROP DATABASE IF EXISTS \"{Name}\" WITH (FORCE)", admin);
            await cmd.ExecuteNonQueryAsync();
        }

        public async Task EnsureAsync()
        {
            await using var ctx = NewContext();
            await BuiltinRoleProvisioning.EnsureAsync(ctx, Tenant);
        }

        public async Task<Guid> AddUserAsync(string email, string role)
        {
            await using var ctx = NewContext();
            var user = User.Create(Tenant, email, email, role);
            await ctx.Users.AddAsync(user);
            await ctx.SaveChangesAsync();
            return user.Id;
        }

        public async Task RawAsync(string sql)
        {
            await using var c = new NpgsqlConnection(Conn);
            await c.OpenAsync();
            await using var cmd = new NpgsqlCommand(sql, c);
            await cmd.ExecuteNonQueryAsync();
        }

        public async Task<T?> ScalarAsync<T>(string sql)
        {
            await using var c = new NpgsqlConnection(Conn);
            await c.OpenAsync();
            await using var cmd = new NpgsqlCommand(sql, c);
            var v = await cmd.ExecuteScalarAsync();
            return v is null or DBNull ? default : (T)v;
        }

        public Task<string[]> RolesOfAsync(Guid userId) =>
            ListAsync($"""
                SELECT r."Name" FROM users."UserRoles" ur JOIN users."Roles" r ON r."Id" = ur."RoleId"
                WHERE ur."UserId" = '{userId}' AND r."IsDeleted" = false ORDER BY 1
                """);

        public Task<string[]> LiveRoleNamesAsync() =>
            ListAsync("""SELECT "Name" FROM users."Roles" WHERE "IsDeleted" = false ORDER BY 1""");

        private async Task<string[]> ListAsync(string sql)
        {
            await using var c = new NpgsqlConnection(Conn);
            await c.OpenAsync();
            await using var cmd = new NpgsqlCommand(sql, c);
            await using var r = await cmd.ExecuteReaderAsync();
            var list = new List<string>();
            while (await r.ReadAsync())
                list.Add(r.GetString(0));
            return list.ToArray();
        }
    }

    private static string RepoFile(string relative)
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null && !File.Exists(Path.Combine(dir.FullName, relative)))
            dir = dir.Parent;
        return dir == null ? throw new FileNotFoundException(relative) : Path.Combine(dir.FullName, relative);
    }

    [Fact]
    public async Task ANewOrganization_HasOneAdminRole_AndTheSignupAdminGetsMcpAsSoonAsAdminIsTicked()
    {
        if (Pg == null) return;
        await using var db = await Db.CreateAsync();
        var owner = await db.AddUserAsync("owner@example.com", User.RoleAdmin);
        await db.EnsureAsync();

        var names = await db.LiveRoleNamesAsync();
        Assert.Contains("Admin", names);
        Assert.DoesNotContain("TenantAdmin", names);
        Assert.Equal(new[] { "Admin" }, await db.RolesOfAsync(owner));

        // Settings > MCP: ticking Admin gives the signup admin MCP at once.
        Assert.False(await McpStore.HasPermissionAsync(db.Conn, "owner@example.com", default));
        var adminId = (await db.ScalarAsync<Guid>("""SELECT "Id" FROM users."Roles" WHERE "Name" = 'Admin'"""));
        await McpStore.SetRolesAsync(db.Conn, db.Tenant, new[] { adminId }, default);
        Assert.True(await McpStore.HasPermissionAsync(db.Conn, "owner@example.com", default));
    }

    [Fact]
    public async Task AnOrganizationNotMigratedYet_LinksItsOwnerToAdmin_AndTheScriptRemovesTheOldRoles()
    {
        if (Pg == null) return;
        await using var db = await Db.CreateAsync();
        await db.EnsureAsync();

        // The state before the merge: the owner is in TenantAdmin (which alone has "Use MCP"), plus a custom "Tenant Admin".
        var owner = await db.AddUserAsync("owner@example.com", User.RoleAdmin);
        await db.RawAsync($"""
            UPDATE users."Users" SET "Role" = 'TenantAdmin' WHERE "Id" = '{owner}';
            INSERT INTO users."Roles" ("Id", "TenantId", "Name", "Description", "CreatedAtUtc", "IsDeleted")
            VALUES ('11111111-1111-1111-1111-111111111111', '{db.Tenant}', 'TenantAdmin', 'Tenant owner.', now(), false),
                   ('22222222-2222-2222-2222-222222222222', '{db.Tenant}', 'Tenant Admin', 'Custom role', now(), false);
            INSERT INTO users."RolePermissions" ("RoleId", "PermissionKey", "TenantId")
            VALUES ('11111111-1111-1111-1111-111111111111', 'mcp', '{db.Tenant}');
            DELETE FROM users."UserRoles" WHERE "UserId" = '{owner}';
            INSERT INTO users."UserRoles" ("RoleId", "UserId", "TenantId")
            VALUES ('11111111-1111-1111-1111-111111111111', '{owner}', '{db.Tenant}');
            """);
        Assert.True(await McpStore.HasPermissionAsync(db.Conn, "owner@example.com", default));

        // The API's role sync already puts a TenantAdmin user in Admin.
        await db.EnsureAsync();
        Assert.Contains("Admin", await db.RolesOfAsync(owner));

        await db.RawAsync(await File.ReadAllTextAsync(RepoFile("services/api/scripts/postgres/MergeTenantAdminIntoAdmin.sql")));

        Assert.Equal(new[] { "Admin" }, await db.RolesOfAsync(owner));
        var names = await db.LiveRoleNamesAsync();
        Assert.DoesNotContain("TenantAdmin", names);
        Assert.DoesNotContain("Tenant Admin", names);
        Assert.Equal("Admin", await db.ScalarAsync<string>($"""SELECT "Role" FROM users."Users" WHERE "Id" = '{owner}'"""));
        // "Use MCP" moved onto Admin, so the owner keeps MCP.
        Assert.True(await McpStore.HasPermissionAsync(db.Conn, "owner@example.com", default));

        // A second run changes nothing and does not fail.
        await db.RawAsync(await File.ReadAllTextAsync(RepoFile("services/api/scripts/postgres/MergeTenantAdminIntoAdmin.sql")));
        Assert.Equal(new[] { "Admin" }, await db.RolesOfAsync(owner));
    }
}
