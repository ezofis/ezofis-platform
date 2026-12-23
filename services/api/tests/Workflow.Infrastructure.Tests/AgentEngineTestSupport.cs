using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;
using WorkflowEntity = SaaSApp.Workflow.Domain.Entities.Workflow;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Fixtures, steps built from the committed RFQ excerpt, and hand-written fakes for the P2-B engine tests.</summary>
internal static class AgentEngineTestSupport
{
    public static string FixturesDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null && !Directory.Exists(Path.Combine(dir.FullName, "contracts", "agent-builder", "fixtures")))
            dir = dir.Parent;
        Assert.NotNull(dir);
        return Path.Combine(dir!.FullName, "contracts", "agent-builder", "fixtures");
    }

    public static string ReadFixture(params string[] parts) => File.ReadAllText(Path.Combine(new[] { FixturesDir() }.Concat(parts).ToArray()));

    public static AgentRunEnvelope Envelope(string name) =>
        JsonSerializer.Deserialize<AgentRunEnvelope>(ReadFixture("envelopes", name + ".json"))!;

    public static string RfqWorkflowJson() => ReadFixture("node-settings", "rfq-generic.workflow-excerpt.json");

    /// <summary>One WorkflowStep per block of the RFQ excerpt; ActionsJson = the block's outgoing Rules (as step sync stores them).</summary>
    public static IReadOnlyList<WorkflowStep> RfqSteps()
    {
        var wf = WorkflowEntity.Create(Guid.NewGuid(), "RFQ Process (generic)", null, TriggerType.Manual, Guid.NewGuid());
        using var doc = JsonDocument.Parse(RfqWorkflowJson());
        var rules = doc.RootElement.GetProperty("Rules").EnumerateArray().ToList();
        var steps = new List<WorkflowStep>();
        var order = 1;
        foreach (var block in doc.RootElement.GetProperty("Blocks").EnumerateArray())
        {
            var id = block.GetProperty("Id").GetString()!;
            var actions = rules.Where(r => r.GetProperty("FromBlockId").GetString() == id)
                .Select(r => new JsonObject
                {
                    ["Id"] = r.GetProperty("Id").GetString(),
                    ["ProceedAction"] = r.GetProperty("ProceedAction").GetString(),
                    ["ToBlockId"] = r.GetProperty("ToBlockId").GetString(),
                }).ToList();
            steps.Add(WorkflowStep.Create(
                wf.Id, id, StepType.Manual, order++, activityId: id, stageType: block.GetProperty("Type").GetString(),
                actionsJson: actions.Count == 0 ? null : new JsonArray(actions.Select(a => (JsonNode)a).ToArray()).ToJsonString()));
        }

        return steps;
    }

    public static AgentNodeSettings Node(string activityId)
    {
        Assert.True(WorkflowAgentNodeJson.TryRead(RfqWorkflowJson(), activityId, out var settings));
        return settings;
    }

    public static AgentNodeSettings With(this AgentNodeSettings s, Func<AgentNodeSettings, AgentNodeSettings> f) => f(s);

    public static AgentStepContext Context(string activityId, AgentNodeSettings? settings = null, IReadOnlyList<WorkflowStep>? steps = null)
    {
        steps ??= RfqSteps();
        var step = steps.First(s => s.ActivityId == activityId);
        return new AgentStepContext(step, steps, settings ?? Node(activityId), step.Name, "form-1", Guid.NewGuid(), null);
    }
}

/// <summary>Generic interface stub (DispatchProxy): every method returns a completed default unless a handler is registered by name.</summary>
public class StubProxy<T> : DispatchProxy where T : class
{
    public Dictionary<string, Func<object?[], object?>> Handlers { get; } = new();
    public List<(string Method, object?[] Args)> Calls { get; } = new();

    public static (T Instance, StubProxy<T> Stub) Create()
    {
        var instance = Create<T, StubProxy<T>>();
        return (instance, (StubProxy<T>)(object)instance);
    }

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
    {
        var name = targetMethod!.Name;
        Calls.Add((name, args ?? Array.Empty<object?>()));
        if (Handlers.TryGetValue(name, out var handler))
            return handler(args ?? Array.Empty<object?>());
        var rt = targetMethod.ReturnType;
        if (rt == typeof(Task))
            return Task.CompletedTask;
        if (rt.IsGenericType && rt.GetGenericTypeDefinition() == typeof(Task<>))
        {
            var inner = rt.GetGenericArguments()[0];
            var value = inner.IsValueType ? Activator.CreateInstance(inner) : null;
            return typeof(Task).GetMethod(nameof(Task.FromResult))!.MakeGenericMethod(inner).Invoke(null, new[] { value });
        }

        return rt.IsValueType && rt != typeof(void) ? Activator.CreateInstance(rt) : null;
    }
}

