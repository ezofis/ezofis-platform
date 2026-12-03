using OtpNet;
using SaaSApp.Api.Services;
using Xunit;

namespace Api.Tests;

/// <summary>First sign-in with an authenticator an admin chose: the QR code it shows.</summary>
public sealed class SignInAuthenticatorSetupTests
{
    // CreateSetup uses none of the service's dependencies.
    private static TwoFactorService NewService() =>
        new(null!, null!, null!, null!, null!, null!, null!, null!);

    [Fact]
    public void Setup_names_the_account_by_email_and_carries_the_key()
    {
        var setup = NewService().CreateSetup("user@example.com");

        Assert.StartsWith("otpauth://totp/Ezofis:user%40example.com?", setup.QrCodeUri);
        Assert.Contains("secret=" + setup.ManualEntryKey, setup.QrCodeUri);
        Assert.DoesNotContain("=", setup.ManualEntryKey);
    }

    [Fact]
    public void The_key_produces_codes_an_authenticator_app_would_show()
    {
        var setup = NewService().CreateSetup("user@example.com");
        var totp = new Totp(Base32Encoding.ToBytes(setup.ManualEntryKey), step: 30);

        Assert.True(totp.VerifyTotp(totp.ComputeTotp(), out _, new VerificationWindow(1, 1)));
    }

    [Fact]
    public void Each_setup_gets_a_new_key()
    {
        var service = NewService();
        Assert.NotEqual(service.CreateSetup("a@example.com").ManualEntryKey, service.CreateSetup("a@example.com").ManualEntryKey);
    }
}
