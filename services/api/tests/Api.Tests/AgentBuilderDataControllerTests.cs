using System.Text.Json;
using Microsoft.AspNetCore.Http;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

/// <summary>P4-3: the data editor proxy allows only the documented paths, needs edit, forwards the ETag and passes answers through.</summary>
public class AgentBuilderDataControllerTests
{
    private static AgentBuilderController Make(RecordingClient client, string method, string body = "", string? ifMatch = null, string query = "", params string[] actions) =>
        Controller(client, new FakeAuthorizer(false, actions.Length == 0 ? new[] { "view", "edit" } : actions), configure: http =>
        {
            http.Request.Method = method;
            if (ifMatch != null)
                http.Request.Headers["If-Match"] = ifMatch;
            if (query.Length > 0)
                http.Request.QueryString = new QueryString(query);
            var bytes = System.Text.Encoding.UTF8.GetBytes(body);
            http.Request.Body = new MemoryStream(bytes);
            http.Request.ContentLength = bytes.Length;
        });

    [Theory]
    [InlineData("GET", "overview")]
    [InlineData("GET", "tables")]
    [InlineData("POST", "tables")]
    [InlineData("GET", "tables/price-book")]
    [InlineData("PUT", "tables/price-book")]
    [InlineData("DELETE", "rules/my.rules")]
    [InlineData("POST", "tables/t1/rows")]
    [InlineData("POST", "tables/t1/paste")]
    [InlineData("POST", "tables/t1/rename")]
    [InlineData("GET", "rules/r1/history")]
    [InlineData("GET", "tables/t1/diff")]
    [InlineData("POST", "rules/r1/rollback")]
    [InlineData("POST", "tables/t1/publish")]
    [InlineData("GET", "documents/book/revisions/3/chunks")]
    [InlineData("DELETE", "documents/Manual.pdf")]
    [InlineData("POST", "documents/Manual.pdf/publish")]
    [InlineData("POST", "variant-rules/test")]
    public async Task DocumentedPathsAreForwarded(string method, string rest)
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{\"ok\":true}") };
        var c = Make(client, method, method is "POST" or "PUT" ? "{}" : "", method == "DELETE" ? "\"r2\"" : null);
        Assert.Equal(200, StatusOf(await c.Data("ftl-qualify", rest, default)));
        var call = Assert.Single(client.Calls);
        Assert.StartsWith($"agents/ftl-qualify/data/{rest}", call.Path);
        Assert.Equal(method, call.Method.Method);
    }

    [Theory]
    [InlineData("GET", "tables/../../draft")]
    [InlineData("GET", "tables/bad name")]
    [InlineData("PUT", "tables")]
    [InlineData("DELETE", "tables")]
    [InlineData("GET", "settings")]
    [InlineData("POST", "documents/book")]
    [InlineData("GET", "documents/book/revisions/x/chunks")]
    [InlineData("POST", "variant-rules/other")]
    [InlineData("GET", "tables/t1/rows/extra")]
    public async Task OtherPathsAreNotFoundAndNeverReachTheAgents(string method, string rest)
    {
        var client = new RecordingClient();
        var c = Make(client, method, "{}");
        Assert.Equal(404, StatusOf(await c.Data("ftl-qualify", rest, default)));
        Assert.Empty(client.Calls);
    }

    [Theory]
    [InlineData("run.exe", 415)]
    [InlineData("manual.pdf", 503)] // accepted, but this test has no file storage
    public async Task UploadsAreCheckedBeforeAnythingIsStored(string name, int expected)
    {
        var client = new RecordingClient();
        using var content = new MemoryStream(new byte[] { 1, 2, 3 });
        var file = new FormFile(content, 0, content.Length, "file", name);
        Assert.Equal(expected, StatusOf(await Make(client, "POST").UploadDocument("ftl-qualify", file, default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task ATooLargeUploadAndAnUploadWithoutEditAreRefused()
    {
        var client = new RecordingClient();
        var huge = new FormFile(Stream.Null, 0, AgentBuilderController.MaxKnowledgeFileBytes + 1, "file", "big.pdf");
        Assert.Equal(413, StatusOf(await Make(client, "POST").UploadDocument("ftl-qualify", huge, default)));
        Assert.Equal(403, StatusOf(await Make(client, "POST", actions: new[] { "view" }).UploadDocument("ftl-qualify", huge, default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task ReadingAndWritingNeedEdit()
    {
        var client = new RecordingClient();
        Assert.Equal(403, StatusOf(await Make(client, "GET", actions: new[] { "view", "create" }).Data("ftl-qualify", "tables", default)));
        Assert.Equal(403, StatusOf(await Make(client, "POST", "{}", actions: new[] { "view" }).Data("ftl-qualify", "tables", default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task TheIfMatchHeaderBecomesTheBodyEtag_AndABodyEtagWins()
    {
        var client = new RecordingClient();
        await Make(client, "PUT", "{\"rows\":[]}", "W/\"r4\"").Data("ftl-qualify", "tables/t1", default);
        await Make(client, "PUT", "{\"rows\":[],\"etag\":\"r9\"}", "\"r4\"").Data("ftl-qualify", "tables/t1", default);
        using var first = JsonDocument.Parse(client.Calls[0].Body!);
        using var second = JsonDocument.Parse(client.Calls[1].Body!);
        Assert.Equal("r4", first.RootElement.GetProperty("etag").GetString());
        Assert.Equal("r9", second.RootElement.GetProperty("etag").GetString());
    }

    [Fact]
    public async Task DeleteNeedsAWellFormedEtagAndSendsItAsAQuery()
    {
        var client = new RecordingClient();
        Assert.Equal(422, StatusOf(await Make(client, "DELETE").Data("ftl-qualify", "tables/t1", default)));
        Assert.Equal(422, StatusOf(await Make(client, "DELETE", ifMatch: "v1-abc").Data("ftl-qualify", "tables/t1", default)));
        Assert.Empty(client.Calls);
        Assert.Equal(200, StatusOf(await Make(client, "DELETE", ifMatch: "\"r3\"").Data("ftl-qualify", "tables/t1", default)));
        Assert.Equal("agents/ftl-qualify/data/tables/t1?etag=r3", client.Calls[0].Path);
    }

    [Fact]
    public async Task RemovingADocumentNeedsNoEtag()
    {
        var client = new RecordingClient();
        Assert.Equal(200, StatusOf(await Make(client, "DELETE").Data("ftl-qualify", "documents/Manual.pdf", default)));
        Assert.Equal("agents/ftl-qualify/data/documents/Manual.pdf", client.Calls[0].Path);
    }

    [Fact]
    public async Task OnlyKnownQueryKeysAreForwardedAndNumbersAreChecked()
    {
        var client = new RecordingClient();
        Assert.Equal(200, StatusOf(await Make(client, "GET", query: "?q=a%20b&offset=10&limit=5&evil=1").Data("ftl-qualify", "tables/t1/rows", default)));
        Assert.Equal("agents/ftl-qualify/data/tables/t1/rows?q=a%20b&offset=10&limit=5", client.Calls[0].Path);
        Assert.Equal(400, StatusOf(await Make(client, "GET", query: "?offset=-1").Data("ftl-qualify", "tables/t1/rows", default)));
        Assert.Single(client.Calls);
    }

    [Fact]
    public async Task BadBodiesAreRefusedBeforeTheAgents_AndAgentRefusalsPassThrough()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(409, "{\"detail\":{\"error\":\"stale_etag\",\"current_etag\":\"r5\"}}") };
        Assert.Equal(400, StatusOf(await Make(client, "POST", "not json").Data("ftl-qualify", "tables", default)));
        Assert.Equal(400, StatusOf(await Make(client, "POST", "[1]").Data("ftl-qualify", "tables", default)));
        Assert.Empty(client.Calls);
        Assert.Equal(409, StatusOf(await Make(client, "PUT", "{\"rows\":[]}", "r1").Data("ftl-qualify", "tables/t1", default)));
        Assert.Equal(404, StatusOf(await Make(client, "GET").Data("Not A Slug", "tables", default)));
    }
}
