using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Design;
using SaaSApp.Workflow.Application.Workflows.AgentUse;
using Xunit;

namespace SaaSApp.Api.Tests;

public sealed class WorkflowDesignTests
{
    private static readonly Guid Creator = Guid.Parse("11111111-1111-4111-8111-111111111111");
    private static readonly Guid Approver = Guid.Parse("22222222-2222-4222-8222-222222222222");
    private static readonly Guid Finance = Guid.Parse("33333333-3333-4333-8333-333333333333");
    private const string FormId = "44444444-4444-4444-8444-444444444444";

    private sealed class Store : IAgentUseWorkflowStore
    {
        public Dictionary<Guid, AgentUseWorkflowRecord> Workflows { get; } = new();
        public int Saves { get; private set; }

        public Task<bool> WorkflowNameTakenAsync(string name, CancellationToken ct = default) =>
            Task.FromResult(Workflows.Values.Any(w => string.Equals(w.Name, name, StringComparison.OrdinalIgnoreCase)));

        public Task<AgentUseWorkflowRecord?> GetWorkflowAsync(Guid id, CancellationToken ct = default) =>
            Task.FromResult(Workflows.GetValueOrDefault(id));

        public Task<IReadOnlyList<AgentUseWorkflowRecord>> ListWorkflowsAsync(int max, CancellationToken ct = default) =>
            Task.FromResult<IReadOnlyList<AgentUseWorkflowRecord>>(Workflows.Values.Take(max).ToList());

        public Task<IReadOnlyList<AgentUseFormControl>?> FormControlsAsync(string formId, CancellationToken ct = default) =>
            Task.FromResult<IReadOnlyList<AgentUseFormControl>?>(formId == FormId
                ? new[] { new AgentUseFormControl("amount", "Amount", "NUMBER"), new AgentUseFormControl("manager", "Manager", "SINGLE_SELECT") }
                : null);

        public Task<AgentUseFormCreated> CreateFormAsync(JsonObject formJson, CancellationToken ct = default) => throw new NotSupportedException();
        public Task DeleteFormAsync(string formId, CancellationToken ct = default) => throw new NotSupportedException();

        public Task<Guid> CreateWorkflowAsync(string name, JsonObject json, CancellationToken ct = default)
        {
            var id = Guid.NewGuid();
            Workflows[id] = new AgentUseWorkflowRecord(id, name, false, json.ToJsonString());
            return Task.FromResult(id);
        }

        public Task<bool> UpdateWorkflowAsync(Guid id, JsonNode json, CancellationToken ct = default)
        {
            if (!Workflows.TryGetValue(id, out var record))
                return Task.FromResult(false);
            Saves++;
            var live = json["settings"]?["publish"]?["publishOption"]?.GetValue<string>() == "PUBLISHED";
            Workflows[id] = record with { Json = json.ToJsonString(), Live = live };
            return Task.FromResult(true);
        }
    }

    private sealed class Directory : IWorkflowDesignDirectory
    {
        private static IReadOnlyDictionary<string, DesignPrincipal> Find(IEnumerable<string> values, params (string Key, Guid Id, string Name)[] known) =>
            values.Distinct()
                .Select(v => (v, Match: known.FirstOrDefault(k => k.Id.ToString() == v || string.Equals(k.Key, v, StringComparison.OrdinalIgnoreCase))))
                .Where(x => x.Match.Name != null)
                .ToDictionary(x => x.v, x => new DesignPrincipal(x.Match.Id, x.Match.Name));

        public Task<IReadOnlyDictionary<string, DesignPrincipal>> FindUsersAsync(IReadOnlyCollection<string> values, CancellationToken ct = default) =>
            Task.FromResult(Find(values, ("creator@x.test", Creator, "Creator"), ("approver@x.test", Approver, "Approver")));

        public Task<IReadOnlyDictionary<string, DesignPrincipal>> FindGroupsAsync(IReadOnlyCollection<string> values, CancellationToken ct = default) =>
            Task.FromResult(Find(values, ("Finance", Finance, "Finance")));

        public Task<int?> CountOpenRequestsAsync(Guid workflowId, CancellationToken ct = default) => Task.FromResult<int?>(3);
    }

    private readonly Store _store = new();
    private readonly WorkflowDesignService _service;

    public WorkflowDesignTests() => _service = new WorkflowDesignService(_store, new Directory());

    private static JsonElement Json(string text) => JsonDocument.Parse(text).RootElement.Clone();

    private static string[] Codes(JsonObject body) => body["issues"]!.AsArray().Select(i => i!["code"]!.GetValue<string>()).ToArray();

    private static JsonNode Step(JsonObject design, string id) => design["steps"]!.AsArray().Single(s => s!["step_id"]!.GetValue<string>() == id)!;

