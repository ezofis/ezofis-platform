using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Services.PasswordReset;

namespace SaaSApp.Api.Tests;

public class PasswordResetServiceTests
{
    private static readonly Guid AcmeId = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid GlobexId = Guid.Parse("22222222-2222-2222-2222-222222222222");
    private const string Email = "jane@example.com";
    private const string StrongPassword = "Str0ng!Pass";

    private sealed class FakeDirectory : IPasswordResetDirectory
    {
        public Dictionary<string, List<ResetOrganisation>> Accounts { get; } = new();
        public List<(Guid TenantId, string Email, string Password)> PasswordChanges { get; } = new();

        public Task<IReadOnlyList<ResetOrganisation>> FindAccountsAsync(string email, CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<ResetOrganisation>>(
                Accounts.TryGetValue(email, out var list) ? list : new List<ResetOrganisation>());

        public Task<bool> SetPasswordAsync(Guid tenantId, string email, string newPassword, CancellationToken cancellationToken)
        {
            PasswordChanges.Add((tenantId, email, newPassword));
            return Task.FromResult(true);
        }
    }

    private sealed class FakeMailer : IPasswordResetMailer
    {
        public List<(string Email, string Code)> Sent { get; } = new();
        public bool Fail { get; set; }

        public Task SendCodeAsync(string email, string code, CancellationToken cancellationToken)
        {
            if (Fail)
                throw new InvalidOperationException("SMTP is down.");
            Sent.Add((email, code));
            return Task.CompletedTask;
        }
    }

    private sealed class ManualClock : TimeProvider
    {
        private DateTimeOffset _now = new(2026, 11, 25, 12, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => _now;
        public void Advance(TimeSpan by) => _now += by;
    }

    private sealed class Fixture
    {
        public FakeDirectory Directory { get; } = new();
        public FakeMailer Mailer { get; } = new();
        public ManualClock Clock { get; } = new();
        public PasswordResetService Service { get; }

        public Fixture()
        {
            Directory.Accounts[Email] = new List<ResetOrganisation> { new(AcmeId, "Acme") };
            // Memory cache with the manual clock, so expiry follows the test's time.
            IDistributedCache cache = new MemoryDistributedCache(
                Microsoft.Extensions.Options.Options.Create(new MemoryDistributedCacheOptions
                {
                    Clock = new SystemClockAdapter(Clock),
                }));
            Service = new PasswordResetService(cache, Directory, Mailer, Clock, NullLogger<PasswordResetService>.Instance);
        }
    }

#pragma warning disable CS0618 // ISystemClock is obsolete but is what MemoryCacheOptions still takes.
    private sealed class SystemClockAdapter : Microsoft.Extensions.Internal.ISystemClock
    {
        private readonly TimeProvider _clock;
        public SystemClockAdapter(TimeProvider clock) => _clock = clock;
        public DateTimeOffset UtcNow => _clock.GetUtcNow();
    }
#pragma warning restore CS0618

    private static async Task<string> RequestAndGetCode(Fixture f, string email = Email)
    {
        await f.Service.RequestCodeAsync(email, CancellationToken.None);
        return f.Mailer.Sent.Last().Code;
    }

    [Fact]
    public async Task A_known_email_gets_a_six_digit_code()
    {
        var f = new Fixture();

        await f.Service.RequestCodeAsync("  Jane@Example.com ", CancellationToken.None);

        var sent = Assert.Single(f.Mailer.Sent);
        Assert.Equal(Email, sent.Email);
        Assert.Matches(@"^\d{6}$", sent.Code);
    }

    [Theory]
    [InlineData("nobody@example.com")]
    [InlineData("not-an-email")]
    [InlineData("")]
    [InlineData(null)]
    [InlineData("a\0@example.com")]
    public async Task An_unknown_or_invalid_email_sends_nothing_and_does_not_throw(string? email)
    {
        var f = new Fixture();

        await f.Service.RequestCodeAsync(email, CancellationToken.None);

        Assert.Empty(f.Mailer.Sent);
    }

