using SaaSApp.Users.Domain.Entities;
using Xunit;

namespace Api.Tests;

/// <summary>Which second step sign-in asks for after the user turns two-factor sign in on or off.</summary>
public sealed class UserTwoFactorMethodTests
{
    private static User NewUser() =>
        User.Create(Guid.NewGuid(), "user@example.com", "Test User", "User");

    [Fact]
    public void Authenticator_sets_its_method_so_sign_in_asks_for_the_app_code()
    {
        var user = NewUser();
        user.EnableTwoFactor("encrypted-secret");

        Assert.True(user.TwoFactorAuthentication);
        Assert.Equal(User.MfaMethodAuthenticatorOtp, user.MfaMethods);
        Assert.False(user.UsesEmailTwoFactor);
    }

    [Fact]
    public void Email_replaces_an_authenticator_and_drops_its_secret()
    {
        var user = NewUser();
        user.EnableTwoFactor("encrypted-secret");
        user.EnableEmailTwoFactor();

        Assert.True(user.TwoFactorAuthentication);
        Assert.Equal(User.MfaMethodEmailOtp, user.MfaMethods);
        Assert.Null(user.TotpSecretEncrypted);
        Assert.True(user.UsesEmailTwoFactor);
    }

    [Fact]
    public void Authenticator_replaces_email()
    {
        var user = NewUser();
        user.EnableEmailTwoFactor();
        user.EnableTwoFactor("encrypted-secret");

        Assert.Equal(User.MfaMethodAuthenticatorOtp, user.MfaMethods);
        Assert.False(user.UsesEmailTwoFactor);
    }

    [Fact]
    public void Disable_clears_flag_secret_and_method()
    {
        var user = NewUser();
        user.EnableTwoFactor("encrypted-secret");
        user.DisableTwoFactor();

        Assert.False(user.TwoFactorAuthentication);
        Assert.Null(user.TotpSecretEncrypted);
        Assert.Null(user.MfaMethods);
    }
}

/// <summary>Text-message codes as the second step.</summary>
public sealed class UserSmsTwoFactorTests
{
    [Fact]
    public void Sms_replaces_an_authenticator_and_drops_its_secret()
    {
        var user = User.Create(Guid.NewGuid(), "user@example.com", "Test User", "User");
        user.EnableTwoFactor("encrypted-secret");
        user.EnableSmsTwoFactor();

        Assert.True(user.TwoFactorAuthentication);
        Assert.Equal(User.MfaMethodSmsOtp, user.MfaMethods);
        Assert.Null(user.TotpSecretEncrypted);
        Assert.True(user.UsesSmsTwoFactor);
        Assert.False(user.UsesEmailTwoFactor);
    }

    [Fact]
    public void Masked_number_shows_only_the_last_four_digits() =>
        Assert.Equal("•••• 7876", SaaSApp.Api.Services.LoginSmsOtpService.Mask("+919597707876"));
}
