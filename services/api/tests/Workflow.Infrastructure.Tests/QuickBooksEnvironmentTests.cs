using System.Text.Json;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>A QuickBooks connector without an environment uses the provider row's (sandbox on nonprod).</summary>
public sealed class QuickBooksEnvironmentTests
{
    private static string? Env(string? json) =>
        json is null ? null : JsonDocument.Parse(json).RootElement.GetProperty("environment").GetString();

    [Fact]
    public void Empty_connector_config_takes_the_provider_environment()
    {
        Assert.Equal("sandbox", Env(ConnectorOAuthService.WithQuickBooksEnvironment(null, "{\"environment\":\"sandbox\"}")));
        Assert.Equal("sandbox", Env(ConnectorOAuthService.WithQuickBooksEnvironment("", "{\"Environment\":\"sandbox\"}")));
    }

    [Fact]
    public void Connector_environment_wins_over_the_provider()
    {
        const string connector = "{\"environment\":\"production\"}";
        Assert.Equal(connector, ConnectorOAuthService.WithQuickBooksEnvironment(connector, "{\"environment\":\"sandbox\"}"));
    }

    [Fact]
    public void Other_connector_settings_are_kept()
    {
        var merged = ConnectorOAuthService.WithQuickBooksEnvironment("{\"minorversion\":\"75\"}", "{\"environment\":\"sandbox\"}");
        var root = JsonDocument.Parse(merged!).RootElement;
        Assert.Equal("sandbox", root.GetProperty("environment").GetString());
        Assert.Equal("75", root.GetProperty("minorversion").GetString());
    }

    [Fact]
    public void Nothing_set_anywhere_stays_unchanged_so_production_is_used()
    {
        Assert.Null(ConnectorOAuthService.WithQuickBooksEnvironment(null, null));
        Assert.Null(ConnectorOAuthService.WithQuickBooksEnvironment(null, "not json"));
        Assert.Equal("{}", ConnectorOAuthService.WithQuickBooksEnvironment("{}", ""));
    }
}
