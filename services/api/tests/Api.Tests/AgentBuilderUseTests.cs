using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.AgentUse;
using Xunit;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Agents module A2, Use it (contracts/agent-builder/use-api.md): the permission matrix (agent action + workflow right), start a workflow, attach
/// to a workflow without changing its steps, where-used. Workflows and forms live in a fake store; the agents answer from the recording client.
/// </summary>
public sealed class AgentBuilderUseTests
{
    private const string Slug = "purchase-triage";
    private static readonly string VersionId = Guid.NewGuid().ToString("D");

    private static string Summary(bool withRouting = true) => new JsonObject
    {
        ["agent"] = Slug,
        ["name"] = "Purchase triage",
        ["version_id"] = VersionId,
        ["number"] = 3,
        ["state"] = "published",
        ["output_schema"] = new JsonObject
        {
            ["type"] = "object",
            ["properties"] = new JsonObject
            {
                ["decision"] = new JsonObject { ["type"] = "string", ["enum"] = new JsonArray("approve", "review") },
                ["reason"] = new JsonObject { ["type"] = "string" },
                ["total"] = new JsonObject { ["type"] = new JsonArray("number", "null"), ["title"] = "Order total" },
                ["lines"] = new JsonObject { ["type"] = "array" },
            },
        },
        ["routing"] = withRouting
            ? new JsonObject { ["field"] = "decision", ["outcomes"] = new JsonArray(new JsonObject { ["value"] = "approve", ["outcome"] = "APPROVE" }, new JsonObject { ["value"] = "review", ["outcome"] = "NEEDS_REVIEW" }) }
            : null,
        ["inputs"] = new JsonObject { ["accepts_files"] = true, ["documents"] = true, ["fields"] = new JsonArray("supplier", "amount") },
    }.ToJsonString();

    private static RecordingClient AgentsClient(bool published = true) => new()
    {
        Respond = path => path.EndsWith("/versions")
            ? new AgentBuilderReply(200, "{\"versions\":[{\"id\":\"" + VersionId + "\",\"number\":3,\"state\":\"" + (published ? "published" : "draft") + "\"}]}")
            : path.StartsWith("agent-versions/") ? new AgentBuilderReply(200, Summary()) : new AgentBuilderReply(404, "{\"detail\":\"Agent not found.\"}"),
    };

    private sealed class FakeAuthorization : IAuthorizationService
    {
        private readonly bool _admin;
        public FakeAuthorization(bool admin) => _admin = admin;
        public string? AskedFor { get; private set; }

        public Task<AuthorizationResult> AuthorizeAsync(ClaimsPrincipal user, object? resource, IEnumerable<IAuthorizationRequirement> requirements) =>
            Task.FromResult(_admin ? AuthorizationResult.Success() : AuthorizationResult.Failed());

        public Task<AuthorizationResult> AuthorizeAsync(ClaimsPrincipal user, object? resource, string policyName)
        {
            AskedFor = policyName;
            return Task.FromResult(_admin ? AuthorizationResult.Success() : AuthorizationResult.Failed());
        }
    }

    private sealed class FakeStore : IAgentUseWorkflowStore
    {
        public Dictionary<Guid, AgentUseWorkflowRecord> Workflows { get; } = new();
        public Dictionary<string, IReadOnlyList<AgentUseFormControl>> Forms { get; } = new(StringComparer.OrdinalIgnoreCase);
        public List<string> FormNames { get; } = new();
        public List<string> Calls { get; } = new();

        public Task<bool> WorkflowNameTakenAsync(string name, CancellationToken cancellationToken = default) =>
            Task.FromResult(Workflows.Values.Any(w => string.Equals(w.Name, name, StringComparison.OrdinalIgnoreCase)));

        public Task<AgentUseWorkflowRecord?> GetWorkflowAsync(Guid id, CancellationToken cancellationToken = default) =>
            Task.FromResult(Workflows.TryGetValue(id, out var w) ? w : null);