    [Fact]
    public async Task A_failed_email_does_not_throw_and_leaves_no_usable_code()
    {
        var f = new Fixture();
        f.Mailer.Fail = true;

        await f.Service.RequestCodeAsync(Email, CancellationToken.None);

        var result = await f.Service.VerifyCodeAsync(Email, "123456", CancellationToken.None);
        Assert.False(result.Success);
    }

    [Fact]
    public async Task The_right_code_returns_a_token_and_the_organisations()
    {
        var f = new Fixture();
        f.Directory.Accounts[Email].Add(new ResetOrganisation(GlobexId, "Globex"));
        var code = await RequestAndGetCode(f);

        var result = await f.Service.VerifyCodeAsync(Email, code, CancellationToken.None);

        Assert.True(result.Success);
        Assert.False(string.IsNullOrWhiteSpace(result.ResetToken));
        Assert.Equal(new[] { AcmeId, GlobexId }, result.Organisations.Select(o => o.TenantId));
    }

    [Fact]
    public async Task A_code_works_only_once()
    {
        var f = new Fixture();
        var code = await RequestAndGetCode(f);

        Assert.True((await f.Service.VerifyCodeAsync(Email, code, CancellationToken.None)).Success);
        Assert.False((await f.Service.VerifyCodeAsync(Email, code, CancellationToken.None)).Success);
    }

    [Fact]
    public async Task A_wrong_code_fails_and_five_wrong_guesses_kill_the_code()
    {
        var f = new Fixture();
        var code = await RequestAndGetCode(f);
        var wrong = code == "111111" ? "222222" : "111111";

        for (var i = 0; i < PasswordResetService.MaxCodeAttempts; i++)
            Assert.False((await f.Service.VerifyCodeAsync(Email, wrong, CancellationToken.None)).Success);

        // Even the right code no longer works: the guesses used it up.
        Assert.False((await f.Service.VerifyCodeAsync(Email, code, CancellationToken.None)).Success);
    }

    [Fact]
    public async Task Four_wrong_guesses_still_allow_the_right_code()
    {
        var f = new Fixture();
        var code = await RequestAndGetCode(f);
        var wrong = code == "111111" ? "222222" : "111111";

        for (var i = 0; i < PasswordResetService.MaxCodeAttempts - 1; i++)
            await f.Service.VerifyCodeAsync(Email, wrong, CancellationToken.None);

        Assert.True((await f.Service.VerifyCodeAsync(Email, code, CancellationToken.None)).Success);
    }

    [Fact]
    public async Task An_expired_code_fails()
    {
        var f = new Fixture();
        var code = await RequestAndGetCode(f);

        f.Clock.Advance(PasswordResetService.CodeLifetime + TimeSpan.FromSeconds(1));

        Assert.False((await f.Service.VerifyCodeAsync(Email, code, CancellationToken.None)).Success);
    }

    [Fact]
    public async Task A_code_for_one_email_does_not_work_for_another()
    {
        var f = new Fixture();
        f.Directory.Accounts["other@example.com"] = new List<ResetOrganisation> { new(GlobexId, "Globex") };
        var code = await RequestAndGetCode(f);

        Assert.False((await f.Service.VerifyCodeAsync("other@example.com", code, CancellationToken.None)).Success);
    }

    [Fact]
    public async Task Only_three_codes_are_sent_per_window_then_it_resets()
    {
        var f = new Fixture();

        for (var i = 0; i < PasswordResetService.MaxRequestsPerWindow + 2; i++)
            await f.Service.RequestCodeAsync(Email, CancellationToken.None);
        Assert.Equal(PasswordResetService.MaxRequestsPerWindow, f.Mailer.Sent.Count);

        f.Clock.Advance(PasswordResetService.RequestWindow + TimeSpan.FromSeconds(1));
        await f.Service.RequestCodeAsync(Email, CancellationToken.None);
        Assert.Equal(PasswordResetService.MaxRequestsPerWindow + 1, f.Mailer.Sent.Count);
    }

