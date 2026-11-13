using Npgsql;
using SaaSApp.Catalog;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// The SLA pass visits every tenant database each minute. It must not keep a pooled connection per
/// tenant open afterwards (that filled the nonprod server with Postgres 53300 on 13 Nov).
/// </summary>
public sealed class WorkflowSlaPassConnectionTests
{
    private const string Tenant =
        "Host=db.example.com;Port=5432;Database=ezofis_Tenant_00000000;Username=someone;Password=not-a-real-secret;SSL Mode=Require";

    [Fact]
    public void Sla_pass_uses_an_unpooled_connection()
    {
        var pooled = TenantConnectionPool.Apply(Tenant, 5);

        var sla = new NpgsqlConnectionStringBuilder(WorkflowSlaBackgroundService.ForSlaPass(pooled));

        Assert.True(new NpgsqlConnectionStringBuilder(pooled).Pooling);
        Assert.False(sla.Pooling);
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
