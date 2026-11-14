using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Services;
using static SaaSApp.Workflow.Infrastructure.Tests.AgentEngineTestSupport;
using MsOptions = Microsoft.Extensions.Options.Options;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Runs only when AGENT_E2E_URL, AGENT_E2E_KEY and SLA_E2E_POSTGRES are set (see services/agents/scripts/agent_builder_local_server.py); skipped otherwise.</summary>
public sealed class RealAgentsFactAttribute : FactAttribute
{
    public RealAgentsFactAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("AGENT_E2E_URL"))
            || string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("AGENT_E2E_KEY"))
            || string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("SLA_E2E_POSTGRES")))
            Skip = "Set AGENT_E2E_URL, AGENT_E2E_KEY and SLA_E2E_POSTGRES to run the chain against the local real agents server (scripted model).";
    }
}

/// <summary>
/// P2-I: the chain on one ticket, end to end, with no model and no nonprod: the REAL <see cref="AgentRunClient"/> over HTTP to the REAL agents routers
/// (scripted model), the real <see cref="AgentStepService"/>, the real mapper (fake form store: no tenant form DB here), the real summary store on a
/// scratch Postgres, then the ticket-view read path (<c>ListInstanceRunsAsync</c> and the version summary the web asks for).
/// </summary>
public sealed class AgentRealServiceChainTests
{
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-4111-8111-111111111111"), User = Guid.NewGuid(), Wf = Guid.NewGuid();

    private sealed class Tenancy(string connectionString) : ITenantContext, SaaSApp.MultiTenancy.ITenantConnectionProvider
    {
        public Guid? TenantId => Tenant;
        public string? ConnectionString => connectionString;
        public void SetConnectionString(string value) { }
    }

    private static byte[] BlankPdf() => Encoding.ASCII.GetBytes(
        "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n" +
        "trailer<</Root 1 0 R/Size 4>>\n%%EOF\n");

