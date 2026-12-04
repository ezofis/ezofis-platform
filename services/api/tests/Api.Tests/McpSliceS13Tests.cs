using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.Files;
using SaaSApp.Security;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>MCP slice S13: content ETags (N-12), PDF generation (N-17) and the branding save (N-19).</summary>
public sealed class McpSliceS13Tests
{
    private static ConnectorDto Connector(string config, DateTime? token, string status) => new(
        Guid.Empty, Guid.Empty, "Drive", "GOOGLE_DRIVE", config, status, null, token, false,
        DateTime.UnixEpoch, token, Guid.Empty, null, false);

    [Fact]
    public void A_connector_etag_follows_its_settings_not_token_refreshes()
    {
        var etag = ContentEtagViews.Of(Connector("{}", null, "Connected"));
        Assert.Equal(etag, ContentEtagViews.Of(Connector("{}", DateTime.UtcNow, "Expired")));
        Assert.NotEqual(etag, ContentEtagViews.Of(Connector("{\"a\":1}", null, "Connected")));
    }

    [Fact]
    public void If_match_accepts_the_current_etag_and_refuses_an_old_one()
    {
        var current = ContentEtag.Of(new { a = 1 });
        Assert.Null(ContentEtag.Stale($"\"{current}\"", current));
        Assert.Null(ContentEtag.Stale(current, current));
        Assert.IsType<ConflictObjectResult>(ContentEtag.Stale("\"0000\"", current));
    }

    [Fact]
    public void Branding_save_is_for_administrators()
    {
        var save = typeof(BrandingController).GetMethod(nameof(BrandingController.Save))!;
        var authorize = (AuthorizeAttribute)Attribute.GetCustomAttribute(save, typeof(AuthorizeAttribute))!;
        Assert.Equal(AuthorizationPolicies.Admin, authorize.Policy);
    }

    private sealed class Agents(HttpStatusCode status, string body) : HttpMessageHandler
    {
        public string? Sent { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Sent = await request.Content!.ReadAsStringAsync(cancellationToken);
            return new HttpResponseMessage(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
        }
    }

    private static PdfTemplateDto Template(string json) =>
        new(Guid.NewGuid(), "Quote", null, json, 1, 0, DateTime.UtcNow, null, DateTime.UtcNow, null);

    private static PdfGenerationService Service(FilesHarness h, Agents agents) => new(
        new HttpClient(agents),
        Microsoft.Extensions.Options.Options.Create(new AgentsChatOptions { ChatUrl = "http://agents.test/chat" }),
        new StaticMonitor<FilesOptions>(h.Options),
        new ConfigurationBuilder().Build(),
        h.Storage,
        h.Tokens,
        NullLogger<PdfGenerationService>.Instance,
        h.Clock);

    [Fact]
    public async Task A_generated_pdf_is_stored_and_answered_as_a_link_bound_to_the_person()
    {
        using var h = new FilesHarness();
        var agents = new Agents(HttpStatusCode.OK, JsonSerializer.Serialize(new { pdf_base64 = Convert.ToBase64String([1, 2, 3]), page_count = 1 }));

        var outcome = await Service(h, agents).GenerateAsync(
            FilesHarness.TenantA, FilesHarness.Alice, true, Template("{\"schemas\":[]}"), new GeneratePdfRequest(null, "My quote"), FilesHarness.Base, default);

        Assert.Equal(200, outcome.Status);
        var body = FilesHarness.Json(outcome);
        Assert.Equal("My quote.pdf", body.GetProperty("file_name").GetString());
        Assert.False(body.TryGetProperty("pdf_base64", out _));
        var link = body.GetProperty("download_link").GetString()!;
        Assert.True(h.Tokens.TryReadDownload(link[(link.LastIndexOf('/') + 1)..], out var token));
        Assert.Equal((FilesHarness.TenantA, FilesHarness.Alice, PdfGenerationService.LinkKind), (token!.TenantId, token.UserId, token.Kind));
        await using var stored = await h.Storage.OpenReadAsync(FilesHarness.TenantA, PdfGenerationService.PathOf(token.ItemId!.Value), default);
        Assert.Equal(3, stored.Length);
        Assert.Contains("templateJson", agents.Sent);
    }

    [Theory]
    [InlineData(HttpStatusCode.BadRequest, "{}", 422)]
    [InlineData(HttpStatusCode.InternalServerError, "{}", 503)]
    [InlineData(HttpStatusCode.OK, "{}", 503)]
    public async Task A_failed_generation_gives_a_plain_error(HttpStatusCode status, string body, int expected)
    {
        using var h = new FilesHarness();
        var outcome = await Service(h, new Agents(status, body)).GenerateAsync(
            FilesHarness.TenantA, FilesHarness.Alice, false, Template("{}"), new GeneratePdfRequest(null, null), FilesHarness.Base, default);
        Assert.Equal(expected, outcome.Status);
    }
}
