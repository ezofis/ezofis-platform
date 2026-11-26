using System.Reflection;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;
using SaaSApp.Users.Application.Users;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Portal settings and branding used to be saved without sign-in, with the tenant and user taken from the request body.
/// Saving now needs sign-in and always uses the caller's own tenant and user; the reads the public pages need stay open.
/// </summary>
public sealed class PortalJsonAndBrandingAuthTests
{
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid Me = Guid.Parse("22222222-2222-2222-2222-222222222222");
    private static readonly Guid Victim = Guid.Parse("33333333-3333-3333-3333-333333333333");
    private static readonly Guid OtherTenant = Guid.Parse("44444444-4444-4444-4444-444444444444");

    private static bool Has<T>(MemberInfo m) where T : Attribute => m.GetCustomAttribute<T>() != null;

    [Fact]
    public void Saves_need_sign_in_and_only_the_public_reads_stay_open()
    {
        var portal = typeof(PortalJsonController);
        Assert.True(Has<AuthorizeAttribute>(portal));
        Assert.False(Has<AllowAnonymousAttribute>(portal));
        Assert.False(Has<AllowAnonymousAttribute>(portal.GetMethod(nameof(PortalJsonController.Save))!));
        Assert.True(Has<AllowAnonymousAttribute>(portal.GetMethod(nameof(PortalJsonController.Get))!));

        var branding = typeof(BrandingController);
        Assert.False(Has<AllowAnonymousAttribute>(branding)); // a class-level AllowAnonymous would win over [Authorize] on Save
        Assert.True(Has<AuthorizeAttribute>(branding.GetMethod(nameof(BrandingController.Save))!));
        Assert.False(Has<AllowAnonymousAttribute>(branding.GetMethod(nameof(BrandingController.Save))!));
        Assert.True(Has<AllowAnonymousAttribute>(branding.GetMethod(nameof(BrandingController.Encrypt))!));
        Assert.True(Has<AllowAnonymousAttribute>(branding.GetMethod(nameof(BrandingController.GetByEncryptedName))!));
    }

    [Fact]
    public async Task Portal_save_uses_the_callers_own_ids_not_the_body()
    {
        var service = new FakePortalJson();
        var c = new PortalJsonController(service, new StaticTenantProvider(Tenant)) { ControllerContext = Context(Me) };

        var result = await c.Save(new SavePortalJsonApiRequest(OtherTenant, Victim, "{\"x\":1}"), CancellationToken.None);

        Assert.IsType<OkObjectResult>(result);
        Assert.Equal(Tenant, service.Saved!.TenantId);
        Assert.Equal(Me, service.Saved.UserId);
    }

    [Fact]
    public async Task Portal_guests_cannot_save_and_missing_sign_in_is_refused()
    {
        var service = new FakePortalJson();
        var guest = new PortalJsonController(service, new StaticTenantProvider(Tenant)) { ControllerContext = Context(Me, "ExternalUser") };
        var r = await guest.Save(new SavePortalJsonApiRequest(Guid.Empty, Guid.Empty, "{}"), CancellationToken.None);
        Assert.Equal(StatusCodes.Status403Forbidden, Assert.IsType<ObjectResult>(r).StatusCode);

        var nobody = new PortalJsonController(service, new StaticTenantProvider(Tenant)) { ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() } };
        Assert.IsType<UnauthorizedObjectResult>(await nobody.Save(new SavePortalJsonApiRequest(Tenant, Me, "{}"), CancellationToken.None));
        Assert.Null(service.Saved);
    }

    [Fact]
    public async Task Branding_save_uses_the_callers_organization_user_and_email()
    {
        var service = new FakeBranding();
        var c = new BrandingController(new NoCrypto(), service, new StaticTenantProvider(Tenant)) { ControllerContext = Context(Me) };

        var result = await c.Save(new SaveBrandingApiRequest(OtherTenant, Victim, "attacker@example.com", "acme", "{}"), CancellationToken.None);

        Assert.IsType<OkObjectResult>(result);
        Assert.Equal(Tenant, service.Saved!.TenantId);
        Assert.Equal(Me, service.Saved.UserId);
        Assert.Equal("me@example.com", service.Saved.UserEmail);
    }

    private static ControllerContext Context(Guid userId, string? role = null)
    {
        var claims = new List<Claim> { new("sub", userId.ToString()), new("email", "me@example.com") };
        if (role != null)
            claims.Add(new Claim("role", role));
        return new ControllerContext { HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(claims, "test")) } };
    }

    private sealed class FakePortalJson : IPortalJsonService
    {
        public SavePortalJsonRequest? Saved { get; private set; }

        public Task<PortalJsonSnapshotDto> SaveAsync(SavePortalJsonRequest request, CancellationToken cancellationToken = default)
        {
            Saved = request;
            return Task.FromResult(new PortalJsonSnapshotDto(request.TenantId, request.UserId, request.PortalJson, DateTime.UtcNow, null));
        }

        public Task<PortalJsonSnapshotDto?> GetForUserAsync(Guid tenantId, Guid userId, CancellationToken cancellationToken = default) =>
            Task.FromResult<PortalJsonSnapshotDto?>(null);
    }

    private sealed class FakeBranding : IBrandingService
    {
        public SaveBrandingRequest? Saved { get; private set; }

        public Task<BrandingDto> SaveAsync(SaveBrandingRequest request, CancellationToken cancellationToken = default)
        {
            Saved = request;
            return Task.FromResult(new BrandingDto(Guid.NewGuid(), request.TenantId, request.UserId, request.UserEmail, request.BrandingName,
                request.BrandingJson, DateTime.UtcNow, null));
        }

        public Task<BrandingDto?> GetByBrandingNameAsync(string brandingName, CancellationToken cancellationToken = default) =>
            Task.FromResult<BrandingDto?>(null);

        public Task<BrandingSummary?> GetSummaryForTenantAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult<BrandingSummary?>(null);
    }

    private sealed class NoCrypto : IBrandingCryptoService
    {
        public string Encrypt(string plain) => plain;
        public string Decrypt(string cipher) => cipher;
    }
}
