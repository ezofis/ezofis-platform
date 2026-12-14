using System.Reflection;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using SaaSApp.Api.Services;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Domain.Entities;

namespace SaaSApp.Api.Tests;

/// <summary>Which accounts may sign in with a password.</summary>
public class PasswordLoginMethodTests
{
    private const string Email = "user@example.com";
    private const string Password = "test-password";
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");

    [Theory]
    [InlineData("MS Entra ID", "Ezofis", "Microsoft")]
    [InlineData("MICROSOFT", "Ezofis", "Microsoft")]
    [InlineData("Office365", null, "Microsoft")]
    [InlineData("GoogleSSO", "Ezofis", "Google")]
    [InlineData(" google ", "Ezofis", "Google")]
    [InlineData(null, "Office365", "Microsoft")]
    [InlineData("", "Google", "Google")]
    public async Task AProviderAccount_IsRefused_EvenWithItsOldPassword(string? loginType, string? strategy, string provider)
    {
        var ex = await Assert.ThrowsAsync<UnauthorizedAccessException>(() => Login(NewUser(loginType, strategy), Password));

        Assert.Equal($"You should login with {provider}.", ex.Message);
    }

    [Theory]
    [InlineData("Password", "Ezofis")]
    [InlineData("EZOFIS", "Ezofis")]
    [InlineData("LDAP/AD", "Ezofis")]
    [InlineData(null, null)]
    [InlineData("", "Ezofis")]
    // Moved back to Password: the old strategy must not lock the user out.
    [InlineData("Password", "Office365")]
    [InlineData("EZOFIS", "Google")]
    public async Task EveryOtherAccount_StillSignsInWithItsPassword(string? loginType, string? strategy)
    {
        // Two-step users stop at the code step, which proves the password was accepted.
        var user = NewUser(loginType, strategy, twoFactor: true);

        Assert.IsType<LoginRequiresTwoFactor>(await Login(user, Password));
        var ex = await Assert.ThrowsAsync<UnauthorizedAccessException>(() => Login(user, "wrong"));
        Assert.Equal("Invalid email or password.", ex.Message);
    }

    private static User NewUser(string? loginType, string? strategy, bool twoFactor = false)
    {
        var user = User.Create(Tenant, Email, "User", "User", authStrategy: strategy, loginType: loginType,
            twoFactorAuthentication: twoFactor, mfaMethods: "Email OTP");
        user.SetPasswordHash(BCrypt.Net.BCrypt.HashPassword(Password, 4));
        return user;
    }

    private static Task<LoginResult> Login(User user, string password)
    {
        var users = Stub<IUserRepository>((nameof(IUserRepository.GetByEmailAsync), Task.FromResult<User?>(user)));
        var otp = Stub<ILoginEmailOtpService>((nameof(ILoginEmailOtpService.SendLoginOtpAsync), Task.FromResult("12345678")));
        using var cache = new MemoryCache(new MemoryCacheOptions());
        // Only what a sign-in up to the code step uses; anything else fails the test.
        var service = new EzofisAuthService(users, null!, null!, null!, null!, otp, null!, cache,
            new ConfigurationBuilder().Build(), null!, null!, null!);
        return service.LoginAsync(user.Email, password, Tenant);
    }

    private static T Stub<T>(params (string Method, object Result)[] replies) where T : class
    {
        var proxy = DispatchProxy.Create<T, Replies>();
        ((Replies)(object)proxy).Map = replies.ToDictionary(r => r.Method, r => r.Result);
        return proxy;
    }

    public class Replies : DispatchProxy
    {
        internal Dictionary<string, object> Map { get; set; } = [];

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
            Map.TryGetValue(targetMethod!.Name, out var reply)
                ? reply
                : throw new InvalidOperationException($"{targetMethod.Name} was not expected.");
    }
}