internal sealed class FakeEnv : IAgentStepEnvironment
{
    public AgentStepContext? Context { get; set; }
    public List<AgentInputFile> Files { get; } = new();
    public Dictionary<string, byte[]> SmallFiles { get; } = new();
    public Dictionary<string, string> TicketValues { get; } = new(StringComparer.OrdinalIgnoreCase);
    public bool OnActivity { get; set; } = true;
    public bool Sandbox { get; set; }
    public Task<bool> IsSandboxAsync(Guid tenantId, CancellationToken cancellationToken) => Task.FromResult(Sandbox);
    /// <summary>When set, the ticket stops being on the node after the first move (a real move).</summary>
    public List<MoveToNextStepCommand> Moves { get; } = new();
    public List<(Guid Instance, string Text, Guid By)> Comments { get; } = new();
    public Guid? Author { get; set; } = Guid.NewGuid();
    public Func<MoveToNextStepCommand, MoveToNextStepCommandResult>? MoveResult { get; set; }
    public int LoadCalls { get; private set; }

    public Task<AgentStepContext?> LoadAsync(Guid workflowId, Guid instanceId, string activityId, string? formIdHint, CancellationToken cancellationToken)
    {
        LoadCalls++;
        return Task.FromResult(Context);
    }

    public Task<IReadOnlyList<AgentInputFile>> ListFilesAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken) =>
        Task.FromResult<IReadOnlyList<AgentInputFile>>(Files);

    /// <summary>Files kept in connected storage, by repository item.</summary>
    public Dictionary<Guid, byte[]> ConnectedFiles { get; } = new();

    public Task<byte[]?> TryReadConnectedFileAsync(Guid tenantId, AgentInputFile file, long maxBytes, CancellationToken cancellationToken) =>
        Task.FromResult(file.ItemId is { } id && ConnectedFiles.TryGetValue(id, out var b) && b.Length <= maxBytes ? b : null);

    public Task<byte[]?> TryReadSmallFileAsync(Guid tenantId, string blobPath, long maxBytes, CancellationToken cancellationToken) =>
        Task.FromResult(SmallFiles.TryGetValue(blobPath, out var b) && b.Length <= maxBytes ? b : null);

    public Task<IReadOnlyDictionary<string, string>> LoadTicketValuesAsync(AgentStepContext context, Guid instanceId, IReadOnlyCollection<string> sources, CancellationToken cancellationToken) =>
        Task.FromResult<IReadOnlyDictionary<string, string>>(TicketValues.Where(kv => sources.Contains(kv.Key, StringComparer.OrdinalIgnoreCase)).ToDictionary(kv => kv.Key, kv => kv.Value));

    public List<AgentFormAnswer> FormAnswers { get; } = new();
    public Exception? FormAnswersThrow { get; set; }
    public int FormAnswerCalls { get; private set; }

    public Task<IReadOnlyList<AgentFormAnswer>> LoadFormAnswersAsync(AgentStepContext context, Guid workflowId, CancellationToken cancellationToken)
    {
        FormAnswerCalls++;
        if (FormAnswersThrow != null)
            throw FormAnswersThrow;
        return Task.FromResult<IReadOnlyList<AgentFormAnswer>>(FormAnswers);
    }

    public Task<bool> IsTicketOnActivityAsync(Guid instanceId, string activityId, CancellationToken cancellationToken) => Task.FromResult(OnActivity);

    public Task<MoveToNextStepCommandResult> MoveAsync(MoveToNextStepCommand command, CancellationToken cancellationToken)
    {
        Moves.Add(command);
        OnActivity = false; // the ticket has left the node
        return Task.FromResult(MoveResult?.Invoke(command)
            ?? new MoveToNextStepCommandResult(true, "ok", Guid.NewGuid(), "Next", 2, false));
    }

    public Task AddCommentAsync(Guid workflowId, Guid instanceId, string comment, Guid createdBy, CancellationToken cancellationToken)
    {
        Comments.Add((instanceId, comment, createdBy));
        return Task.CompletedTask;
    }

    public Task<Guid?> ResolveCommentAuthorAsync(Guid tenantId, CancellationToken cancellationToken) => Task.FromResult(Author);
}

/// <summary>Scriptable run client: each StartAsync pops the next scripted envelope (the last one repeats).</summary>
internal sealed class FakeRuns : IAgentRunClient
{
    private readonly Queue<AgentRunEnvelope> _script;
    private AgentRunEnvelope _last;
    private readonly Dictionary<string, AgentRunEnvelope> _byRun = new();
    public List<AgentRunRequest> Starts { get; } = new();
    public Exception? StartThrows { get; set; }

