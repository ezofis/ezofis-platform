using System.Reflection;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.Portals;
using SaaSApp.MultiTenancy;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>Emailing a portal link: only the caller's own portal, a server-built link, and limits on recipients.</summary>
public sealed class PortalLinkShareTests
{
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid Me = Guid.Parse("22222222-2222-2222-2222-222222222222");

    private const string Portals =
        """[{"id":1,"name":"Customer RFQ"},{"id":2,"name":"Old","isDeleted":true}]""";

    [Fact]
    public async Task Sends_one_mail_per_person_with_the_server_built_link_and_an_encoded_message()
    {
        var mailer = new FakeMailer();
        var service = Service(mailer);

        var result = await service.ShareAsync(Request(
            ["a@example.com", " A@example.com ", "b@example.com"],
            message: "<a href=\"https://evil.example.com\">click</a>"));

        Assert.Equal(["a@example.com", "b@example.com"], result.Sent);
        Assert.Empty(result.Failed);
        Assert.Equal(["a@example.com", "b@example.com"], mailer.Sent.Select(m => m.To));
        Assert.All(mailer.Sent, m =>
        {
            Assert.Equal("Submit your request on Customer RFQ", m.Subject);
            Assert.Contains($"https://web.example.com/portals/1?tenantId={Tenant}", m.HtmlBody);
            Assert.DoesNotContain("<a href=\"https://evil.example.com\">", m.HtmlBody);
        });
    }

    [Theory]
    [InlineData("not-an-email")]
    [InlineData("a@example.com,b@example.com")]
    [InlineData("Name <a@example.com>")]
    public async Task Refuses_bad_addresses(string address)
    {
        var mailer = new FakeMailer();

        await Assert.ThrowsAsync<ArgumentException>(() => Service(mailer).ShareAsync(Request([address])));

        Assert.Empty(mailer.Sent);
    }

    [Fact]
    public async Task Refuses_too_many_recipients_and_limits_each_user_per_hour()
    {
        var service = Service(new FakeMailer());
        var ten = Enumerable.Range(0, 10).Select(i => $"u{i}@example.com").ToArray();

        await Assert.ThrowsAsync<ArgumentException>(() => service.ShareAsync(Request([.. ten, "x@example.com"])));
        for (var i = 0; i < 5; i++)
            await service.ShareAsync(Request(ten));
        await Assert.ThrowsAsync<PortalLinkShareLimitException>(() => service.ShareAsync(Request(["x@example.com"])));
    }

    [Theory]
    [InlineData(2)]
    [InlineData(99)]
    public async Task A_deleted_or_unknown_portal_is_not_found(long portalId)
    {
        await Assert.ThrowsAsync<KeyNotFoundException>(() =>
            Service(new FakeMailer()).ShareAsync(Request(["a@example.com"], portalId)));
    }

    [Fact]
    public async Task Reports_the_addresses_that_failed()
    {
        var result = await Service(new FakeMailer { FailFor = "b@example.com" })
            .ShareAsync(Request(["a@example.com", "b@example.com"]));

        Assert.Equal(["a@example.com"], result.Sent);
        Assert.Equal(["b@example.com"], result.Failed);
    }

    [Fact]
    public async Task Needs_sign_in_and_refuses_portal_guests()
    {
        Assert.NotNull(typeof(PortalLinkShareController).GetCustomAttribute<AuthorizeAttribute>());
        Assert.Null(typeof(PortalLinkShareController).GetCustomAttribute<AllowAnonymousAttribute>());

        var mailer = new FakeMailer();
        var claims = new[] { new Claim("sub", Me.ToString()), new Claim("role", "ExternalUser") };
        var controller = new PortalLinkShareController(Service(mailer), new StaticTenantProvider(Tenant))
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(claims, "test")) }
            }
        };

        var result = await controller.Share(new SharePortalLinkApiRequest(1, ["a@example.com"]), CancellationToken.None);

        Assert.Equal(StatusCodes.Status403Forbidden, Assert.IsType<ObjectResult>(result).StatusCode);
        Assert.Empty(mailer.Sent);
    }

    private static PortalLinkShareRequest Request(string[] recipients, long portalId = 1, string? message = null) =>
        new(Tenant, Me, portalId, recipients, message, "Me", "me@example.com");

    private static PortalLinkShareService Service(FakeMailer mailer) =>
        new(
            new FakePortalJson(),
            mailer,
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["RepositoryShare:FrontendBaseUrl"] = "https://web.example.com/"
                })
                .Build(),
            new MemoryCache(new MemoryCacheOptions()),
            NullLogger<PortalLinkShareService>.Instance);

    private sealed class FakeMailer : IPortalLinkMailer
    {
        public List<PortalLinkMail> Sent { get; } = [];
        public string? FailFor { get; init; }

        public Task SendAsync(PortalLinkMail mail, CancellationToken cancellationToken = default)
        {
            if (mail.To == FailFor)
                throw new InvalidOperationException("SMTP refused");
            Sent.Add(mail);
            return Task.CompletedTask;
        }
    }

    private sealed class FakePortalJson : IPortalRecords
    {
        public Task<string?> GetOwnerJsonAsync(Guid tenantId, Guid ownerUserId, CancellationToken cancellationToken = default) =>
            Task.FromResult(tenantId == Tenant && ownerUserId == Me ? Portals : null);

        public Task<Guid?> FindOwnerAsync(Guid tenantId, long number, CancellationToken cancellationToken = default) =>
            Task.FromResult<Guid?>(tenantId == Tenant ? Me : null);

        public Task<Guid?> FindOwnerByKeyAsync(Guid tenantId, Guid key, long number, CancellationToken cancellationToken = default) =>
            Task.FromResult<Guid?>(null);

        public Task<Guid?> RequiredKeyAsync(Guid tenantId, Guid ownerUserId, long number, CancellationToken cancellationToken = default) =>
            Task.FromResult<Guid?>(null);

        public Task<IReadOnlyList<string>> GetTenantJsonAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<string>>([]);
    }
}
