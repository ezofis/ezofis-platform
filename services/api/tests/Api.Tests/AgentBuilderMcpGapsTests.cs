using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

/// <summary>
/// MCP slice S7: the Agent Builder gaps G-02 (one agent), G-04 (idempotent evaluation start), G-06 (whole-definition save), G-13 (publish pinned by
/// If-Match) and G-14 (X-Expect-Save-Mode) as the API passes them to the agents service (contracts/agent-builder/mcp-tools.md section 9).
/// </summary>
public class AgentBuilderMcpGapsTests
{
    private const string Etag = "v3-0123456789abcdef";

    private static JsonElement Json(string text) => JsonDocument.Parse(text).RootElement;

    // ------------------------------------------------------------------------------------------------ G-02

    [Fact]
    public async Task AgentGet_ReadsTheOneAgentRow_AndAddsUsedBy_NullWhenWorkflowsCannotBeRead()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{\"slug\":\"expense-check\",\"etag\":\"" + Etag + "\",\"save\":{\"mode\":\"draft\"}}") };
        var result = Assert.IsType<ContentResult>(await Controller(client, new FakeAuthorizer(false, "view")).AgentGet("expense-check", default));

        Assert.Equal(200, result.StatusCode);
        Assert.Equal("agent-overview/expense-check", client.Calls.Single().Path);
        var body = JsonNode.Parse(result.Content!)!.AsObject();
        Assert.Equal(Etag, body["etag"]!.GetValue<string>());
        Assert.True(body.ContainsKey("used_by"));
        Assert.Null(body["used_by"]);
    }

    [Fact]
    public async Task AgentGet_NeedsView_AndRefusesABadSlugWithoutCallingTheAgents()
    {
        var client = new RecordingClient();
        Assert.Equal(403, StatusOf(await Controller(client, new FakeAuthorizer(false, "edit")).AgentGet("expense-check", default)));
        Assert.IsType<NotFoundResult>(await Controller(client, new FakeAuthorizer(false, "view")).AgentGet("../x", default));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task AgentGet_PassesA404Through()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(404, "{\"detail\":\"Agent not found.\"}") };
        Assert.Equal(404, StatusOf(await Controller(client, new FakeAuthorizer(false, "view")).AgentGet("nobody", default)));
    }

    // ------------------------------------------------------------------------------------------------ G-06

    [Fact]
    public async Task DefinitionPut_SendsTheDefinitionWithTheEtag_FromIfMatchOrTheBody()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "edit"), configure: http => http.Request.Headers["If-Match"] = $"\"{Etag}\"");
        var result = await controller.AgentDefinitionPut("expense-check", new(Json("\"agent: expense-check\""), "YAML", null, "From my repo"), default);

        Assert.Equal(200, StatusOf(result));
        var call = client.Calls.Single();
        Assert.Equal(HttpMethod.Put, call.Method);
        Assert.Equal("agents/expense-check/definition", call.Path);
        var body = JsonNode.Parse(call.Body!)!;
        Assert.Equal("agent: expense-check", body["definition"]!.GetValue<string>());
        Assert.Equal(Etag, body["etag"]!.GetValue<string>());
        Assert.Equal("yaml", body["format"]!.GetValue<string>());
        Assert.Equal("From my repo", body["note"]!.GetValue<string>());

        var fromBody = new RecordingClient();
        await Controller(fromBody, new FakeAuthorizer(false, "edit")).AgentDefinitionPut("expense-check", new(Json("{\"agent\":\"expense-check\"}"), null, Etag, null), default);
        Assert.Equal(Etag, JsonNode.Parse(fromBody.Calls.Single().Body!)!["etag"]!.GetValue<string>());
    }

    [Fact]
    public async Task DefinitionPut_NeedsEdit_ADefinition_AndAnEtag()
    {
        var client = new RecordingClient();
        Assert.Equal(403, StatusOf(await Controller(client, new FakeAuthorizer(false, "view", "create")).AgentDefinitionPut("expense-check", new(Json("\"agent: x\""), null, Etag, null), default)));
        Assert.Equal(400, StatusOf(await Controller(client, new FakeAuthorizer(false, "edit")).AgentDefinitionPut("expense-check", new(null, null, Etag, null), default)));
        var noEtag = await Controller(client, new FakeAuthorizer(false, "edit")).AgentDefinitionPut("expense-check", new(Json("\"agent: x\""), null, "nonsense", null), default);
        Assert.Equal(422, StatusOf(noEtag));
        Assert.Contains("etag_required", JsonSerializer.Serialize(Assert.IsType<ObjectResult>(noEtag).Value));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task DefinitionPut_Check_NeedsNoEtag_AndAdoptIsPassedOn()
    {
        var client = new RecordingClient();
        var check = await Controller(client, new FakeAuthorizer(false, "edit"))
            .AgentDefinitionPut("expense-check", new(Json("\"agent: other\""), "yaml", null, null, true), default, check: true);

        Assert.Equal(200, StatusOf(check));
        var call = client.Calls.Single();
        Assert.Equal("agents/expense-check/definition?check=true", call.Path);
        var body = JsonNode.Parse(call.Body!)!;
        Assert.True(body["adopt"]!.GetValue<bool>());
        Assert.Null(body["etag"]);

        // A save still needs the ETag; adopt is only sent when asked for.
        var save = new RecordingClient();
        await Controller(save, new FakeAuthorizer(false, "edit")).AgentDefinitionPut("expense-check", new(Json("\"agent: expense-check\""), null, Etag, null), default);
        Assert.Equal("agents/expense-check/definition", save.Calls.Single().Path);
        Assert.Null(JsonNode.Parse(save.Calls.Single().Body!)!["adopt"]);
        Assert.Equal(403, StatusOf(await Controller(new RecordingClient(), new FakeAuthorizer(false, "view"))
            .AgentDefinitionPut("expense-check", new(Json("\"agent: x\""), null, null, null, true), default, check: true)));
    }

    // ------------------------------------------------------------------------------------------------ G-13

    [Fact]
    public async Task Publish_PassesIfMatchOn_OnlyWhenSent_AndRefusesAMalformedOne()
    {
        var id = Guid.NewGuid().ToString();
        var pinned = new RecordingClient();
        await Controller(pinned, new FakeAuthorizer(false, "edit"), configure: http => http.Request.Headers["If-Match"] = $"W/\"{Etag}\"").Publish(id, null, default);
        Assert.Equal(Etag, pinned.Headers.Single()["If-Match"]);

        var web = new RecordingClient();
        await Controller(web, new FakeAuthorizer(false, "edit")).Publish(id, null, default);
        Assert.False(web.Headers.Single().ContainsKey("If-Match"));

        var bad = new RecordingClient();
        var result = await Controller(bad, new FakeAuthorizer(false, "edit"), configure: http => http.Request.Headers["If-Match"] = "*").Publish(id, null, default);
        Assert.Equal(422, StatusOf(result));
        Assert.Empty(bad.Calls);
    }

    [Fact]
    public async Task Publish_StaleEtagFromTheAgents_PassesThrough()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(409, "{\"detail\":{\"error\":\"stale_etag\",\"current_etag\":\"v4-aa\"}}") };
        var result = Assert.IsType<ContentResult>(await Controller(client, new FakeAuthorizer(false, "edit"), configure: http => http.Request.Headers["If-Match"] = Etag)
            .Publish(Guid.NewGuid().ToString(), null, default));
        Assert.Equal(409, result.StatusCode);
        Assert.Contains("stale_etag", result.Content);
    }

    // ------------------------------------------------------------------------------------------------ G-04

    [Fact]
    public async Task StartEvaluation_PassesTheIdempotencyKeyOn_AndRefusesAMalformedOne()
    {
        var keyed = new RecordingClient();
        await Controller(keyed, new FakeAuthorizer(false, "edit"), configure: http => http.Request.Headers["Idempotency-Key"] = "retry-same-start")
            .StartEvaluation("expense-check", Json("{}"), default);
        Assert.Equal("retry-same-start", keyed.Headers.Single()["Idempotency-Key"]);

        var plain = new RecordingClient();
        await Controller(plain, new FakeAuthorizer(false, "edit")).StartEvaluation("expense-check", Json("{}"), default);
        Assert.False(plain.Headers.Single().ContainsKey("Idempotency-Key"));

        var bad = new RecordingClient();
        var result = await Controller(bad, new FakeAuthorizer(false, "edit"), configure: http => http.Request.Headers["Idempotency-Key"] = "short")
            .StartEvaluation("expense-check", Json("{}"), default);
        Assert.Equal(422, StatusOf(result));
        Assert.Empty(bad.Calls);
    }

    [Fact]
    public async Task StartEvaluation_ARunningEvaluationIsNamedInThe409()
    {
        var client = new RecordingClient
        {
            Respond = _ => new AgentBuilderReply(409, "{\"detail\":{\"error\":\"evaluation_running\",\"detail\":\"running\",\"evaluation\":{\"id\":\"e1\",\"state\":\"running\"}}}"),
        };
        var result = Assert.IsType<ContentResult>(await Controller(client, new FakeAuthorizer(false, "edit")).StartEvaluation("expense-check", Json("{}"), default));
        Assert.Equal(409, result.StatusCode);
        Assert.Equal("e1", JsonNode.Parse(result.Content!)!["evaluation"]!["id"]!.GetValue<string>());
    }

    // ------------------------------------------------------------------------------------------------ G-14

    [Theory]
    [InlineData("draft", "draft")]
    [InlineData(" LIVE ", "live")]
    [InlineData("maybe", null)]
    public async Task SectionSave_PassesXExpectSaveModeOn_OnlyForDraftOrLive(string sent, string? forwarded)
    {
        var client = new RecordingClient();
        await Controller(client, new FakeAuthorizer(false, "edit"), configure: http => http.Request.Headers["X-Expect-Save-Mode"] = sent)
            .DraftSectionPut("expense-check", "instructions", new(Json("\"Decide.\""), null, Etag), default);
        var headers = client.Headers.Single();
        if (forwarded == null)
            Assert.False(headers.ContainsKey("X-Expect-Save-Mode"));
        else
            Assert.Equal(forwarded, headers["X-Expect-Save-Mode"]);
    }

    [Fact]
    public async Task ExpectSaveMode_IsNotSentOnReads_AndReachesDataWrites()
    {
        var reads = new RecordingClient();
        await Controller(reads, new FakeAuthorizer(false, "edit"), configure: http => http.Request.Headers["X-Expect-Save-Mode"] = "draft").DraftGet("expense-check", default);
        Assert.All(reads.Headers, h => Assert.False(h.ContainsKey("X-Expect-Save-Mode")));

        var definition = new RecordingClient();
        await Controller(definition, new FakeAuthorizer(false, "edit"), configure: http =>
        {
            http.Request.Headers["X-Expect-Save-Mode"] = "draft";
            http.Request.Headers["If-Match"] = Etag;
        }).AgentDefinitionPut("expense-check", new(Json("\"agent: expense-check\""), null, null, null), default);
        Assert.Equal("draft", definition.Headers.Single()["X-Expect-Save-Mode"]);
    }

    // ------------------------------------------------------------------------------------------------ G-08: upload sessions (S5)

    [Theory]
    [InlineData("Invoice (7).pdf")]
    [InlineData("../../scan.png")]
    [InlineData("a name with spaces and émojis 🙂.docx")]
    public async Task AnUploadSessionTestFilePath_IsASampleFileATestRunAccepts(string fileName)
    {
        // UploadTargetFinisher (agent_test_file) answers test_file.path from BuildTestFilePath; agent_test_run takes it as a sample file.
        var path = AgentBuilderController.BuildTestFilePath(fileName, DateTime.UtcNow);
        Assert.True(AgentBuilderController.IsTestFilePath(path), path);
        var client = new RecordingClient();
        var result = await Controller(client, new FakeAuthorizer(true)).StartTestRun(
            new("ftl-qualify", null, new("sample_files", new() { path }, null, null), null, null), default);
        Assert.NotEqual(400, StatusOf(result));
        Assert.Contains(client.Calls, c => c.Body != null && c.Body.Contains(path));
    }

    // ------------------------------------------------------------------------------------------------ the client

    [Fact]
    public async Task Client_SendsOnlyTheForwardableHeaders()
    {
        var handler = new StubHandler { Respond = () => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}") } };
        var caller = new AgentBuilderCaller(Tenant, Guid.NewGuid().ToString("D"), false, new[] { "edit" }, "c-1");
        await RealClient(handler).SendAsync(caller, HttpMethod.Post, "agents/x/evaluations", "{}", new Dictionary<string, string>
        {
            ["Idempotency-Key"] = "retry-same-start",
            ["X-Expect-Save-Mode"] = "draft",
            ["If-Match"] = Etag,
            ["X-Actor-Role"] = "staff",
            ["X-Gateway-Key"] = "attacker",
        }, default);

        var h = handler.Request!.Headers;
        Assert.Equal("retry-same-start", h.GetValues("Idempotency-Key").Single());
        Assert.Equal("draft", h.GetValues("X-Expect-Save-Mode").Single());
        Assert.Equal(Etag, h.GetValues("If-Match").Single());
        Assert.Equal("tenant_user", h.GetValues("X-Actor-Role").Single());
        Assert.Equal(Key, h.GetValues("X-Gateway-Key").Single());
    }
}
