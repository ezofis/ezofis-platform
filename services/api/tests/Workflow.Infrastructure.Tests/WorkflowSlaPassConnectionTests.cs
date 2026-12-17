using Npgsql;
using SaaSApp.Catalog;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// The SLA pass visits every tenant database each minute. It must not keep a connection per tenant open
/// afterwards (that filled the nonprod server with Postgres 53300 on 13 Nov), nor open a brand-new one for
/// every step (that used up the B1ms server's CPU credits in Dec): a pool of its own that closes quickly.
/// </summary>
public sealed class WorkflowSlaPassConnectionTests
{
    private const string Tenant =
        "Host=db.example.com;Port=5432;Database=ezofis_Tenant_00000000;Username=someone;Password=not-a-real-secret;SSL Mode=Require";

    [Fact]
    public void Sla_pass_uses_its_own_short_lived_pool()
    {
        var pooled = TenantConnectionPool.Apply(Tenant, 5);

        var sla = new NpgsqlConnectionStringBuilder(WorkflowSlaBackgroundService.ForSlaPass(pooled));

        Assert.True(sla.Pooling);
        Assert.Equal(0, sla.MinPoolSize);
        Assert.Equal(WorkflowSlaBackgroundService.PoolIdleSeconds, sla.ConnectionIdleLifetime);
        // Idle connections close well before the next pass (60 s), so a pass never leaves one per tenant open.
        Assert.True(sla.ConnectionIdleLifetime < 60);
        // A different string from the requests' pool, so the two pools stay apart.
        Assert.NotEqual(pooled, WorkflowSlaBackgroundService.ForSlaPass(pooled));
    }

    [Fact]
    public void Sla_pass_keeps_the_same_server_database_login_and_ssl()
    {
        var sla = new NpgsqlConnectionStringBuilder(
            WorkflowSlaBackgroundService.ForSlaPass(TenantConnectionPool.Apply(Tenant, 5)));

        Assert.Equal("db.example.com", sla.Host);
        Assert.Equal(5432, sla.Port);
        Assert.Equal("ezofis_Tenant_00000000", sla.Database);
        Assert.Equal("someone", sla.Username);
        Assert.Equal("not-a-real-secret", sla.Password);
        Assert.Equal(SslMode.Require, sla.SslMode);
    }

    [Fact]
    public void Requests_keep_their_pooled_string_unchanged()
    {
        var pooled = TenantConnectionPool.Apply(Tenant, 5);

        _ = WorkflowSlaBackgroundService.ForSlaPass(pooled);

        var builder = new NpgsqlConnectionStringBuilder(pooled);
        Assert.True(builder.Pooling);
        Assert.Equal(5, builder.MaxPoolSize);
    }
}
