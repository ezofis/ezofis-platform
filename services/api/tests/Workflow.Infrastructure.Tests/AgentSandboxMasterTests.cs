using System.Reflection;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;
using static SaaSApp.Workflow.Infrastructure.Tests.AgentEngineTestSupport;
using MsOptions = Microsoft.Extensions.Options.Options;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>A run may add a missing entry (a PO) to the table its step reads as a master only in a sandbox workspace.</summary>
public sealed class AgentSandboxMasterTests
{
    private static readonly Guid Tenant = Guid.NewGuid(), User = Guid.NewGuid(), Wf = Guid.NewGuid(), Inst = Guid.NewGuid();
    private static readonly Guid Master = Guid.Parse("85dc9cd7-63ef-4d19-a23e-b13159c87534");

    public class FakeTables : DispatchProxy
    {
        public IReadOnlySet<Guid>? MayAddTo;
        public int Calls;

        protected override object? Invoke(MethodInfo? method, object?[]? args)
        {
            if (method!.Name != nameof(IDataTableService.ApplyAgentChangesAsync))
                throw new NotSupportedException(method.Name);
            Calls++;
            MayAddTo = (IReadOnlySet<Guid>?)args![4];
            return Task.FromResult<IReadOnlyList<DataTableAgentResult>>([new("PO Master", "add", "PO-1001", true, null)]);
        }
    }

    [Theory]
    [InlineData(true, "table:85dc9cd7-63ef-4d19-a23e-b13159c87534", true)]
    [InlineData(false, "table:85dc9cd7-63ef-4d19-a23e-b13159c87534", false)]
    [InlineData(true, "85dc9cd7-63ef-4d19-a23e-b13159c87534", false)]
    public async Task Only_a_sandbox_step_that_reads_a_table_may_add_to_it(bool sandbox, string source, bool expected)
    {
        var envelope = Envelope("ftl-qualify.qualify") with
        {
            TableChanges =
            [
                new DataTableAgentChange
                {
                    TableId = Master.ToString(), Table = "po_master", Action = "add", Key = "c_po", KeyValue = "PO-1001",
                    Values = new() { ["c_po"] = "PO-1001" },
                },
            ],
        };
        var env = new FakeEnv
        {
            Sandbox = sandbox,
            Context = Context("act_qualify", Node("act_qualify") with { RecordSources = new() { ["po_master"] = source } }),
        };
        var (progress, _) = StubProxy<IApAgentJobProgressService>.Create();
        var tables = DispatchProxy.Create<IDataTableService, FakeTables>();
        var runs = new FakeRuns([envelope]);
        var summary = new FakeSummary();
        var prepRun = runs.Seed(Envelope("document-preparation.prepared"));
        summary.Rows[(Inst, "act_prep")] = new AgentTicketSummaryRow(Inst, "act_prep", Wf, "Prep", "document-preparation", 1, Guid.Parse(prepRun),
            "succeeded", "READY", null, null, null, null, null, null, null, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow);
        var service = new AgentStepService(
            env, runs, progress, MsOptions.Create(new AgentEngineOptions { PollIntervalMs = 1, TransientWaitSeconds = 0 }),
            NullLogger<AgentStepService>.Instance, new FakeMapper(), summary, summary, tables: tables);

        await service.ExecuteAsync(new AgentJobArgs(Tenant, User, Wf, Inst, "act_qualify", "form-1", null, 1), "job");

        var fake = (FakeTables)(object)tables;
        Assert.Equal(1, fake.Calls);
        Assert.Equal(expected, fake.MayAddTo?.Contains(Master) == true);
        Assert.Contains("Table PO Master: added PO-1001.", Assert.Single(env.Moves).Comments);
    }
}
