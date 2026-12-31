using System.Net;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Controllers;
using SaaSApp.MultiTenancy;
using SaaSApp.SharedKernel.Options;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>The Prompt agent's test run: the sample and the settings go to the agents service for the signed-in tenant.</summary>
public sealed class PromptAgentTryTests
{
    private static readonly Guid Tenant = Guid.NewGuid();

    private sealed class AgentsStub(HttpStatusCode status, string answer) : HttpMessageHandler, IHttpClientFactory
    {
        public string? Url { get; private set; }
        public string? Body { get; private set; }

        public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Url = request.RequestUri!.AbsolutePath;
            Body = await request.Content!.ReadAsStringAsync(cancellationToken);
            return new HttpResponseMessage(status) { Content = new StringContent(answer, Encoding.UTF8, "application/json") };
        }
    }

    private sealed class FixedTenant : ITenantProvider
    {
        public Guid? GetTenantId() => Tenant;
    }

    private static PromptAgentPromptsController Controller(AgentsStub stub) =>
        new(stub, new FixedTenant(), Microsoft.Extensions.Options.Options.Create(new AgentsChatOptions { ChatUrl = "http://agents.test/chat" }),
            NullLogger<PromptAgentPromptsController>.Instance);

    private static FormFile Sample() => new(new MemoryStream("%PDF"u8.ToArray()), 0, 4, "file", "sample.pdf")
    {
        Headers = new HeaderDictionary(),
        ContentType = "application/pdf"
    };

    [Fact]
    public async Task Sends_the_sample_for_the_signed_in_tenant_and_returns_the_answer()
    {
        var stub = new AgentsStub(HttpStatusCode.OK, """{"status":"FAILED","error":"Required but empty: supplier","json":{"total":5},"text":"{}","ms":12}""");

        var result = await Controller(stub).Try(Guid.NewGuid(), "own", """{"prompt":"Read it."}""", Sample(), CancellationToken.None);

        var answer = Assert.IsType<PromptAgentPromptsController.PromptAgentTryDto>(Assert.IsType<OkObjectResult>(result).Value);
        Assert.Equal(("FAILED", "Required but empty: supplier", 12), (answer.Status, answer.Error, answer.Ms));
        Assert.Equal(5, answer.Json!.Value.GetProperty("total").GetInt32());
        Assert.Equal("/api/agents/prompt-agent/prompt/try", stub.Url);
        Assert.Contains(Tenant.ToString("D"), stub.Body);
        Assert.Contains("sample.pdf", stub.Body);
    }

    [Theory]
    [InlineData("ocr_to_json", """{"prompt":"Read it."}""")]
    [InlineData("own", " ")]
    public async Task Needs_an_own_prompt(string step, string settings)
    {
        var stub = new AgentsStub(HttpStatusCode.OK, "{}");

        Assert.IsType<BadRequestObjectResult>(await Controller(stub).Try(Guid.NewGuid(), step, settings, null, CancellationToken.None));
        Assert.Null(stub.Url);
    }
}
