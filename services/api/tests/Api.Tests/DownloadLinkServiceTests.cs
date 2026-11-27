using System.Reflection;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services.Files;
using SaaSApp.Api.Services.Mcp;

namespace SaaSApp.Api.Tests;

/// <summary>Download links: access checked when made, 15 minutes, bound to person, organization and file version, logged on use.</summary>
public class DownloadLinkServiceTests
{
    private static readonly Guid Repo = Guid.Parse("33333333-0000-4000-8000-000000000003");
    private static readonly Guid Item = Guid.Parse("44444444-0000-4000-8000-000000000004");

    private sealed class FakeTargets : IDownloadTargets
    {
        public string Version { get; set; } = "v1";
        public bool Allowed { get; set; } = true;
        public List<string?> Uses { get; } = [];

        public Task<(DownloadTarget? Target, string? FileName, long? Size, string? ContentType, string? VersionTag, FilesOutcome? Error)> ResolveAsync(
            FilesCaller caller, string kind, JsonElement target, CancellationToken ct) =>
            Task.FromResult<(DownloadTarget?, string?, long?, string?, string?, FilesOutcome?)>(Allowed
                ? (new DownloadTarget(kind, Repo, Item, null, null, $"{Repo}/{Item}"), "contract.pdf", 5, "application/pdf", Version, null)
                : (null, null, null, null, null, FilesOutcome.Forbidden("You may not download files from this repository.")));

        public Task<(DownloadContent? Content, string? VersionTag)> OpenAsync(Guid tenantId, DownloadTarget target, CancellationToken ct) =>
            Task.FromResult<(DownloadContent?, string?)>((new DownloadContent(new MemoryStream([1, 2, 3, 4, 5]), "contract.pdf", "application/pdf", 5), Version));

        public Task RecordUseAsync(Guid tenantId, Guid userId, DownloadTarget target, string? via, CancellationToken ct)
        {
            Uses.Add(via);
            return Task.CompletedTask;
        }
    }

    private static (DownloadLinkService Service, FakeTargets Targets, FilesHarness H) Make()
    {
        var h = new FilesHarness();
        var targets = new FakeTargets();
        var service = new DownloadLinkService(targets, h.Store, h.Tokens, h.Tenants, new StaticMonitor<FilesOptions>(h.Options),
            NullLogger<DownloadLinkService>.Instance, h.Clock);
        return (service, targets, h);
    }

    private static DownloadLinkRequest Doc() =>
        new() { Target = JsonSerializer.SerializeToElement(new { kind = "document", repository_id = Repo, item_id = Item }) };

    private static string TokenOf(FilesOutcome outcome)
    {
        var url = FilesHarness.Json(outcome).GetProperty("url").GetString()!;
        return url[(url.LastIndexOf('/') + 1)..];
    }

    [Fact]
    public async Task A_link_is_made_after_the_access_check_and_works_for_15_minutes()
    {
        var (service, targets, h) = Make();
        using var disposeH = h;
        var made = await service.CreateAsync(h.Caller(), Doc(), FilesHarness.Base, default);
        Assert.Equal(200, made.Status);
        var body = FilesHarness.Json(made);
        Assert.StartsWith(FilesHarness.Base + "/api/files/d/", body.GetProperty("url").GetString());
        Assert.Equal("contract.pdf", body.GetProperty("file_name").GetString());

        Assert.True(h.Tokens.TryReadDownload(TokenOf(made), out var t));
        Assert.Equal((FilesHarness.TenantA, FilesHarness.Alice, Repo, Item, "v1", true), (t!.TenantId, t.UserId, t.RepositoryId, t.ItemId, t.VersionTag, t.ViaMcp));
        Assert.Equal(h.Clock.Now.AddMinutes(15), t.ExpiresAt);

        var (content, error) = await service.OpenAsync(TokenOf(made), default);
        Assert.Null(error);
        Assert.Equal("contract.pdf", content!.FileName);
        Assert.Equal("made via MCP", Assert.Single(targets.Uses));
        var use = Assert.Single(h.Store.Downloads);
        Assert.Equal((FilesHarness.Alice, "document"), (use.UserId, use.TargetKind));

        targets.Allowed = false;
        Assert.Equal(403, (await service.CreateAsync(h.Caller(), Doc(), FilesHarness.Base, default)).Status);
    }

    [Fact]
    public async Task A_link_never_serves_a_newer_version_than_the_one_checked()
    {
        var (service, targets, h) = Make();
        using var disposeH = h;
        var token = TokenOf(await service.CreateAsync(h.Caller(), Doc(), FilesHarness.Base, default));
        targets.Version = "v2";
        var (content, error) = await service.OpenAsync(token, default);
        Assert.Null(content);
        Assert.Equal(410, error!.Status);
        Assert.Empty(h.Store.Downloads);
    }