    private static string[] Ways(JsonObject design, string id) =>
        Step(design, id)["ways_out"]!.AsArray().Select(w => $"{w!["way_out"]!.GetValue<string>()}>{w["to_step_id"]!.GetValue<string>()}").ToArray();

    private async Task<(Guid Id, string ETag)> NewFormWorkflowAsync(string name = "Invoices")
    {
        var made = await _service.NewAsync(new DesignNewWorkflowRequest(name, null, new DesignStart("form", FormId)), Creator);
        Assert.Equal(201, made.Status);
        return (Guid.Parse(made.Body["workflow_id"]!.GetValue<string>()), made.ETag!);
    }

    private async Task<JsonObject> ReadAsync(Guid id) => (await _service.GetAsync(id)).Body;

    private Task<DesignResult> AddApprovalAsync(Guid id, string etag, string name = "Manager approval", string after = "start") =>
        _service.AddStepAsync(id, etag, new DesignStepAddRequest("approval", name, after,
            Assignees: new List<DesignAssignee> { new("user", "approver@x.test") }));

    [Fact]
    public async Task New_workflow_is_a_draft_from_start_to_end_without_errors()
    {
        var (id, etag) = await NewFormWorkflowAsync();
        var design = await ReadAsync(id);

        Assert.Equal("draft", design["state"]!.GetValue<string>());
        Assert.Equal(etag, design["etag"]!.GetValue<string>());
        Assert.Equal(new[] { "Submit>end" }, Ways(design, "start"));
        Assert.Empty(Codes(design));
        Assert.Equal($"/workflow-builder/{id:D}", design["editor_url"]!.GetValue<string>());
    }

    [Theory]
    [InlineData("nothing", null, null, 422)]
    [InlineData("form", null, null, 422)]
    [InlineData("document", null, null, 422)]
    [InlineData("form", "55555555-5555-4555-8555-555555555555", null, 404)]
    public async Task New_workflow_refuses_a_bad_start(string kind, string? formId, string? repositoryId, int status)
    {
        var made = await _service.NewAsync(new DesignNewWorkflowRequest("X", null, new DesignStart(kind, formId, repositoryId)), Creator);

        Assert.Equal(status, made.Status);
        Assert.Empty(_store.Workflows);
    }

    [Fact]
    public async Task Writes_need_the_current_etag()
    {
        var (id, etag) = await NewFormWorkflowAsync();

        var without = await AddApprovalAsync(id, null!);
        Assert.Equal(422, without.Status);
        var first = await AddApprovalAsync(id, $"\"{etag}\"");
        Assert.Equal(200, first.Status);
        Assert.NotEqual(etag, first.ETag);
        var stale = await AddApprovalAsync(id, etag, "Another");
        Assert.Equal(409, stale.Status);
        Assert.Equal("stale_etag", stale.Body["error"]!.GetValue<string>());
        Assert.Equal(first.ETag, stale.Body["current_etag"]!.GetValue<string>());
        Assert.Equal(1, _store.Saves);
    }

    [Fact]
    public async Task Steps_are_inserted_moved_and_removed_keeping_the_graph_joined()
    {
        var (id, etag) = await NewFormWorkflowAsync();
        var a = await AddApprovalAsync(id, etag, "First");
        var b = await AddApprovalAsync(id, a.ETag!, "Second", "first");
        var design = await ReadAsync(id);
        Assert.Equal(new[] { "Submit>first" }, Ways(design, "start"));
        Assert.Equal(new[] { "Approve>second" }, Ways(design, "first"));
        Assert.Equal(new[] { "Approve>end" }, Ways(design, "second"));

        var moved = await _service.MoveStepAsync(id, b.ETag, "second", new DesignStepMoveRequest("start"));
        Assert.Equal(200, moved.Status);
        design = await ReadAsync(id);
        Assert.Equal(new[] { "Submit>second" }, Ways(design, "start"));
        Assert.Equal(new[] { "Approve>first" }, Ways(design, "second"));
        Assert.Equal(new[] { "Approve>end" }, Ways(design, "first"));

        var removed = await _service.RemoveStepAsync(id, moved.ETag, "second", reconnect: true);
        Assert.Equal(200, removed.Status);
        design = await ReadAsync(id);
        Assert.Equal(new[] { "Submit>first" }, Ways(design, "start"));
        Assert.Empty(Codes(design));
    }