        public Task<IReadOnlyList<AgentUseWorkflowRecord>> ListWorkflowsAsync(int max, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<AgentUseWorkflowRecord>>(Workflows.Values.Take(max).ToList());

        public Task<IReadOnlyList<AgentUseFormControl>?> FormControlsAsync(string formId, CancellationToken cancellationToken = default) =>
            Task.FromResult(Forms.TryGetValue(formId, out var c) ? c : null);

        public Task<AgentUseFormCreated> CreateFormAsync(JsonObject formJson, CancellationToken cancellationToken = default)
        {
            var name = formJson["settings"]!["general"]!["name"]!.GetValue<string>();
            Calls.Add("form:" + name);
            if (FormNames.Contains(name, StringComparer.OrdinalIgnoreCase))
                return Task.FromResult(new AgentUseFormCreated(null, true));
            FormNames.Add(name);
            var id = Guid.NewGuid().ToString("D");
            Forms[id] = AgentUseFormControls.Extract(formJson);
            return Task.FromResult(new AgentUseFormCreated(id, false));
        }

        public bool RefuseWorkflow { get; set; }

        public Task DeleteFormAsync(string formId, CancellationToken cancellationToken = default)
        {
            Calls.Add("delete-form:" + formId);
            Forms.Remove(formId);
            return Task.CompletedTask;
        }

        public Task<Guid> CreateWorkflowAsync(string name, JsonObject workflowJson, CancellationToken cancellationToken = default)
        {
            Calls.Add("workflow:" + name);
            if (RefuseWorkflow)
                throw new InvalidOperationException("Workflow with name 'x' already exists.");
            var id = Guid.NewGuid();
            Workflows[id] = new AgentUseWorkflowRecord(id, name, false, workflowJson.ToJsonString());
            return Task.FromResult(id);
        }

        public Task<bool> UpdateWorkflowAsync(Guid id, JsonNode workflowJson, CancellationToken cancellationToken = default)
        {
            Calls.Add("update:" + id);
            if (!Workflows.TryGetValue(id, out var w))
                return Task.FromResult(false);
            Workflows[id] = w with { Json = workflowJson.ToJsonString() };
            return Task.FromResult(true);
        }
    }

    private sealed class ChatForm(string stored) : IFormJsonStorageService
    {
        public Task SaveFormJsonAsync(string formId, string json, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<string?> GetFormJsonAsync(string formId, CancellationToken cancellationToken = default) => Task.FromResult<string?>(stored);
    }

