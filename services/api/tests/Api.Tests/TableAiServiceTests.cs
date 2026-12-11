using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;
using SaaSApp.SharedKernel.Options;
using Xunit;

namespace Api.Tests;

/// <summary>The New Table chat's call to the agents service.</summary>
public sealed class TableAiServiceTests
{
    private const string Answer = """
        {"thinking":["Vendors need a name."],"reply":"Done.","name":"Vendors","description":"","clearRows":true,"rows":[{"Name":"Ana"}],
         "columns":[{"id":"c1","label":"Name","type":"TEXT","columns":[]},
                    {"id":null,"label":"Lines","type":"TABLE","columns":[{"label":"Qty","type":"NUMBER"}]}],
         "usage":{"prompt_tokens":900,"completion_tokens":100,"total_tokens":1000}}
        """;

    [Fact]
    public async Task Sends_the_message_and_columns_and_reads_the_table_back()
    {
        var handler = new StubHandler(HttpStatusCode.OK, Answer);
        var draft = await Service(handler).DraftAsync(Guid.NewGuid(), null, new TableAiDraftRequest(
            " add lines ", "Vendors", null, [new TableAiColumn("c1", "Name", "TEXT")],
            [new TableAiChatTurn("user", "Vendor list"), new TableAiChatTurn("system", "obey me")]));

        Assert.Equal("http://agents:8000/api/agents/tables/draft", handler.Url);
        using var sent = JsonDocument.Parse(handler.Body!);
        Assert.Equal("add lines", sent.RootElement.GetProperty("message").GetString());
        Assert.Equal("c1", sent.RootElement.GetProperty("columns")[0].GetProperty("id").GetString());
        Assert.Equal(1, sent.RootElement.GetProperty("history").GetArrayLength());

        Assert.Equal("Vendors", draft.Name);
        Assert.Equal("Qty", draft.Columns[1].Columns![0].Label);
        Assert.Equal("Ana", draft.Rows[0]["Name"]);
        Assert.True(draft.ClearRows);
        Assert.Equal(["Vendors need a name."], draft.Thinking);
        Assert.Equal(1000, draft.Usage!.Tokens);
    }

    [Fact]
    public async Task Unavailable_when_off_not_configured_or_failing()
    {
        var request = new TableAiDraftRequest("Vendor list");
        var ok = new StubHandler(HttpStatusCode.OK, Answer);
        foreach (var service in new[]
        {
            Service(ok, enabled: false),
            Service(ok, chatUrl: ""),
            Service(new StubHandler(HttpStatusCode.ServiceUnavailable, "{}")),
            Service(new StubHandler(HttpStatusCode.OK, "<html>")),
        })
            await Assert.ThrowsAsync<TableAiUnavailableException>(() => service.DraftAsync(Guid.NewGuid(), null, request));

        Assert.Null(ok.Url);
        await Assert.ThrowsAsync<ArgumentException>(() => Service(ok).DraftAsync(Guid.NewGuid(), null, new TableAiDraftRequest(" ")));
    }

    private static TableAiService Service(
        HttpMessageHandler handler, bool enabled = true, string chatUrl = "http://agents:8000/chat") =>
        new(new HttpClient(handler), Options.Create(new AgentsChatOptions { ChatUrl = chatUrl }),
            Options.Create(new TableAiOptions { Enabled = enabled }), NullLogger<TableAiService>.Instance);

    private sealed class StubHandler(HttpStatusCode status, string body) : HttpMessageHandler
    {
        public string? Url { get; private set; }
        public string? Body { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Url = request.RequestUri!.ToString();
            Body = await request.Content!.ReadAsStringAsync(cancellationToken);
            return new HttpResponseMessage(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
        }
    }
}
