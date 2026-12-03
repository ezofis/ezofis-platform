using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Api.Tests;

/// <summary>
/// The Agent Builder tenant allow-list is read the same way by the screens, releases and signup (<see cref="AgentBuilderOptions"/>) as by
/// the engine that runs agent steps (<see cref="AgentBuilderFlag"/>), whichever form the setting has. Before, a comma-separated app setting
/// (<c>AgentBuilder__TenantIds=id1,id2</c>) meant "every tenant" to the screens and releases but "only these" to the engine, so a new tenant
/// got AP Invoice installed and then every run was refused ("Agent Builder is not enabled for this tenant").
/// </summary>
public class AgentBuilderTenantListTests
{
    private static readonly Guid A = Guid.Parse("11111111-1111-4111-8111-111111111111");
    private static readonly Guid B = Guid.Parse("22222222-2222-4222-8222-222222222222");
    private static readonly Guid Other = Guid.Parse("33333333-3333-4333-8333-333333333333");

    private static (AgentBuilderOptions Options, IConfiguration Config) Build(Dictionary<string, string?> values)
    {
        values["AgentBuilder:Enabled"] = "true";
        var config = new ConfigurationBuilder().AddInMemoryCollection(values).Build();
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddAgentBuilderAccess(config);
        using var provider = services.BuildServiceProvider();
        return (provider.GetRequiredService<IOptions<AgentBuilderOptions>>().Value, config);
    }

    public static TheoryData<string, Dictionary<string, string?>> Forms => new()
    {
        { "comma-separated app setting", new() { ["AgentBuilder:TenantIds"] = $"{A}, {B}" } },
        { "array (appsettings.json / __0 __1)", new() { ["AgentBuilder:TenantIds:0"] = A.ToString(), ["AgentBuilder:TenantIds:1"] = B.ToString() } },
    };

    [Theory]
    [MemberData(nameof(Forms))]
    public void AnAllowList_LetsInOnlyTheListedTenants_ExactlyAsTheEngine(string form, Dictionary<string, string?> values)
    {
        var (options, config) = Build(values);
        foreach (var tenant in new[] { A, B, Other })
            Assert.True(options.IsTenantAllowed(tenant) == AgentBuilderFlag.IsEnabled(config, tenant), $"{form}: {tenant}");
        Assert.True(options.IsTenantAllowed(A));
        Assert.True(options.IsTenantAllowed(B));
        Assert.False(options.IsTenantAllowed(Other));
    }

    [Fact]
    public void NoAllowList_MeansEveryTenant_ForBoth()
    {
        var (options, config) = Build(new() { ["AgentBuilder:TenantIds"] = "" });
        Assert.True(options.IsTenantAllowed(Other));
        Assert.True(AgentBuilderFlag.IsEnabled(config, Other));
    }

    [Fact]
    public void ReadTenantIds_SplitsAnEntryThatHoldsSeveralIds()
    {
        Assert.Equal(new[] { "a", "b", "c" }, AgentBuilderOptions.ReadTenantIds(new[] { "a, b", "c" }, null));
        Assert.Equal(new[] { "x", "y" }, AgentBuilderOptions.ReadTenantIds(Array.Empty<string>(), " x ,y,"));
        Assert.Empty(AgentBuilderOptions.ReadTenantIds(null, "  "));
    }
}