    private sealed class FakeMapper : IAgentOutputMapper
    {
        public Task<AgentMapResult> BuildAsync(AgentMapRequest request, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AgentMapWriteResult> WriteAsync(AgentMapRequest request, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<IReadOnlyList<AgentMappingIssue>> ValidateAsync(AgentNodeSettings settings, JsonElement outputSchema, CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public Task<AgentMappingSuggestion> SuggestAsync(string formId, JsonElement outputSchema, CancellationToken cancellationToken = default) =>
            Task.FromResult(new AgentMappingSuggestion(
                new[] { new AgentMappingEntry { Path = "decision", Kind = "field", ControlJsonId = "ctl_decision" } },
                Array.Empty<string>(), Array.Empty<AgentFormControlInfo>()));
    }

    private static AgentBuilderController UseController(RecordingClient client, FakeStore store, bool admin = true, params string[] actions)
    {
        var services = new ServiceCollection()
            .AddSingleton<IAgentUseWorkflowStore>(store)
            .AddSingleton<IAuthorizationService>(new FakeAuthorization(admin))
            .AddSingleton<IAgentOutputMapper>(new FakeMapper())
            .BuildServiceProvider();
        return Controller(client, new FakeAuthorizer(false, actions.Length == 0 ? new[] { "view" } : actions), services: services);
    }

    private static JsonElement Body(IActionResult result) =>
        JsonDocument.Parse(JsonSerializer.Serialize(Assert.IsAssignableFrom<ObjectResult>(result).Value, new JsonSerializerOptions(JsonSerializerDefaults.Web))).RootElement;

    /// <summary>Intake (start, form) -> Manager approval (Approve -> End, Reject -> End). Built at runtime.</summary>
    private static (Guid Id, string FormId) SeedWorkflow(FakeStore store, bool live)
    {
        var id = Guid.NewGuid();
        var formId = Guid.NewGuid().ToString("D");
        store.Forms[formId] = new[]
        {
            new AgentUseFormControl("ctl_supplier", "Supplier", "SHORT_TEXT"),
            new AgentUseFormControl("ctl_decision", "Decision", "SHORT_TEXT"),
        };
        JsonObject Block(string bid, string type, string label) =>
            new() { ["id"] = bid, ["type"] = type, ["left"] = 0, ["top"] = 0, ["settings"] = new JsonObject { ["label"] = label, ["users"] = new JsonArray() } };
        JsonObject Rule(string rid, string from, string to, string action) =>
            new() { ["id"] = rid, ["fromBlockId"] = from, ["toBlockId"] = to, ["proceedAction"] = action };
        var json = new JsonObject
        {
            ["blocks"] = new JsonArray(Block("act_intake", "START", "Intake"), Block("act_manager", "INTERNAL_ACTOR", "Manager approval"), Block("act_end", "END", "End")),
            ["rules"] = new JsonArray(Rule("r_submit", "act_intake", "act_manager", "Submit"), Rule("r_approve", "act_manager", "act_end", "Approve"), Rule("r_reject", "act_manager", "act_end", "Reject")),
            ["settings"] = new JsonObject
            {
                ["general"] = new JsonObject { ["name"] = "Purchase requests", ["initiateUsing"] = new JsonObject { ["type"] = "FORM", ["formId"] = formId } },
                ["publish"] = new JsonObject { ["publishOption"] = live ? "PUBLISHED" : "DRAFT" },
            },
        };
        store.Workflows[id] = new AgentUseWorkflowRecord(id, "Purchase requests", live, json.ToJsonString());
        return (id, formId);
    }

    // ------------------------------------------------------------------------------------------------ permission matrix

    [Fact]
    public void The_use_routes_default_to_view()
    {
        var options = new AgentBuilderOptions();
        Assert.Equal(new[] { "view" }, options.RequiredActions(AgentBuilderRoutes.UseNewWorkflow));
        Assert.Equal(new[] { "view" }, options.RequiredActions(AgentBuilderRoutes.UseAttach));
        Assert.Equal(new[] { "view" }, options.RequiredActions(AgentBuilderRoutes.UseWhereUsed));
    }

    [Theory]
    // actions, workflow admin, expected status for new-workflow / attach / where-used
    [InlineData(new string[] { "edit" }, true, 403, 403, 403)]          // no view: the agent route refuses
    [InlineData(new[] { "view" }, false, 403, 403, 200)]               // view without the workflow right: writes refused, reading allowed
    [InlineData(new[] { "view" }, true, 201, 200, 200)]                // view + workflow right: everything
    [InlineData(new[] { "view", "edit", "manage" }, false, 403, 403, 200)]
    public async Task Permission_matrix(string[] actions, bool admin, int newWorkflow, int attach, int whereUsed)
    {
        var store = new FakeStore();
        var (wf, _) = SeedWorkflow(store, live: false);
        var controller = UseController(AgentsClient(), store, admin, actions);

        Assert.Equal(newWorkflow, StatusOf(await controller.UseNewWorkflow(Slug, new AgentBuilderController.UseNewWorkflowRequest(null), default)));
        Assert.Equal(attach, StatusOf(await controller.UseAttach(Slug, new AgentBuilderController.UseAttachRequest(wf.ToString("D"), "act_intake", null, null, null), default)));
        Assert.Equal(whereUsed, StatusOf(await controller.UseWhereUsed(Slug, default)));
    }

    [Fact]
    public async Task Without_the_workflow_right_nothing_is_stored_and_the_answer_says_why()
    {
        var store = new FakeStore();
        var authorization = new FakeAuthorization(false);
        var services = new ServiceCollection().AddSingleton<IAgentUseWorkflowStore>(store).AddSingleton<IAuthorizationService>(authorization).BuildServiceProvider();
        var controller = Controller(AgentsClient(), new FakeAuthorizer(false, "view"), services: services);

        var result = await controller.UseNewWorkflow(Slug, null, default);

        Assert.Equal(403, StatusOf(result));
        Assert.Equal("workflow_forbidden", Body(result).GetProperty("error").GetString());
        Assert.Equal("Admin", authorization.AskedFor);
        Assert.Empty(store.Calls);
    }

    [Fact]
    public async Task The_use_routes_do_not_exist_when_the_module_is_off()
    {
        var store = new FakeStore();
        var services = new ServiceCollection().AddSingleton<IAgentUseWorkflowStore>(store).AddSingleton<IAuthorizationService>(new FakeAuthorization(true)).BuildServiceProvider();
        var controller = Controller(AgentsClient(), new FakeAuthorizer(false, "view"), Opts(enabled: false), services: services);
        Assert.Equal(404, StatusOf(await controller.UseNewWorkflow(Slug, null, default)));
        Assert.Equal(404, StatusOf(await controller.UseWhereUsed(Slug, default)));
    }

    // ------------------------------------------------------------------------------------------------ new workflow

    [Fact]
    public async Task New_workflow_creates_the_form_then_a_draft_workflow_that_validates()
    {
        var store = new FakeStore();
        var client = AgentsClient();

        var result = await UseController(client, store).UseNewWorkflow(Slug, new AgentBuilderController.UseNewWorkflowRequest(null), default);

        Assert.Equal(201, StatusOf(result));
        var body = Body(result);
        var id = body.GetProperty("workflowId").GetGuid();
        Assert.Equal("Purchase triage workflow", body.GetProperty("workflowName").GetString());
        Assert.Equal("Purchase triage workflow form", body.GetProperty("formName").GetString());
        Assert.Equal($"/workflow-builder/{id:D}", body.GetProperty("editorUrl").GetString());
        Assert.False(body.GetProperty("published").GetBoolean());
        Assert.Equal(3, body.GetProperty("agent").GetProperty("version").GetInt32());
        Assert.Equal(new[] { "start", "agent", "review", "end" }, body.GetProperty("steps").EnumerateArray().Select(s => s.GetProperty("kind").GetString()));
        Assert.Equal(new[] { "form:Purchase triage workflow form", "workflow:Purchase triage workflow" }, store.Calls);
        Assert.Equal(new[] { HttpMethod.Get, HttpMethod.Get }, client.Calls.Select(c => c.Method)); // only reads go to the agents

        // What was stored passes the checks with the stored form's controls, and the agent step is the live version.
        var saved = JsonNode.Parse(store.Workflows[id].Json!)!;
        var formId = body.GetProperty("formId").GetString()!;
        Assert.Empty(AgentUseValidator.Validate(saved, f => store.Forms.TryGetValue(f, out var c) ? c : null, s => s == Slug ? new[] { "APPROVE", "NEEDS_REVIEW" } : null));
        var node = WorkflowAgentNodeJson.ReadAll(saved.ToJsonString()).Single().Value;
        Assert.Equal("latest", node.VersionPolicy);
        Assert.Equal(formId, node.Form!.FormId);
        Assert.Equal(new[] { "decision", "reason", "total" }, node.Form.Mapping.Select(m => m.Path)); // "lines" (an array) is not a form field
        Assert.Equal(new[] { "supplier", "amount" }, node.Inputs!.Fields!.Keys);
    }

    [Fact]
    public async Task New_workflow_picks_a_free_name_and_refuses_a_taken_one_it_was_given()
    {
        var store = new FakeStore();
        var taken = Guid.NewGuid();
        store.Workflows[taken] = new AgentUseWorkflowRecord(taken, "Purchase triage workflow", false, null);
        store.FormNames.Add("Purchase triage workflow (2) form");
        var controller = UseController(AgentsClient(), store);

        var result = await controller.UseNewWorkflow(Slug, null, default);
        Assert.Equal(201, StatusOf(result));
        Assert.Equal("Purchase triage workflow (2)", Body(result).GetProperty("workflowName").GetString());
        Assert.Equal("Purchase triage workflow (2) form (2)", Body(result).GetProperty("formName").GetString());

        var refused = await controller.UseNewWorkflow(Slug, new AgentBuilderController.UseNewWorkflowRequest("Purchase triage workflow"), default);
        Assert.Equal(409, StatusOf(refused));
        Assert.Equal("workflow_name_taken", Body(refused).GetProperty("error").GetString());
    }

    [Fact]
    public async Task New_workflow_needs_a_published_version_and_a_sensible_name()
    {
        var store = new FakeStore();
        var notLive = await UseController(AgentsClient(published: false), store).UseNewWorkflow(Slug, null, default);
        Assert.Equal(409, StatusOf(notLive));
        Assert.Equal("agent_not_published", Body(notLive).GetProperty("error").GetString());

        var blank = await UseController(AgentsClient(), store).UseNewWorkflow(Slug, new AgentBuilderController.UseNewWorkflowRequest("   "), default);
        Assert.Equal(422, StatusOf(blank));
        Assert.Equal(404, StatusOf(await UseController(AgentsClient(), store).UseNewWorkflow("Bad Slug!", null, default)));
        Assert.Empty(store.Calls);
    }

    [Fact]
    public async Task When_the_workflow_save_refuses_the_start_form_is_removed_again()
    {
        var store = new FakeStore { RefuseWorkflow = true };
        var result = await UseController(AgentsClient(), store).UseNewWorkflow(Slug, null, default);
        Assert.Equal(422, StatusOf(result));
        Assert.Equal("workflow", Body(result).GetProperty("issues")[0].GetProperty("path").GetString());
        Assert.StartsWith("delete-form:", store.Calls.Last());
        Assert.Empty(store.Forms);
    }

    // ------------------------------------------------------------------------------------------------ attach

    [Fact]
    public async Task Attach_saves_the_agent_step_after_the_chosen_step_and_keeps_the_existing_ones()
    {
        var store = new FakeStore();
        var (wf, formId) = SeedWorkflow(store, live: false);
        var before = JsonNode.Parse(store.Workflows[wf].Json!)!;

        var result = await UseController(AgentsClient(), store).UseAttach(Slug, new AgentBuilderController.UseAttachRequest(wf.ToString("D"), "act_intake", null, "Triage", null), default);

        Assert.Equal(200, StatusOf(result));
        var body = Body(result);
        var stepId = body.GetProperty("stepId").GetString()!;
        Assert.Equal("Triage", body.GetProperty("stepName").GetString());
        Assert.Equal("form.ctl_supplier", body.GetProperty("inputs").EnumerateArray().First().GetProperty("source").GetString());
        Assert.Equal("amount", body.GetProperty("unmappedInputs").EnumerateArray().Single().GetProperty("input").GetString());
        Assert.Equal("ctl_decision", body.GetProperty("outputs").EnumerateArray().Single().GetProperty("controlJsonId").GetString());

        var after = JsonNode.Parse(store.Workflows[wf].Json!)!;
        Assert.Empty(AgentUseValidator.ValidateAttach(before, after, stepId, "r_submit", body.GetProperty("ruleId").GetString()!,
            f => f == formId ? store.Forms[formId] : null, s => s == Slug ? new[] { "APPROVE", "NEEDS_REVIEW" } : null));
        Assert.Equal(4, after["blocks"]!.AsArray().Count);
        Assert.Equal(4, after["rules"]!.AsArray().Count);
    }

    [Fact]
    public async Task Attach_to_a_published_workflow_needs_confirmation()
    {
        var store = new FakeStore();
        var (wf, _) = SeedWorkflow(store, live: true);
        var controller = UseController(AgentsClient(), store);

        var refused = await controller.UseAttach(Slug, new AgentBuilderController.UseAttachRequest(wf.ToString("D"), "act_intake", null, null, null), default);
        Assert.Equal(409, StatusOf(refused));
        Assert.Equal("workflow_is_live", Body(refused).GetProperty("error").GetString());
        Assert.Empty(store.Calls);

        var ok = await controller.UseAttach(Slug, new AgentBuilderController.UseAttachRequest(wf.ToString("D"), "act_intake", null, null, true), default);
        Assert.Equal(200, StatusOf(ok));
        Assert.True(Body(ok).GetProperty("live").GetBoolean());
    }

    [Fact]
    public async Task Attach_refusals_save_nothing()
    {
        var store = new FakeStore();
        var (wf, _) = SeedWorkflow(store, live: false);
        var controller = UseController(AgentsClient(), store);

        var several = await controller.UseAttach(Slug, new AgentBuilderController.UseAttachRequest(wf.ToString("D"), "act_manager", null, null, null), default);
        Assert.Equal(422, StatusOf(several));
        Assert.Equal(2, Body(several).GetProperty("rules").GetArrayLength());

        Assert.Equal(404, StatusOf(await controller.UseAttach(Slug, new AgentBuilderController.UseAttachRequest(wf.ToString("D"), "act_nope", null, null, null), default)));
        Assert.Equal(404, StatusOf(await controller.UseAttach(Slug, new AgentBuilderController.UseAttachRequest(Guid.NewGuid().ToString("D"), "act_intake", null, null, null), default)));
        Assert.Equal(422, StatusOf(await controller.UseAttach(Slug, new AgentBuilderController.UseAttachRequest("not-a-guid", "act_intake", null, null, null), default)));
        Assert.Equal(422, StatusOf(await controller.UseAttach(Slug, new AgentBuilderController.UseAttachRequest(wf.ToString("D"), "act_end", null, null, null), default)));
        Assert.DoesNotContain(store.Calls, c => c.StartsWith("update:"));
    }

    // ------------------------------------------------------------------------------------------------ where used

    [Fact]
    public async Task Where_used_lists_steps_of_the_agent_and_of_own_copies()
    {
        var store = new FakeStore();
        var controller = UseController(AgentsClient(), store);
        await controller.UseNewWorkflow(Slug, null, default);
        var (wf, _) = SeedWorkflow(store, live: true);
        await controller.UseAttach(Slug, new AgentBuilderController.UseAttachRequest(wf.ToString("D"), "act_intake", null, null, true), default);
        // Point the attached step at the workflow's own copy (edit scope).
        var json = store.Workflows[wf].Json!.Replace("\"agentSlug\":\"" + Slug + "\"", "\"agentSlug\":\"" + AgentUseBuilder.CopySlug(Slug, wf) + "\"");
        store.Workflows[wf] = store.Workflows[wf] with { Json = json };

        var body = Body(await UseController(AgentsClient(), store, admin: false).UseWhereUsed(Slug, default));

        Assert.Equal(2, body.GetProperty("count").GetInt32());
        var steps = body.GetProperty("steps").EnumerateArray().ToList();
        Assert.Equal(new[] { "shared", "own_copy" }, steps.Select(s => s.GetProperty("scope").GetString()));
        Assert.True(steps[1].GetProperty("workflowLive").GetBoolean());
        Assert.Equal(AgentUseBuilder.CopySlug(Slug, wf), steps[1].GetProperty("copySlug").GetString());
        Assert.Equal("latest", steps[0].GetProperty("versionPolicy").GetString());
    }

    [Fact]
    public async Task Where_used_lists_a_workflow_whose_conversational_form_names_the_agent()
    {
        var store = new FakeStore();
        var (wf, formId) = SeedWorkflow(store, live: true);
        store.Workflows[wf] = store.Workflows[wf] with { FormId = formId };
        var forms = new ChatForm("{\"settings\":{\"general\":{\"layout\":\"CONVERSATIONAL\",\"chatAgent\":\"" + Slug + "\"}}}");
        var services = new ServiceCollection().AddSingleton<IAgentUseWorkflowStore>(store).AddSingleton<IFormJsonStorageService>(forms).BuildServiceProvider();
        var controller = Controller(AgentsClient(), new FakeAuthorizer(false, "view"), services: services);

        var body = Body(await controller.UseWhereUsed(Slug, default));

        Assert.Equal(1, body.GetProperty("count").GetInt32());
        var row = Assert.Single(body.GetProperty("steps").EnumerateArray());
        Assert.Equal("Conversational form", row.GetProperty("stepName").GetString());
        Assert.True(row.GetProperty("workflowLive").GetBoolean());
        Assert.Equal("latest", row.GetProperty("versionPolicy").GetString());
    }

    [Fact]
    public void The_version_summary_is_read_into_inputs_outcomes_and_output_fields()
    {
        var (agent, schema) = AgentBuilderController.ParseUseAgent(Slug, JsonNode.Parse(Summary())!.AsObject());
        Assert.Equal(new[] { "supplier", "amount" }, agent.DeclaredFields);
        Assert.True(agent.ReadsDocuments);
        Assert.Equal(new[] { "APPROVE", "NEEDS_REVIEW" }, agent.Outcomes);
        Assert.Equal(new[] { ("decision", "text"), ("reason", "long_text"), ("total", "number") }, agent.OutputFields.Select(o => (o.Path, o.Kind)));
        Assert.Equal("Order total", agent.OutputFields[2].Label);
        Assert.Equal(JsonValueKind.Object, schema.GetProperty("properties").ValueKind);

        var (plain, _) = AgentBuilderController.ParseUseAgent(Slug, JsonNode.Parse(Summary(withRouting: false))!.AsObject());
        Assert.Empty(plain.Outcomes);
    }
}