    [Fact]
    public async Task Upload_tokens_are_never_download_tokens_and_tampering_is_refused()
    {
        var (service, _, h) = Make();
        using var disposeH = h;
        var (_, uploadToken, _) = await h.StartAsync(10);
        Assert.False(h.Tokens.TryReadDownload(uploadToken, out _));
        Assert.Equal("link_invalid", FilesHarness.Error((await service.OpenAsync(uploadToken, default)).Error!));

        var token = TokenOf(await service.CreateAsync(h.Caller(), Doc(), FilesHarness.Base, default));
        Assert.False(h.Tokens.TryReadUpload(token, out _));
        Assert.Equal("link_invalid", FilesHarness.Error((await service.OpenAsync(token + "A", default)).Error!));

        var expired = h.Tokens.CreateDownload(new DownloadToken(FilesHarness.TenantA, Guid.NewGuid(), FilesHarness.Alice, "document", Repo, Item, null, null, null, "v1", h.Clock.Now.AddSeconds(-1)));
        Assert.Equal("link_invalid", FilesHarness.Error((await service.OpenAsync(expired, default)).Error!));
    }

    [Theory]
    [InlineData("sign_request", 422, "target_not_supported")]
    [InlineData("whatever", 422, "invalid")]
    public async Task Unsupported_targets_are_refused_plainly(string kind, int status, string error)
    {
        var (service, _, h) = Make();
        using var disposeH = h;
        var outcome = await service.CreateAsync(h.Caller(), new DownloadLinkRequest { Target = JsonSerializer.SerializeToElement(new { kind }) }, FilesHarness.Base, default);
        Assert.Equal(status, outcome.Status);
        Assert.Equal(error, FilesHarness.Error(outcome));
    }

    [Fact]
    public void Version_tags_change_with_the_stored_file_and_name_no_path()
    {
        var a = DownloadLinkService.VersionTagOf("archive/Invoices/INV-1.pdf", 100);
        Assert.Equal(16, a.Length);
        Assert.NotEqual(a, DownloadLinkService.VersionTagOf("archive/Invoices/INV-1_v2.pdf", 100));
        Assert.NotEqual(a, DownloadLinkService.VersionTagOf("archive/Invoices/INV-1.pdf", 101));
        Assert.DoesNotContain("Invoices", a);
    }

    [Fact]
    public void The_file_routes_are_core_mcp_routes_with_their_safety_classes()
    {
        var catalog = McpRouteCatalog.LoadEmbedded();
        var expected = new (string Method, string Route, string Tool, string Safety)[]
        {
            ("POST", "/api/files/uploads", "file_upload_start", McpSafety.Draft),
            ("GET", "/api/files/uploads/{id:guid}", "file_upload_status", McpSafety.Read),
            ("POST", "/api/files/uploads/{id:guid}/finish", "file_upload_finish", McpSafety.LiveIf),
            ("DELETE", "/api/files/uploads/{id:guid}", "file_upload_cancel", McpSafety.Draft),
            ("POST", "/api/files/download-links", "file_download_link", McpSafety.Read),
        };
        foreach (var (method, route, tool, safety) in expected)
        {
            var found = catalog.Find(method, route);
            Assert.NotNull(found);
            Assert.Equal((tool, McpToolsets.Core, safety), (found!.Tool, found.Toolset, found.Safety));
        }

        Assert.True(catalog.Find("GET", "/api/files/uploads/{id}")!.Poll);
        // The signed URLs are not for keys: they carry their own authorization.
        Assert.Null(catalog.Find("PUT", "/api/files/u/{token}"));
        Assert.Null(catalog.Find("GET", "/api/files/d/{token}"));
    }

    [Fact]
    public void Only_the_signed_url_routes_are_anonymous()
    {
        var anonymous = typeof(FilesController).GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly)
            .Where(m => m.GetCustomAttributes<HttpMethodAttribute>().Any())
            .ToDictionary(m => m.Name, m => m.GetCustomAttributes<AllowAnonymousAttribute>().Any());
        Assert.Equal(7, anonymous.Count);
        Assert.Equal(new[] { "Download", "Receive" }, anonymous.Where(p => p.Value).Select(p => p.Key).Order().ToArray());
        Assert.NotNull(typeof(FilesController).GetCustomAttribute<AuthorizeAttribute>());
    }
}
