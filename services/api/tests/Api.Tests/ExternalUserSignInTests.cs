using System.Reflection;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using SaaSApp.Api.Services;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Domain.Entities;

namespace SaaSApp.Api.Tests;

/// <summary>
/// External users (share and sign-request guests) do not use the app: the password and Google / Microsoft sign-in
/// refuse them, unless the password sign-in carries the token of a link that was sent to their own email.
/// </summary>
public class ExternalUserSignInTests
{
    private const string Email = "guest@example.com";
    private const string Password = "test-password";
    private const string Refused = "This account can only open what was shared with it. Use the link you were sent.";
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid OtherTenant = Guid.Parse("22222222-2222-2222-2222-222222222222");

    [Fact]
    public async Task APasswordSignIn_WithoutALink_IsRefused()
    {
        var ex = await Assert.ThrowsAsync<UnauthorizedAccessException>(() => Login(Guest()));

        Assert.Equal(Refused, ex.Message);
    }

    [Fact]
    public async Task APasswordSignIn_WithAShareTokenForTheirEmail_GoesThrough()
    {
        var result = await Login(Guest(), shareToken: "share-1", share: Share(Email, Tenant));

        Assert.IsType<LoginRequiresTwoFactor>(result);
    }

    [Fact]
    public async Task APasswordSignIn_WithASignInviteForTheirEmail_GoesThrough()
    {
        var result = await Login(Guest(), signInviteToken: "invite-1", invite: Invite(Email, Tenant));

        Assert.IsType<LoginRequiresTwoFactor>(result);
    }

    [Fact]
    public async Task AShareTokenSentToSomeoneElse_IsRefused()
    {
        var ex = await Assert.ThrowsAsync<UnauthorizedAccessException>(
            () => Login(Guest(), shareToken: "share-1", share: Share("someone.else@example.com", Tenant)));

        Assert.Equal(Refused, ex.Message);
    }

    [Fact]
    public async Task AShareTokenOfAnotherOrganization_IsRefused()
    {
        var ex = await Assert.ThrowsAsync<UnauthorizedAccessException>(
            () => Login(Guest(), shareToken: "share-1", share: Share(Email, OtherTenant)));

        Assert.Equal(Refused, ex.Message);
    }

    [Fact]
    public async Task AnExpiredOrUnknownToken_IsRefused()
    {
        var ex = await Assert.ThrowsAsync<UnauthorizedAccessException>(
            () => Login(Guest(), shareToken: "share-1", share: null));

        Assert.Equal(Refused, ex.Message);
    }

    [Fact]
    public async Task ASignInviteSentToSomeoneElse_IsRefused()
    {
        var ex = await Assert.ThrowsAsync<UnauthorizedAccessException>(
            () => Login(Guest(), signInviteToken: "invite-1", invite: Invite("someone.else@example.com", Tenant)));

        Assert.Equal(Refused, ex.Message);
    }

    [Fact]
    public async Task ARealUser_NeedsNoToken()
    {
        var member = User.Create(Tenant, Email, "Member", User.RoleTenantUser, twoFactorAuthentication: true, mfaMethods: "Email OTP");
        member.SetPasswordHash(BCrypt.Net.BCrypt.HashPassword(Password, 4));

        Assert.IsType<LoginRequiresTwoFactor>(await Login(member));
    }

    [Fact]
    public async Task GoogleAndMicrosoftSignIn_IsRefused_ForAnExternalUser()
    {
        var users = Stub<IUserRepository>((nameof(IUserRepository.GetByEmailAsync), Task.FromResult<User?>(Guest())));
        var verifier = Stub<ISocialTokenVerifier>((nameof(ISocialTokenVerifier.VerifyAsync), Task.CompletedTask));
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var service = new EzofisAuthService(users, null!, null!, null!, null!, null!, null!, cache,
            new ConfigurationBuilder().Build(), null!, verifier, null!);

        var ex = await Assert.ThrowsAsync<UnauthorizedAccessException>(
            () => service.SocialLoginAsync(Email, "google", Tenant, new SocialProof("id-token", null)));

        Assert.Equal(Refused, ex.Message);
    }

    private static User Guest()
    {
        var user = User.Create(Tenant, Email, "Guest", User.RoleExternalUser, twoFactorAuthentication: true, mfaMethods: "Email OTP");
        user.SetPasswordHash(BCrypt.Net.BCrypt.HashPassword(Password, 4));
        return user;
    }

    private static RepositoryItemSharePreviewDto Share(string recipient, Guid tenant) =>
        new("share-1", tenant, Guid.NewGuid(), null, null, null, recipient, DateTime.UtcNow.AddDays(1),
            true, false, null, [], null, false, null);

    private static SignRequestInvitePreviewDto Invite(string recipient, Guid tenant) =>
        new("invite-1", Guid.NewGuid(), tenant, Guid.NewGuid(), Guid.NewGuid(), null, null, "Sender",
            "sender@example.com", recipient, "Sequential", 1, 1, "Pending", "Pending", DateTime.UtcNow.AddDays(1),
            true, false, null, [], null, null);

    private static Task<LoginResult> Login(
        User user,
        string? shareToken = null,
        RepositoryItemSharePreviewDto? share = null,
        string? signInviteToken = null,
        SignRequestInvitePreviewDto? invite = null)
    {
        var users = Stub<IUserRepository>((nameof(IUserRepository.GetByEmailAsync), Task.FromResult<User?>(user)));
        var shares = Stub<IRepositoryItemShareService>(
            (nameof(IRepositoryItemShareService.GetPreviewAsync), Task.FromResult<RepositoryItemSharePreviewDto?>(share)));
        var signRequests = Stub<IRepositorySignRequestService>(
            (nameof(IRepositorySignRequestService.GetInvitePreviewAsync), Task.FromResult<SignRequestInvitePreviewDto?>(invite)));
        var otp = Stub<ILoginEmailOtpService>((nameof(ILoginEmailOtpService.SendLoginOtpAsync), Task.FromResult("12345678")));
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var service = new EzofisAuthService(users, null!, shares, signRequests, null!, otp, null!, cache,
            new ConfigurationBuilder().Build(), null!, null!, null!);
        return service.LoginAsync(user.Email, Password, Tenant, shareToken: shareToken, signInviteToken: signInviteToken);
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