    public FakeRuns(params AgentRunEnvelope[] script)
    {
        _script = new Queue<AgentRunEnvelope>(script);
        _last = script.Last();
    }

    /// <summary>Stores a finished run as if it had been started earlier (upstream steps read it by id).</summary>
    public string Seed(AgentRunEnvelope env)
    {
        var id = Guid.NewGuid().ToString("D");
        _byRun[id] = env with { RunId = id };
        return id;
    }

    public Task<AgentRunStartResult> StartAsync(AgentRunRequest request, CancellationToken cancellationToken = default)
    {
        Starts.Add(request);
        if (StartThrows != null)
            throw StartThrows;
        var env = _script.Count > 0 ? _script.Dequeue() : _last;
        _last = env;
        var runId = Guid.NewGuid().ToString("D");
        _byRun[runId] = env with { RunId = runId };
        return Task.FromResult(new AgentRunStartResult(runId, true, AgentRunStatuses.Running, request.CorrelationId));
    }

    public Task<AgentRunEnvelope?> GetAsync(string runId, CancellationToken cancellationToken = default) =>
        Task.FromResult(_byRun.TryGetValue(runId, out var e) ? e : null);

    public Task<AgentRunEnvelope> WaitAsync(string runId, TimeSpan timeout, CancellationToken cancellationToken = default) =>
        Task.FromResult(_byRun[runId]);
}

internal sealed class FakeMapper : IAgentOutputMapper
{
    public List<AgentMapRequest> Built { get; } = new();
    public List<AgentMapRequest> Written { get; } = new();
    public Exception? BuildThrows { get; set; }
    public IReadOnlyList<AgentMapWarning> Warnings { get; set; } = new[] { new AgentMapWarning("matched_items[1].category", "not an option") };

    public Task<AgentMapResult> BuildAsync(AgentMapRequest request, CancellationToken cancellationToken = default)
    {
        Built.Add(request);
        if (BuildThrows != null)
            throw BuildThrows;
        return Task.FromResult(new AgentMapResult
        {
            FormDataFields = new Dictionary<string, string> { ["ctl_reasoning"] = "mapped" },
            FormLineItemsJson = "[]",
            SkippedProtected = new[] { "ctl_company" },
            Warnings = Warnings,
        });
    }

    public Task<AgentMapWriteResult> WriteAsync(AgentMapRequest request, CancellationToken cancellationToken = default)
    {
        Written.Add(request);
        return Task.FromResult(new AgentMapWriteResult(new[] { "ctl_reasoning" }, new[] { "ctl_company" }, Array.Empty<AgentMapWarning>()));
    }

    public Task<AgentMappingSuggestion> SuggestAsync(string formId, JsonElement outputSchema, CancellationToken cancellationToken = default) => throw new NotSupportedException();
    public Task<IReadOnlyList<AgentMappingIssue>> ValidateAsync(AgentNodeSettings settings, JsonElement outputSchema, CancellationToken cancellationToken = default) => throw new NotSupportedException();
}

internal sealed class FakeSummary : IAgentTicketSummaryWriter, IAgentTicketSummaryReader
{
    public Dictionary<(Guid, string), AgentTicketSummaryRow> Rows { get; } = new();
    public List<AgentTicketSummaryRow> Upserts { get; } = new();
    public bool UpsertThrows { get; set; }

    public Task UpsertAsync(AgentTicketSummaryRow row, CancellationToken cancellationToken = default)
    {
        if (UpsertThrows)
            throw new InvalidOperationException("summary store down");
        Upserts.Add(row);
        Rows[(row.InstanceId, row.ActivityId)] = row;
        return Task.CompletedTask;
    }

    public Task<AgentTicketSummaryRow?> GetAsync(Guid instanceId, string activityId, CancellationToken cancellationToken = default) =>
        Task.FromResult(Rows.TryGetValue((instanceId, activityId), out var r) ? r : null);

    public Task<IReadOnlyList<AgentTicketSummaryRow>> ListForInstanceAsync(Guid instanceId, CancellationToken cancellationToken = default) =>
        Task.FromResult<IReadOnlyList<AgentTicketSummaryRow>>(Rows.Where(kv => kv.Key.Item1 == instanceId).Select(kv => kv.Value).OrderBy(r => r.UpdatedAt).ToList());

    public Task<IReadOnlyDictionary<Guid, IReadOnlyList<AgentTicketSummaryRow>>> GetManyAsync(IReadOnlyCollection<Guid> instanceIds, CancellationToken cancellationToken = default) =>
        throw new NotSupportedException();
}
