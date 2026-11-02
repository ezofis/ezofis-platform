using SaaSApp.SharedKernel.Security;

namespace SaaSApp.Api.Tests;

public class PilotUserBypassTests
{
    [Theory]
    [InlineData(null, true)]            // not configured: on, so nothing changes by default
    [InlineData("", true)]
    [InlineData("   ", true)]
    [InlineData("true", true)]
    [InlineData("TRUE", true)]
    [InlineData("garbage", true)]       // unreadable: stay on rather than silently locking the AI out
    [InlineData("false", false)]
    [InlineData(" False ", false)]
    public void Switch_IsOnUnlessExplicitlyFalse(string? configured, bool expected)
    {
        Assert.Equal(expected, PilotUserBypass.IsEnabled(configured));
    }

    [Theory]
    [InlineData("pilot@ezofis.com", "pilot@ezofis.com", true, true)]
    [InlineData("  PILOT@EZOFIS.COM ", "pilot@ezofis.com", true, true)]     // case and spaces ignored
    [InlineData("pilot@ezofis.com", " Pilot@Ezofis.com ", true, true)]
    [InlineData("pilot@ezofis.com", "pilot@ezofis.com", false, false)]      // switch off: the email grants nothing
    [InlineData("someone@example.com", "pilot@ezofis.com", true, false)]
    [InlineData("pilot@ezofis.com.evil.com", "pilot@ezofis.com", true, false)]   // exact match only
    [InlineData("xpilot@ezofis.com", "pilot@ezofis.com", true, false)]
    [InlineData(null, "pilot@ezofis.com", true, false)]
    [InlineData("pilot@ezofis.com", null, true, false)]                      // nothing configured to compare with
    [InlineData("pilot@ezofis.com", "  ", true, false)]
    public void Applies_OnlyForTheExactPilotEmail_AndOnlyWhileTheSwitchIsOn(
        string? email, string? pilot, bool enabled, bool expected)
    {
        Assert.Equal(expected, PilotUserBypass.Applies(email, pilot, enabled));
    }

    [Theory]
    [InlineData(null, "pilot@ezofis.com")]
    [InlineData("", "pilot@ezofis.com")]
    [InlineData("  ", "pilot@ezofis.com")]
    [InlineData(" pilot2@ezofis.com ", "pilot2@ezofis.com")]
    public void ResolvePilotEmail_UsesTheConfiguredAddressOrTheDefault(string? configured, string expected)
    {
        Assert.Equal(expected, PilotUserBypass.ResolvePilotEmail(configured));
    }

    [Fact]
    public void ConfigKey_IsTheDocumentedSetting()
    {
        Assert.Equal("ServiceAuth:AllowPilotEmailBypass", PilotUserBypass.ConfigKey);
    }
}