    [Fact]
    public async Task Connect_disconnect_and_layout()
    {
        var (id, etag) = await NewFormWorkflowAsync();
        var added = await AddApprovalAsync(id, etag);
        var rejected = await _service.ConnectAsync(id, added.ETag, new DesignConnectRequest("manager_approval", "Reject", "end"));
        Assert.Equal(200, rejected.Status);
        var blocks = JsonNode.Parse(_store.Workflows[id].Json!)!["blocks"]!.AsArray();
        var left = blocks.ToDictionary(x => x!["id"]!.GetValue<string>(), x => x!["left"]!.GetValue<int>());
        Assert.True(left["start"] < left["manager_approval"] && left["manager_approval"] < left["end"]);

        var gone = await _service.DisconnectAsync(id, rejected.ETag, rejected.Body["connection_id"]!.GetValue<string>());
        Assert.Equal(200, gone.Status);
        Assert.Equal(new[] { "Approve>end" }, Ways(await ReadAsync(id), "manager_approval"));
        Assert.Equal(404, (await _service.DisconnectAsync(id, gone.ETag, "nope")).Status);
    }

    [Fact]
    public async Task Changes_keep_the_positions_the_user_gave_the_steps()
    {
        var (id, etag) = await NewFormWorkflowAsync();
        var added = await AddApprovalAsync(id, etag);

        // The user arranges the steps in the editor.
        var root = JsonNode.Parse(_store.Workflows[id].Json!)!.AsObject();
        var spots = new Dictionary<string, (int, int)> { ["start"] = (37, 501), ["manager_approval"] = (612, 77), ["end"] = (990, 333) };
        foreach (var block in root["blocks"]!.AsArray())
        {
            var (l, t) = spots[block!["id"]!.GetValue<string>()];
            block["left"] = l;
            block["top"] = t;
        }
        _store.Workflows[id] = _store.Workflows[id] with { Json = root.ToJsonString() };
        var current = (await _service.GetAsync(id)).ETag!;

        Dictionary<string, (int, int)> Spots() => JsonNode.Parse(_store.Workflows[id].Json!)!["blocks"]!.AsArray()
            .ToDictionary(x => x!["id"]!.GetValue<string>(), x => (x!["left"]!.GetValue<int>(), x["top"]!.GetValue<int>()));

        var renamed = await _service.UpdateStepAsync(id, current, "manager_approval", new DesignStepUpdateRequest("Finance check"));
        Assert.Equal(200, renamed.Status);
        Assert.Equal(spots, Spots());

        // A new step goes right of the one it follows; only what comes after it moves, one column right.
        var second = await AddApprovalAsync(id, renamed.ETag!, "Second", "manager_approval");
        Assert.Equal(200, second.Status);
        var after = Spots();
        Assert.Equal((37, 501), after["start"]);
        Assert.Equal((612, 77), after["manager_approval"]);
        Assert.Equal((1012, 77), after["second"]);
        Assert.Equal((1390, 333), after["end"]);
    }

    [Fact]
    public async Task A_condition_reads_form_fields_by_label()
    {
        var (id, etag) = await NewFormWorkflowAsync();

        var unknown = await _service.AddStepAsync(id, etag, new DesignStepAddRequest("condition", "Big?", "start",
            Settings: Json("""{"rules":[{"field":"Total","op":"IS_GREATER_THAN","value":100}]}""")));
        Assert.Equal(422, unknown.Status);
        Assert.Equal(0, _store.Saves);

        var added = await _service.AddStepAsync(id, etag, new DesignStepAddRequest("condition", "Big?", "start",
            Settings: Json("""{"match":"all","rules":[{"field":"Amount","op":"IS_GREATER_THAN","value":100}]}""")));
        Assert.Equal(200, added.Status);
        var design = await ReadAsync(id);
        Assert.Equal(new[] { "SATISFIED>end", "NOT SATISFIED>end" }, Ways(design, "big"));
        Assert.Equal("amount", Step(design, "big")["settings"]!["rules"]![0]!["field"]!.GetValue<string>());
        Assert.Empty(Codes(design));

        var preview = await _service.PreviewAsync(id, new DesignPreviewRequest(new DesignSample(new() { ["Amount"] = Json("250") })));
        var path = preview.Body["path"]!.AsArray();
        Assert.Equal("SATISFIED", path[1]!["way_out_taken"]!.GetValue<string>());
        Assert.Equal("end", preview.Body["ends_at"]!.GetValue<string>());
    }

    [Theory]
    [InlineData("""{"kind":"initiator"}""", null)]
    [InlineData("""{"kind":"user","id":"nobody@x.test"}""", null)]
    [InlineData("""{"kind":"form_field","field":"Nope"}""", null)]
    [InlineData("""{"kind":"user","id":"approver@x.test"}""", "all")]
    public async Task Assignees_the_engine_cannot_honour_are_refused(string assignee, string? policy)
    {
        var (id, etag) = await NewFormWorkflowAsync();
        var added = await AddApprovalAsync(id, etag);

        var result = await _service.SetAssigneesAsync(id, added.ETag, "manager_approval",
            new DesignAssigneesRequest(new() { JsonSerializer.Deserialize<DesignAssignee>(assignee)! }, policy));

        Assert.Equal(422, result.Status);
        Assert.Equal(1, _store.Saves);
    }

