using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Controllers.Auth;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.RefreshTokens;
using MsOptions = Microsoft.Extensions.Options.Options;

namespace SaaSApp.Api.Tests;

public class RefreshTokenServiceTests
{
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid OtherTenant = Guid.Parse("22222222-2222-2222-2222-222222222222");
    private static readonly Guid User = Guid.Parse("33333333-3333-3333-3333-333333333333");

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = new(2026, 11, 13, 9, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => Now;
        public void Advance(TimeSpan by) => Now = Now.Add(by);
    }

    private sealed class MemoryStore : IRefreshTokenStore
    {
        public List<RefreshTokenRecord> Rows { get; } = new();

        public Task InsertAsync(RefreshTokenRecord token, CancellationToken cancellationToken)
        {
            Rows.Add(token);
            return Task.CompletedTask;
        }

        public Task<RefreshTokenRecord?> FindByHashAsync(Guid tenantId, string tokenHash, CancellationToken cancellationToken) =>
            Task.FromResult(Rows.FirstOrDefault(r => r.TenantId == tenantId && r.TokenHash == tokenHash));

        public Task<bool> MarkRotatedAsync(Guid id, Guid replacedById, DateTime nowUtc, CancellationToken cancellationToken)
        {
            var i = Rows.FindIndex(r => r.Id == id && r.RevokedAtUtc is null);
            if (i < 0) return Task.FromResult(false);
            Rows[i] = Rows[i] with { RevokedAtUtc = nowUtc, LastUsedAtUtc = nowUtc, ReplacedById = replacedById };
            return Task.FromResult(true);
        }

        public Task RevokeAsync(Guid id, DateTime nowUtc, CancellationToken cancellationToken)
        {
            var i = Rows.FindIndex(r => r.Id == id && r.RevokedAtUtc is null);
            if (i >= 0) Rows[i] = Rows[i] with { RevokedAtUtc = nowUtc };
            return Task.CompletedTask;
        }

        public Task RevokeFamilyAsync(Guid tenantId, Guid familyId, DateTime nowUtc, CancellationToken cancellationToken)
        {
            for (var i = 0; i < Rows.Count; i++)
                if (Rows[i].TenantId == tenantId && Rows[i].FamilyId == familyId && Rows[i].RevokedAtUtc is null)
                    Rows[i] = Rows[i] with { RevokedAtUtc = nowUtc };
            return Task.CompletedTask;
        }
    }

    private static (RefreshTokenService Service, MemoryStore Store, Clock Clock) Create(bool enabled = true, int sliding = 30, int absolute = 90)
    {
        var store = new MemoryStore();
        var clock = new Clock();
        var options = MsOptions.Create(new RefreshTokenOptions { Enabled = enabled, SlidingDays = sliding, AbsoluteDays = absolute, ReuseGraceSeconds = 30 });
        return (new RefreshTokenService(store, options, clock), store, clock);
    }

    [Theory]
    [InlineData("MOBILE")]
    [InlineData("mobile")]
    [InlineData(" Mobile ")]
    public async Task Mobile_sign_in_gets_a_refresh_token_and_only_its_hash_is_stored(string loggedFrom)
    {
        var (service, store, _) = Create();

        var issued = await service.IssueForSignInAsync(Tenant, User, loggedFrom, "ua", "1.2.3.4", CancellationToken.None);

        Assert.NotNull(issued);
        Assert.True(issued!.Token.Length >= 43);
        Assert.Equal(30 * 24 * 3600, issued.ExpiresInSeconds);
        var row = Assert.Single(store.Rows);
        Assert.Equal(RefreshTokenService.Hash(issued.Token), row.TokenHash);
        Assert.DoesNotContain(store.Rows, r => r.TokenHash.Contains(issued.Token, StringComparison.Ordinal));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("WEB")]
    public async Task Web_sign_in_gets_no_refresh_token(string? loggedFrom)
    {
        var (service, store, _) = Create();

        Assert.Null(await service.IssueForSignInAsync(Tenant, User, loggedFrom, null, null, CancellationToken.None));
        Assert.Empty(store.Rows);
    }

    [Fact]
    public async Task Nothing_is_issued_or_accepted_while_refresh_tokens_are_off()
    {
        var (on, onStore, _) = Create();
        var issued = await on.IssueForSignInAsync(Tenant, User, "MOBILE", null, null, CancellationToken.None);
        var (off, offStore, _) = Create(enabled: false);

        Assert.Null(await off.IssueForSignInAsync(Tenant, User, "MOBILE", null, null, CancellationToken.None));
        Assert.Empty(offStore.Rows);
        Assert.Single(onStore.Rows);
        Assert.Null(await off.RotateAsync(Tenant, issued!.Token, null, null, CancellationToken.None));
    }

