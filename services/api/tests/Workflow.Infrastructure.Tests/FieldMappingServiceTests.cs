using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class FieldMappingServiceTests
{
    private static readonly Guid TenantId = Guid.Parse("5b50ee42-0000-0000-0000-000000000001");

    private static FieldMappingRequest SampleRequest() => new()
    {
        ExcelSheets = [new FieldMappingExcelSheet { SheetName = "Sheet1", Columns = ["Inv No", "Party"] }],
        HeaderFields = [new FieldMappingFormField { Name = "Invoice Number", DataType = "SHORT_TEXT" }],
    };

    private static FieldMappingService CreateService(CaptureHandler handler, string chatUrl = "http://agents:8000/chat") =>
        new(
            new FakeHttpClientFactory(handler),
            Microsoft.Extensions.Options.Options.Create(new AgentsChatOptions { ChatUrl = chatUrl }),
            new FakeTenantContext(TenantId),
            NullLogger<FieldMappingService>.Instance);

    [Fact]
    public async Task Posts_field_map_intent_to_agents_chat_and_returns_field_map_result()
    {
        var handler = new CaptureHandler(HttpStatusCode.OK, """
            {"session_id":"x","reply":"Mapped 1 field.",
             "field_map_result":{"headerFields":[{"masterField":"Invoice Number","excelField":"Inv No","dataType":"SHORT_TEXT","matchedBy":"name"}],"lineItemFields":[],"aiCalled":false}}
            """);

        var result = await CreateService(handler).MapFieldsAsync(SampleRequest());

        Assert.Equal("http://agents:8000/chat", handler.LastUri?.ToString());
        using var sent = JsonDocument.Parse(handler.LastBody!);
        Assert.Equal("field_map", sent.RootElement.GetProperty("intent").GetString());
        var payload = sent.RootElement.GetProperty("payload");
        Assert.Equal(TenantId.ToString("D"), payload.GetProperty("tenant_id").GetString());
        var form = payload.GetProperty("form_payload");
        Assert.Equal("Inv No", form.GetProperty("excelSheets")[0].GetProperty("columns")[0].GetString());
        Assert.Equal("Invoice Number", form.GetProperty("headerFields")[0].GetProperty("name").GetString());

        Assert.Equal("Inv No", result.GetProperty("headerFields")[0].GetProperty("excelField").GetString());
    }

    [Fact]
    public async Task Agent_400_becomes_argument_exception_with_its_detail()
    {
        var handler = new CaptureHandler(HttpStatusCode.BadRequest, """{"detail":"excelSheets has no columns to map."}""");

        var ex = await Assert.ThrowsAsync<ArgumentException>(() => CreateService(handler).MapFieldsAsync(SampleRequest()));
        Assert.Equal("excelSheets has no columns to map.", ex.Message);
    }

    [Fact]
    public async Task Agent_failure_becomes_invalid_operation()
    {
        var handler = new CaptureHandler(HttpStatusCode.BadGateway, """{"detail":"Upstream LLM provider error, please try again."}""");

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => CreateService(handler).MapFieldsAsync(SampleRequest()));
        Assert.Contains("502", ex.Message);
    }

    [Fact]
    public async Task Missing_chat_url_fails_without_calling_out()
    {
        var handler = new CaptureHandler(HttpStatusCode.OK, "{}");

        await Assert.ThrowsAsync<InvalidOperationException>(() => CreateService(handler, chatUrl: "").MapFieldsAsync(SampleRequest()));
        Assert.Null(handler.LastUri);
    }

    [Fact]
    public async Task Empty_request_is_rejected_before_calling_out()
    {
        var handler = new CaptureHandler(HttpStatusCode.OK, "{}");

        await Assert.ThrowsAsync<ArgumentException>(() => CreateService(handler).MapFieldsAsync(new FieldMappingRequest()));
        Assert.Null(handler.LastUri);
    }

    private sealed class CaptureHandler(HttpStatusCode status, string responseBody) : HttpMessageHandler
    {
        public Uri? LastUri { get; private set; }
        public string? LastBody { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            LastUri = request.RequestUri;
            LastBody = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
            return new HttpResponseMessage(status) { Content = new StringContent(responseBody, Encoding.UTF8, "application/json") };
        }
    }

    private sealed class FakeHttpClientFactory(HttpMessageHandler handler) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
    }

    private sealed class FakeTenantContext(Guid? tenantId) : ITenantContext
    {
        public Guid? TenantId { get; } = tenantId;
        public string? ConnectionString => null;
    }
}
