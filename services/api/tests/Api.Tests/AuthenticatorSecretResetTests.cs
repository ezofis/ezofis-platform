using System.Reflection;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using OtpNet;
using SaaSApp.Api.Services;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Domain.Entities;
using Xunit;

namespace Api.Tests;

/// <summary>
/// An authenticator secret saved with an encryption key this server no longer has
/// (another container's keys, or keys lost on a redeploy) must not fail sign-in with a 500.
/// </summary>
public sealed class AuthenticatorSecretResetTests
{
    [Fact]
    public void Reset_keeps_two_factor_on_and_asks_to_link_the_app_again()
    {
        var user = User.Create(Guid.NewGuid(), "user@example.com", "Test User", "User");
        user.EnableTwoFactor("encrypted-secret");

        user.ResetAuthenticatorSecret();

        Assert.True(user.TwoFactorAuthentication);
        Assert.Equal(User.MfaMethodAuthenticatorOtp, user.MfaMethods);
        Assert.Null(user.TotpSecretEncrypted);
    }

    [Fact]
    public async Task A_secret_from_other_keys_is_reset_and_reported_as_unauthorized()
    {
        var (user, secret) = UserWithSecret(new EphemeralDataProtectionProvider());
        var (service, repository, unitOfWork) = CreateService(user, new EphemeralDataProtectionProvider());

        var ex = await Assert.ThrowsAsync<UnauthorizedAccessException>(
            () => service.VerifyAsync(user.Id.ToString(), CodeFor(secret)));

        Assert.Equal(TwoFactorService.AuthenticatorResetMessage, ex.Message);
        Assert.Null(user.TotpSecretEncrypted);
        Assert.True(user.TwoFactorAuthentication);
        Assert.Equal(User.MfaMethodAuthenticatorOtp, user.MfaMethods);
        Assert.Equal(1, repository.Updates);
        Assert.Equal(1, unitOfWork.Saves);
    }

    [Fact]
    public async Task A_secret_from_the_same_keys_still_verifies()
    {
        var keys = new EphemeralDataProtectionProvider();
        var (user, secret) = UserWithSecret(keys);
        var (service, repository, _) = CreateService(user, keys);

        Assert.True(await service.VerifyAsync(user.Id.ToString(), CodeFor(secret)));
        Assert.NotNull(user.TotpSecretEncrypted);
        Assert.Equal(0, repository.Updates);
    }

    private static (User User, byte[] Secret) UserWithSecret(IDataProtectionProvider keys)
    {
        var secret = KeyGeneration.GenerateRandomKey(20);
        var user = User.Create(Guid.NewGuid(), "user@example.com", "Test User", "User");
        user.EnableTwoFactor(keys.CreateProtector("Ezofis.Totp").Protect(Convert.ToBase64String(secret)));
        return (user, secret);
    }

    private static string CodeFor(byte[] secret) => new Totp(secret, step: 30).ComputeTotp();

    private static (TwoFactorService Service, FakeUserRepository Repository, FakeUnitOfWork UnitOfWork) CreateService(
        User user, IDataProtectionProvider keys)
    {
        var repositoryProxy = DispatchProxy.Create<IUserRepository, FakeUserRepository>();
        var repository = (FakeUserRepository)(object)repositoryProxy;
        repository.User = user;
        var unitOfWork = new FakeUnitOfWork();
        var services = new ServiceCollection().AddSingleton<IUnitOfWork>(unitOfWork).BuildServiceProvider();

        var service = new TwoFactorService(
            repositoryProxy,
            services,
            null!,
            null!,
            new HttpContextAccessor(),
            new MemoryCache(new MemoryCacheOptions()),
            keys,
            NullLogger<TwoFactorService>.Instance);
        return (service, repository, unitOfWork);
    }

    /// <summary>Answers only the two calls VerifyAsync makes; anything else fails the test.</summary>
    public class FakeUserRepository : DispatchProxy
    {
        public User? User { get; set; }
        public int Updates { get; private set; }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            switch (targetMethod?.Name)
            {
                case nameof(IUserRepository.GetByIdAsync):
                    return Task.FromResult(User);
                case nameof(IUserRepository.Update):
                    Updates++;
                    return null;
                default:
                    throw new NotSupportedException(targetMethod?.Name);
            }
        }
    }

    public sealed class FakeUnitOfWork : IUnitOfWork
    {
        public int Saves { get; private set; }

        public Task SaveChangesAsync(CancellationToken cancellationToken = default)
        {
            Saves++;
            return Task.CompletedTask;
        }
    }
}