    [Fact]
    public async Task Refresh_rotates_the_token_and_the_old_one_stops_working()
    {
        var (service, _, clock) = Create();
        var first = await service.IssueForSignInAsync(Tenant, User, "MOBILE", null, null, CancellationToken.None);

        clock.Advance(TimeSpan.FromDays(10));
        var rotation = await service.RotateAsync(Tenant, first!.Token, null, null, CancellationToken.None);

        Assert.NotNull(rotation);
        Assert.Equal(User, rotation!.UserId);
        Assert.NotEqual(first.Token, rotation.Next.Token);
        Assert.Equal(30 * 24 * 3600, rotation.Next.ExpiresInSeconds); // sliding: 30 more days from now

        clock.Advance(TimeSpan.FromMinutes(5)); // past the grace period
        Assert.Null(await service.RotateAsync(Tenant, first.Token, null, null, CancellationToken.None));
    }

    [Fact]
    public async Task Reusing_an_old_token_ends_the_whole_sign_in()
    {
        var (service, store, clock) = Create();
        var first = await service.IssueForSignInAsync(Tenant, User, "MOBILE", null, null, CancellationToken.None);
        var second = await service.RotateAsync(Tenant, first!.Token, null, null, CancellationToken.None);

        clock.Advance(TimeSpan.FromMinutes(5));
        Assert.Null(await service.RotateAsync(Tenant, first.Token, null, null, CancellationToken.None)); // a copied token

        Assert.All(store.Rows, r => Assert.NotNull(r.RevokedAtUtc));
        Assert.Null(await service.RotateAsync(Tenant, second!.Next.Token, null, null, CancellationToken.None));
    }

    [Fact]
    public async Task A_retry_within_the_grace_period_fails_but_keeps_the_new_token()
    {
        var (service, _, clock) = Create();
        var first = await service.IssueForSignInAsync(Tenant, User, "MOBILE", null, null, CancellationToken.None);
        var second = await service.RotateAsync(Tenant, first!.Token, null, null, CancellationToken.None);

        clock.Advance(TimeSpan.FromSeconds(5));
        Assert.Null(await service.RotateAsync(Tenant, first.Token, null, null, CancellationToken.None));

        Assert.NotNull(await service.RotateAsync(Tenant, second!.Next.Token, null, null, CancellationToken.None));
    }

    [Fact]
    public async Task An_unused_token_expires_after_the_sliding_period()
    {
        var (service, _, clock) = Create();
        var first = await service.IssueForSignInAsync(Tenant, User, "MOBILE", null, null, CancellationToken.None);

        clock.Advance(TimeSpan.FromDays(31));

        Assert.Null(await service.RotateAsync(Tenant, first!.Token, null, null, CancellationToken.None));
    }

    [Fact]
    public async Task Regular_use_cannot_go_past_the_absolute_limit()
    {
        var (service, _, clock) = Create(sliding: 30, absolute: 90);
        var token = (await service.IssueForSignInAsync(Tenant, User, "MOBILE", null, null, CancellationToken.None))!.Token;

        for (var day = 0; day < 3; day++)
        {
            clock.Advance(TimeSpan.FromDays(29));
            var r = await service.RotateAsync(Tenant, token, null, null, CancellationToken.None);
            Assert.NotNull(r);
            token = r!.Next.Token;
            Assert.True(r.Next.ExpiresInSeconds <= (90 - 29 * (day + 1)) * 24 * 3600);
        }

        clock.Advance(TimeSpan.FromDays(4)); // day 91
        Assert.Null(await service.RotateAsync(Tenant, token, null, null, CancellationToken.None));
    }

    [Fact]
    public async Task A_token_only_works_in_its_own_organization()
    {
        var (service, _, _) = Create();
        var first = await service.IssueForSignInAsync(Tenant, User, "MOBILE", null, null, CancellationToken.None);

        Assert.Null(await service.RotateAsync(OtherTenant, first!.Token, null, null, CancellationToken.None));
        Assert.NotNull(await service.RotateAsync(Tenant, first.Token, null, null, CancellationToken.None));
    }