    private static IAgentRunClient Client(HttpClient http, Tenancy tenant) => new AgentRunClient(
        http,
        MsOptions.Create(new AgentRunClientOptions { BaseUrl = Environment.GetEnvironmentVariable("AGENT_E2E_URL"), GatewayKey = Environment.GetEnvironmentVariable("AGENT_E2E_KEY") }),
        MsOptions.Create(new AgentsChatOptions()),
        MsOptions.Create(new AgentEngineOptions { PollIntervalMs = 50 }),
        tenant,
        new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["AgentBuilder:Enabled"] = "true" }).Build(),
        NullLogger<AgentRunClient>.Instance);

    private static async Task<string> NewDatabase()
    {
        var server = Environment.GetEnvironmentVariable("SLA_E2E_POSTGRES")!;
        var name = $"agent_chain_e2e_{Guid.NewGuid():N}";
        await using var admin = new NpgsqlConnection(server);
        await admin.OpenAsync();
        await using var create = new NpgsqlCommand($"CREATE DATABASE {name};", admin);
        await create.ExecuteNonQueryAsync();
        await using var schema = new NpgsqlConnection(new NpgsqlConnectionStringBuilder(server) { Database = name, Pooling = false }.ConnectionString);
        await schema.OpenAsync();
        await using var ddl = new NpgsqlCommand("CREATE SCHEMA IF NOT EXISTS workflow;", schema);
        await ddl.ExecuteNonQueryAsync();
        return new NpgsqlConnectionStringBuilder(server) { Database = name, Pooling = false }.ConnectionString;
    }

    private static async Task Drop(string connectionString)
    {
        var name = new NpgsqlConnectionStringBuilder(connectionString).Database;
        await using var admin = new NpgsqlConnection(Environment.GetEnvironmentVariable("SLA_E2E_POSTGRES"));
        await admin.OpenAsync();
        await using var drop = new NpgsqlCommand($"DROP DATABASE IF EXISTS {name} WITH (FORCE);", admin);
        await drop.ExecuteNonQueryAsync();
    }

    private static AgentJobArgs Args(Guid instance, string activityId) => new(Tenant, User, Wf, instance, activityId, "form-1");

    private static (AgentStepService Service, FakeEnv Env) Rig(IAgentRunClient runs, AgentTicketSummaryStore store, AgentOutputMapperTests.FakeStore form, string activityId, AgentNodeSettings node, IEnumerable<(string Name, byte[] Bytes, string Type)> files)
    {
        var env = new FakeEnv { Context = Context(activityId, node) };
        foreach (var (name, bytes, type) in files)
        {
            var path = $"agent-e2e/{Guid.NewGuid():N}_{name}";
            env.Files.Add(new AgentInputFile(Guid.NewGuid(), name, path, bytes.Length, type, DateTime.UtcNow));
            env.SmallFiles[path] = bytes;
        }

        var service = new AgentStepService(env, runs, StubProxy<IApAgentJobProgressService>.Create().Instance, MsOptions.Create(new AgentEngineOptions { PollIntervalMs = 50 }),
            NullLogger<AgentStepService>.Instance, new AgentOutputMapper(form), store, store);
        return (service, env);
    }

    [RealAgentsFact]
    public async Task A_readable_RFQ_goes_Preparation_then_Qualify_then_into_the_form_the_summary_row_and_the_ticket_view()
    {
        var connectionString = await NewDatabase();
        try
        {
            var tenancy = new Tenancy(connectionString);
            var store = new AgentTicketSummaryStore(tenancy);
            using var http = new HttpClient();
            var runs = Client(http, tenancy);
            var instance = Guid.NewGuid();
            var spec = ("spec.txt", Encoding.UTF8.GetBytes("SECTION 14100 - ELEVATOR MODERNIZATION\nProvide new roller guides for cars 1 to 3.\nBid due September 30, 2026.\n"), "text/plain");
            var form = new AgentOutputMapperTests.FakeStore();

            // 1) Document Preparation: reads the real file in the real service.
            var prepNode = Node("act_prep") with { Inputs = new AgentNodeInputs { Attachments = JsonSerializer.SerializeToElement("all") } };
            var (prep, prepEnv) = Rig(runs, store, form, "act_prep", prepNode, [spec]);
            await prep.ExecuteAsync(Args(instance, "act_prep"), "job-prep");
            var prepMove = Assert.Single(prepEnv.Moves);
            Assert.Equal("Ready", prepMove.Review);

            // 2) Qualify (same files): its output goes through the mapper into the form values on the move command.
            var qNode = Node("act_qualify") with { Form = AgentOutputMapperTests.QualifyNode().Form, Inputs = new AgentNodeInputs { Attachments = JsonSerializer.SerializeToElement("all") } };
            var (qual, qualEnv) = Rig(runs, store, form, "act_qualify", qNode, [spec]);
            await qual.ExecuteAsync(Args(instance, "act_qualify"), "job-qualify");
            var qualMove = Assert.Single(qualEnv.Moves);
            Assert.Equal("Qualify", qualMove.Review);
            Assert.NotNull(qualMove.FormDataFields);
            Assert.True(qualMove.FormDataFields!.ContainsKey("ctl_project_type"));
            Assert.True(qualMove.FormDataFields.ContainsKey("ctl_matched_items"));

            // 3) The summary rows (what the lists read) and the ticket view's read path.
            var rows = await store.ListForInstanceAsync(instance);
            Assert.Equal(2, rows.Count);
            Assert.All(rows, r => Assert.Equal("succeeded", r.Status));
            Assert.Contains(rows, r => r.AgentSlug == "ftl-qualify" && r.Outcome == "QUALIFY");

            var shown = await qual.ListInstanceRunsAsync(Wf, instance, null);
            Assert.Equal(2, shown.Count);
            Assert.All(shown, s =>
            {
                Assert.False(string.IsNullOrWhiteSpace(s.VersionId));
                Assert.Equal(1, s.Attempt);
                Assert.Equal(AgentRunStatuses.Succeeded, s.Run.Status);
            });

            // 4) The web asks the version summary by that id for the layout (output schema + x-display).
            var q = shown.Single(s => s.Run.Agent == "ftl-qualify");
            using var req = new HttpRequestMessage(HttpMethod.Get, $"{Environment.GetEnvironmentVariable("AGENT_E2E_URL")!.TrimEnd('/')}/internal/agent-builder/tenants/{Tenant:D}/agent-versions/{q.VersionId}/summary");
            req.Headers.Add("X-Gateway-Key", Environment.GetEnvironmentVariable("AGENT_E2E_KEY"));
            req.Headers.Add("X-Actor-Role", "tenant_user");
            req.Headers.Add("X-Actor-Perms", "view");
            req.Headers.Add("X-Actor", User.ToString("D"));
            req.Headers.Add("X-Tenant-Id", Tenant.ToString("D"));
            using var res = await http.SendAsync(req);
            Assert.Equal(System.Net.HttpStatusCode.OK, res.StatusCode);
            using var body = JsonDocument.Parse(await res.Content.ReadAsStringAsync());
            Assert.Equal("ftl-qualify", body.RootElement.GetProperty("agent").GetString());
            Assert.Contains("x-display", body.RootElement.GetProperty("output_schema").GetRawText());
        }
        finally
        {
            await Drop(connectionString);
        }
    }

    [RealAgentsFact]
    public async Task A_scanned_PDF_is_reported_needs_ocr_by_the_real_service_and_goes_to_review()
    {
        var connectionString = await NewDatabase();
        try
        {
            var tenancy = new Tenancy(connectionString);
            var store = new AgentTicketSummaryStore(tenancy);
            using var http = new HttpClient();
            var instance = Guid.NewGuid();
            var prepNode = Node("act_prep") with { Inputs = new AgentNodeInputs { Attachments = JsonSerializer.SerializeToElement("all") } };
            var (prep, env) = Rig(Client(http, tenancy), store, new AgentOutputMapperTests.FakeStore(), "act_prep", prepNode, [("scan.pdf", BlankPdf(), "application/pdf")]);
            await prep.ExecuteAsync(Args(instance, "act_prep"), "job-scan");
            var move = Assert.Single(env.Moves);
            Assert.Equal("Needs review", move.Review);
            var row = Assert.Single(await store.ListForInstanceAsync(instance));
            Assert.Equal("NEEDS_OCR", row.Outcome);
        }
        finally
        {
            await Drop(connectionString);
        }
    }
}