    [Fact]
    public async Task Assignees_are_stored_as_ids_the_step_sync_reads()
    {
        var (id, etag) = await NewFormWorkflowAsync();
        var added = await AddApprovalAsync(id, etag);

        var result = await _service.SetAssigneesAsync(id, added.ETag, "manager_approval",
            new DesignAssigneesRequest(new() { new("group", "Finance"), new("form_field", Field: "Manager") }));

        Assert.Equal(200, result.Status);
        var settings = JsonNode.Parse(_store.Workflows[id].Json!)!["blocks"]!.AsArray()
            .Single(b => b!["id"]!.GetValue<string>() == "manager_approval")!["settings"]!;
        Assert.Empty(settings["users"]!.AsArray());
        Assert.Equal(Finance.ToString("D"), settings["groups"]![0]!.GetValue<string>());
        Assert.Equal("manager", settings["dynamicUserField"]!.GetValue<string>());
    }

    [Fact]
    public async Task Validate_applies_changes_in_memory_only()
    {
        var (id, _) = await NewFormWorkflowAsync();

        var result = await _service.ValidateAsync(id, new DesignValidateRequest(new()
        {
            new DesignChange("step_add", Type: "approval", Name: "Review", AfterStepId: "start"),
        }));

        Assert.False(result.Body["ok"]!.GetValue<bool>());
        Assert.Contains("no_assignees", Codes(result.Body));
        Assert.Equal(0, _store.Saves);
    }

    [Fact]
    public async Task Publish_is_refused_while_there_are_errors_or_the_etag_is_old()
    {
        var (id, etag) = await NewFormWorkflowAsync();
        Assert.Null(await _service.CheckPublishAsync(id, etag));

        var added = await _service.AddStepAsync(id, etag, new DesignStepAddRequest("approval", "Review", "start"));
        Assert.Equal(409, (await _service.CheckPublishAsync(id, etag))!.Status);
        var refused = await _service.CheckPublishAsync(id, added.ETag);
        Assert.Equal(422, refused!.Status);
        Assert.Equal("has_issues", refused.Body["error"]!.GetValue<string>());
    }

    [Fact]
    public async Task Publish_without_a_stored_design_goes_ahead_as_before()
    {
        var id = Guid.NewGuid();
        _store.Workflows[id] = new AgentUseWorkflowRecord(id, "Old", false, null);

        Assert.Null(await _service.CheckPublishAsync(id, null));
    }

    [Fact]
    public async Task A_published_workflow_stays_published_and_cannot_be_broken()
    {
        var (id, etag) = await NewFormWorkflowAsync();
        // Published through POST publish: the stored publish option still says DRAFT.
        _store.Workflows[id] = _store.Workflows[id] with { Live = true };

        var broken = await _service.AddStepAsync(id, etag, new DesignStepAddRequest("approval", "Nobody", "start"));
        Assert.Equal(422, broken.Status);
        Assert.Equal(0, _store.Saves);

        var fine = await AddApprovalAsync(id, etag);
        Assert.Equal(200, fine.Status);
        Assert.True(fine.Body["live"]!.GetValue<bool>());
        Assert.True(_store.Workflows[id].Live);
    }

    [Fact]
    public async Task Start_cannot_be_removed_and_agent_steps_are_not_added_here()
    {
        var (id, etag) = await NewFormWorkflowAsync();

        Assert.Equal(422, (await _service.RemoveStepAsync(id, etag, "start", true)).Status);
        Assert.Equal(422, (await _service.RemoveStepAsync(id, etag, "end", true)).Status);
        var agent = await _service.AddStepAsync(id, etag, new DesignStepAddRequest("agent", "AI", "start"));
        Assert.Contains("agent_use_attach", agent.Body["message"]!.GetValue<string>());
        Assert.Equal(0, _store.Saves);
    }

    [Fact]
    public void Checks_find_unreachable_steps_and_missing_ends()
    {
        var root = (JsonObject)JsonNode.Parse("""
            {"blocks":[{"id":"s","type":"START","settings":{}},{"id":"x","type":"INTERNAL_ACTOR","settings":{"label":"Lost","users":["u"]}}],
             "rules":[],"settings":{"general":{"initiateUsing":{"type":"DOCUMENT_FORM"}}}}
            """)!;

        var codes = WorkflowDesignChecks.Run(root, null).Select(i => i.Code).ToList();

        Assert.Contains("no_end", codes);
        Assert.Contains("unreachable", codes);
        Assert.Contains("no_way_out", codes);
    }
}