    [Fact]
    public async Task Sign_out_ends_the_sign_in_and_unknown_tokens_are_ignored()
    {
        var (service, _, _) = Create();
        var first = await service.IssueForSignInAsync(Tenant, User, "MOBILE", null, null, CancellationToken.None);
        var second = await service.RotateAsync(Tenant, first!.Token, null, null, CancellationToken.None);

        await service.RevokeAsync(Tenant, "not-a-token", CancellationToken.None);
        await service.RevokeAsync(Tenant, second!.Next.Token, CancellationToken.None);

        Assert.Null(await service.RotateAsync(Tenant, second.Next.Token, null, null, CancellationToken.None));
    }

    [Fact]
    public void Web_sign_in_response_is_unchanged_and_mobile_adds_two_fields()
    {
        var web = JsonSerializer.Serialize(new LoginSuccess(User, "jwt", "Bearer", 86400), new JsonSerializerOptions(JsonSerializerDefaults.Web));
        var mobile = JsonSerializer.Serialize(new LoginSuccess(User, "jwt", "Bearer", 86400, "rt", 100), new JsonSerializerOptions(JsonSerializerDefaults.Web));

        Assert.DoesNotContain("refresh", web, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("\"refreshToken\":\"rt\"", mobile);
        Assert.Contains("\"refreshExpiresIn\":100", mobile);
    }

    [Fact]
    public async Task Refresh_endpoints_are_not_found_while_off()
    {
        var controller = new LoginController(
            System.Reflection.DispatchProxy.Create<IEzofisAuthService, ThrowingAuthService>(),
            new FixedTenant(Tenant),
            NullLogger<LoginController>.Instance,
            MsOptions.Create(new RefreshTokenOptions { Enabled = false }));

        Assert.IsType<NotFoundResult>(await controller.Refresh(new RefreshTokenRequest("x"), CancellationToken.None));
        Assert.IsType<NotFoundResult>(await controller.RevokeRefresh(new RefreshTokenRequest("x"), CancellationToken.None));
    }

    [Fact]
    public async Task Refresh_keeps_the_two_step_record_of_the_sign_in_across_rotations()
    {
        var (service, store, _) = Create();
        var first = await service.IssueForSignInAsync(
            Tenant, User, "MOBILE", null, null, CancellationToken.None, SaaSApp.Security.AuthenticationMethods.PasswordAndSecondStep);

        var second = await service.RotateAsync(Tenant, first!.Token, null, null, CancellationToken.None);
        var third = await service.RotateAsync(Tenant, second!.Next.Token, null, null, CancellationToken.None);

        Assert.Equal(new[] { "pwd", "otp", "mfa" }, second.Amr);
        Assert.Equal(new[] { "pwd", "otp", "mfa" }, third!.Amr);
        Assert.All(store.Rows, r => Assert.Equal("pwd,otp,mfa", r.Amr));
    }

    [Fact]
    public async Task Refresh_never_upgrades_a_password_only_sign_in()
    {
        var (service, store, _) = Create();
        var first = await service.IssueForSignInAsync(
            Tenant, User, "MOBILE", null, null, CancellationToken.None, SaaSApp.Security.AuthenticationMethods.PasswordOnly);

        var second = await service.RotateAsync(Tenant, first!.Token, null, null, CancellationToken.None);

        Assert.Equal(new[] { "pwd" }, second!.Amr);
        Assert.All(store.Rows, r => Assert.Equal("pwd", r.Amr));
        Assert.False(SaaSApp.Security.AuthenticationMethods.Parse(store.Rows[^1].Amr).Contains("mfa"));
    }

    [Fact]
    public async Task Refresh_of_a_sign_in_with_no_record_adds_none()
    {
        var (service, store, _) = Create();
        var first = await service.IssueForSignInAsync(Tenant, User, "MOBILE", null, null, CancellationToken.None);

        var second = await service.RotateAsync(Tenant, first!.Token, null, null, CancellationToken.None);

        Assert.Empty(second!.Amr!);
        Assert.All(store.Rows, r => Assert.Null(r.Amr));
    }

    private sealed class FixedTenant(Guid id) : SaaSApp.MultiTenancy.ITenantProvider
    {
        public Guid? GetTenantId() => id;
    }

    /// <summary>Fails the test if the controller calls the auth service.</summary>
    public class ThrowingAuthService : System.Reflection.DispatchProxy
    {
        protected override object? Invoke(System.Reflection.MethodInfo? targetMethod, object?[]? args) =>
            throw new InvalidOperationException("The auth service must not be called while refresh tokens are off.");
    }
}
