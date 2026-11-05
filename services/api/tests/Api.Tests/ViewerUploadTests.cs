using System.Net;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Tests;

public class ViewerUploadTests
{
    private const string Key = "unit-test-viewer-key-not-a-real-secret";
    private const string Base = "https://viewer.example.com";

    private sealed class StubHandler : HttpMessageHandler
    {
        public HttpRequestMessage? Request { get; private set; }
        public string? Body { get; private set; }
        public Func<HttpResponseMessage> Respond { get; set; } = () => new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent("{\"fileId\":\"abc\",\"token\":\"tok\",\"mode\":\"native\"}"),
        };
        public int Calls { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Calls++;
            Request = request;
            Body = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
            return Respond();
        }
    }

    private static ViewerUploadClient Client(StubHandler handler, string key = Key, string baseUrl = Base) =>
        new(new HttpClient(handler),
            Microsoft.Extensions.Options.Options.Create(new ViewerOptions { ApiKey = key, BaseUrl = baseUrl }),
            NullLogger<ViewerUploadClient>.Instance);

    private static Stream Bytes() => new MemoryStream("hello"u8.ToArray());

    private static FormFile Form(string name) =>
        new(Bytes(), 0, 5, "document", name) { Headers = new HeaderDictionary(), ContentType = "application/octet-stream" };

    [Fact]
    public async Task Upload_sends_the_key_and_the_file_name_to_the_viewer()
    {
        var h = new StubHandler();
        var reply = await Client(h).UploadAsync(Bytes(), "note.docx", "application/octet-stream", default);

        Assert.Equal(200, reply.Status);
        Assert.Equal("abc", reply.FileId);
        Assert.Equal("tok", reply.Token);
        Assert.Equal(Base + "/upload", h.Request!.RequestUri!.ToString());
        Assert.Equal(Key, h.Request.Headers.GetValues("X-Api-Key").Single());
        Assert.Contains("name=document", h.Body);
        Assert.Contains("filename=note.docx", h.Body);
    }

    [Theory]
    [InlineData("", Base)]
    [InlineData(Key, "")]
    [InlineData("  ", Base)]
    public async Task Upload_answers_503_and_calls_nothing_when_not_configured(string key, string baseUrl)
    {
        var h = new StubHandler();
        var reply = await Client(h, key, baseUrl).UploadAsync(Bytes(), "a.docx", null, default);

        Assert.Equal(503, reply.Status);
        Assert.Equal(0, h.Calls);
    }

    [Fact]
    public async Task A_refused_key_is_a_503_for_the_user_not_a_401()
    {
        var h = new StubHandler { Respond = () => new HttpResponseMessage(HttpStatusCode.Unauthorized) };
        var reply = await Client(h).UploadAsync(Bytes(), "a.docx", null, default);

        Assert.Equal(503, reply.Status);
        Assert.Null(reply.Token);
    }

    [Fact]
    public async Task Other_viewer_errors_become_502_without_leaking_the_body()
    {
        var h = new StubHandler { Respond = () => new HttpResponseMessage(HttpStatusCode.InternalServerError) { Content = new StringContent("stack trace here") } };
        var reply = await Client(h).UploadAsync(Bytes(), "a.docx", null, default);

        Assert.Equal(502, reply.Status);
        Assert.DoesNotContain("stack", reply.Error);
    }

    [Fact]
    public async Task An_answer_without_a_token_is_a_502()
    {
        var h = new StubHandler { Respond = () => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{\"fileId\":\"abc\"}") } };
        var reply = await Client(h).UploadAsync(Bytes(), "a.docx", null, default);

        Assert.Equal(502, reply.Status);
    }

    [Fact]
    public async Task Controller_returns_only_the_file_id_token_and_mode()
    {
        var h = new StubHandler();
        var controller = new ViewerController(Client(h));
        var file = Form("note.docx");

        var result = await controller.Upload(file, default);

        var ok = Assert.IsType<OkObjectResult>(result);
        var json = System.Text.Json.JsonSerializer.Serialize(ok.Value);
        Assert.Contains("\"fileId\":\"abc\"", json);
        Assert.Contains("\"token\":\"tok\"", json);
        Assert.DoesNotContain(Key, json);
    }

    [Fact]
    public async Task Controller_rejects_a_missing_file_and_passes_viewer_errors_on()
    {
        var controller = new ViewerController(Client(new StubHandler()));
        Assert.IsType<BadRequestObjectResult>(await controller.Upload(null, default));

        var failing = new StubHandler { Respond = () => new HttpResponseMessage(HttpStatusCode.BadGateway) };
        var controller2 = new ViewerController(Client(failing));
        var result = await controller2.Upload(Form("a.docx"), default);
        Assert.Equal(502, Assert.IsType<ObjectResult>(result).StatusCode);
    }
}