    [Fact]
    public async Task A_verified_session_sets_the_password_once()
    {
        var f = new Fixture();
        var verified = await f.Service.VerifyCodeAsync(Email, await RequestAndGetCode(f), CancellationToken.None);

        var first = await f.Service.ResetPasswordAsync(Email, verified.ResetToken, AcmeId, StrongPassword, CancellationToken.None);
        var second = await f.Service.ResetPasswordAsync(Email, verified.ResetToken, AcmeId, StrongPassword, CancellationToken.None);

        Assert.True(first.Success);
        Assert.Equal(ResetPasswordOutcome.InvalidSession, second.Outcome);
        var change = Assert.Single(f.Directory.PasswordChanges);
        Assert.Equal((AcmeId, Email, StrongPassword), change);
    }

    [Fact]
    public async Task A_weak_password_is_refused_and_the_session_stays_usable()
    {
        var f = new Fixture();
        var verified = await f.Service.VerifyCodeAsync(Email, await RequestAndGetCode(f), CancellationToken.None);

        var weak = await f.Service.ResetPasswordAsync(Email, verified.ResetToken, AcmeId, "password", CancellationToken.None);
        var strong = await f.Service.ResetPasswordAsync(Email, verified.ResetToken, AcmeId, StrongPassword, CancellationToken.None);

        Assert.Equal(ResetPasswordOutcome.WeakPassword, weak.Outcome);
        Assert.True(strong.Success);
    }

    [Fact]
    public async Task A_made_up_token_is_refused()
    {
        var f = new Fixture();

        var result = await f.Service.ResetPasswordAsync(Email, "not-a-real-token", AcmeId, StrongPassword, CancellationToken.None);

        Assert.Equal(ResetPasswordOutcome.InvalidSession, result.Outcome);
        Assert.Empty(f.Directory.PasswordChanges);
    }

    [Fact]
    public async Task A_token_does_not_work_for_a_different_email()
    {
        var f = new Fixture();
        f.Directory.Accounts["other@example.com"] = new List<ResetOrganisation> { new(AcmeId, "Acme") };
        var verified = await f.Service.VerifyCodeAsync(Email, await RequestAndGetCode(f), CancellationToken.None);

        var result = await f.Service.ResetPasswordAsync("other@example.com", verified.ResetToken, AcmeId, StrongPassword, CancellationToken.None);

        Assert.Equal(ResetPasswordOutcome.InvalidSession, result.Outcome);
        Assert.Empty(f.Directory.PasswordChanges);
    }

    [Fact]
    public async Task An_organisation_the_email_has_no_account_in_is_refused()
    {
        var f = new Fixture();
        var verified = await f.Service.VerifyCodeAsync(Email, await RequestAndGetCode(f), CancellationToken.None);

        var result = await f.Service.ResetPasswordAsync(Email, verified.ResetToken, GlobexId, StrongPassword, CancellationToken.None);

        Assert.Equal(ResetPasswordOutcome.AccountNotFound, result.Outcome);
        Assert.Empty(f.Directory.PasswordChanges);
    }

    [Fact]
    public async Task An_expired_session_cannot_set_a_password()
    {
        var f = new Fixture();
        var verified = await f.Service.VerifyCodeAsync(Email, await RequestAndGetCode(f), CancellationToken.None);

        f.Clock.Advance(PasswordResetService.TokenLifetime + TimeSpan.FromSeconds(1));

        var result = await f.Service.ResetPasswordAsync(Email, verified.ResetToken, AcmeId, StrongPassword, CancellationToken.None);
        Assert.Equal(ResetPasswordOutcome.InvalidSession, result.Outcome);
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData("short1!A", true)]
    [InlineData("Short1!", false)]
    [InlineData("alllowercase1!", false)]
    [InlineData("ALLUPPERCASE1!", false)]
    [InlineData("NoNumber!!", false)]
    [InlineData("NoSpecial123", false)]
    [InlineData("Str0ng!Pass", true)]
    public void The_password_rules_match_the_web_checklist(string? password, bool accepted)
    {
        Assert.Equal(accepted, PasswordPolicy.Validate(password) == null);
    }

    [Fact]
    public void A_very_long_password_is_refused()
    {
        Assert.NotNull(PasswordPolicy.Validate(new string('a', PasswordPolicy.MaximumLength) + "A1!"));
    }
}
