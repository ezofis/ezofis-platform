using Microsoft.EntityFrameworkCore;
using Npgsql;
using SaaSApp.Api.Services.OAuth;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Which paired App or Sandbox the consent page may offer, against a real catalog. Runs only when <c>AB_TEST_PG</c> holds
/// an admin connection string of a TEST server; the test gets its own scratch database.
/// </summary>
public class OAuthEnvironmentsPostgresTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");

    private static string On(string database) => new NpgsqlConnectionStringBuilder(Admin!) { Database = database }.ConnectionString;

    private static async Task ExecAsync(string connectionString, string sql)
    {
        await using var c = new NpgsqlConnection(connectionString);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c);
        await cmd.ExecuteNonQueryAsync();
    }

    private sealed class Factory(string connectionString) : IDbContextFactory<CatalogDbContext>
    {
        public CatalogDbContext CreateDbContext() =>
            new(new DbContextOptionsBuilder<CatalogDbContext>().UseNpgsql(connectionString).Options);
    }

    private static Tenant NewTenant(string name, string environment, Guid? paired = null, bool active = true) => new()
    {
        Id = Guid.NewGuid(), Name = name, Environment = environment, PairedTenantId = paired, IsActive = active,
        ConnectionString = $"Host=localhost;Database={name.Replace(' ', '_')}", CreatedAtUtc = DateTime.UtcNow
    };

    private static UserTenant Member(Guid tenantId, string email) => new()
    {
        Id = Guid.NewGuid(), TenantId = tenantId, Email = email, Role = "Admin", CreatedAtUtc = DateTime.UtcNow
    };

    [Fact]
    public async Task Offers_only_the_paired_organization_the_person_belongs_to()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var name = "ab_oauthenv_" + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync(On("postgres"), $"CREATE DATABASE \"{name}\"");
        try
        {
            var factory = new Factory(On(name));
            await using (var db = factory.CreateDbContext())
                await db.Database.EnsureCreatedAsync();

            var app = NewTenant("Org", TenantEnvironment.Live);
            var sandbox = NewTenant("Org - SB", TenantEnvironment.Sandbox, paired: app.Id);
            app.PairedTenantId = sandbox.Id;
            // Paired on the sandbox row only (older data).
            var oldApp = NewTenant("Old", TenantEnvironment.Live);
            var oldSandbox = NewTenant("Old - SB", TenantEnvironment.Sandbox, paired: oldApp.Id);
            var lonely = NewTenant("Lonely", TenantEnvironment.Live);
            var offApp = NewTenant("Off", TenantEnvironment.Live);
            var offSandbox = NewTenant("Off - SB", TenantEnvironment.Sandbox, paired: offApp.Id, active: false);
            offApp.PairedTenantId = offSandbox.Id;
            await using (var db = factory.CreateDbContext())
            {
                db.Tenants.AddRange(app, sandbox, oldApp, oldSandbox, lonely, offApp, offSandbox);
                db.UserTenants.AddRange(
                    Member(app.Id, "me@example.com"), Member(sandbox.Id, "Me@Example.com"),
                    Member(app.Id, "app-only@example.com"),
                    Member(oldApp.Id, "me@example.com"), Member(oldSandbox.Id, "me@example.com"),
                    Member(lonely.Id, "me@example.com"),
                    Member(offApp.Id, "me@example.com"), Member(offSandbox.Id, "me@example.com"));
                await db.SaveChangesAsync();
            }

            var environments = new OAuthEnvironments(factory);

            var fromApp = await environments.PairedAsync(app.Id, "me@example.com", default);
            Assert.Equal(sandbox.Id, fromApp!.TenantId);
            Assert.Equal(TenantEnvironment.Sandbox, fromApp.Environment);
            Assert.Equal("Org - SB", fromApp.Name);
            Assert.Contains("Database=Org_-_SB", fromApp.Connection);

            var fromSandbox = await environments.PairedAsync(sandbox.Id, "ME@example.com", default);
            Assert.Equal(app.Id, fromSandbox!.TenantId);
            Assert.Equal(TenantEnvironment.Live, fromSandbox.Environment);

            // Pair stored on one side only, found from both.
            Assert.Equal(oldSandbox.Id, (await environments.PairedAsync(oldApp.Id, "me@example.com", default))!.TenantId);
            Assert.Equal(oldApp.Id, (await environments.PairedAsync(oldSandbox.Id, "me@example.com", default))!.TenantId);

            // Not a member of the sandbox, no pair, an inactive pair, an unknown organization, no email.
            Assert.Null(await environments.PairedAsync(app.Id, "app-only@example.com", default));
            Assert.Null(await environments.PairedAsync(lonely.Id, "me@example.com", default));
            Assert.Null(await environments.PairedAsync(offApp.Id, "me@example.com", default));
            Assert.Null(await environments.PairedAsync(Guid.NewGuid(), "me@example.com", default));
            Assert.Null(await environments.PairedAsync(app.Id, " ", default));
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAsync(On("postgres"), $"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
        }
    }
}
