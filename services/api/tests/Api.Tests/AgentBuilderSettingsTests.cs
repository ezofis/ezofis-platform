using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using Xunit;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

/// <summary>Slice A1b: settings and per-agent pass-rule routes (gates, pass-through) and the one-time role split (pure plan). Fixtures: contracts/agent-builder/fixtures/settings.</summary>
public sealed class AgentBuilderSettingsTests
{
    private static RecordingClient Answering(string body = "{}") => new() { Respond = _ => new AgentBuilderReply(200, body) };

    private static JsonNode Fixture(string name)
    {
        var dir = AppContext.BaseDirectory;
        while (dir != null && !Directory.Exists(Path.Combine(dir, "contracts", "agent-builder", "fixtures", "settings")))
            dir = Path.GetDirectoryName(dir);
        Assert.NotNull(dir);
        return JsonNode.Parse(File.ReadAllText(Path.Combine(dir!, "contracts", "agent-builder", "fixtures", "settings", name)))!;
    }

    private static System.Text.Json.JsonElement Json(string text) => System.Text.Json.JsonDocument.Parse(text).RootElement.Clone();

    [Fact]
    public async Task Reading_the_settings_needs_view_and_passes_the_answer_through_unchanged()
    {
        var client = Answering(Fixture("settings.get.viewer.json").ToJsonString());
        var viewer = Controller(client, new FakeAuthorizer(false, "view"));

        var result = await viewer.SettingsGet(default);

        Assert.Equal(200, StatusOf(result));
        var call = Assert.Single(client.Calls);
        Assert.Equal(HttpMethod.Get, call.Method);
        Assert.Equal("settings", call.Path);
        Assert.False(JsonNode.Parse(Assert.IsType<ContentResult>(result).Content!)!["can_change"]!.GetValue<bool>());
        Assert.Equal(403, StatusOf(await Controller(Answering(), new FakeAuthorizer(false, "create")).SettingsGet(default)));
    }

    [Fact]
    public async Task Changing_the_settings_needs_manage_and_sends_the_body_as_it_came()
    {
        var client = Answering(Fixture("settings.put.response.json").ToJsonString());
        var editor = Controller(client, new FakeAuthorizer(false, "view", "edit", "create", "export"));
        var body = Json(Fixture("settings.put.request.json").ToJsonString());
        Assert.Equal(403, StatusOf(await editor.SettingsPut(body, default)));
        Assert.Empty(client.Calls);

        var admin = Controller(client, new FakeAuthorizer(false, "view", "manage"));
        Assert.Equal(200, StatusOf(await admin.SettingsPut(body, default)));
        var call = Assert.Single(client.Calls);
        Assert.Equal(HttpMethod.Put, call.Method);
        Assert.Equal("settings", call.Path);
        Assert.Equal(8, JsonNode.Parse(call.Body!)!["min_cases"]!.GetValue<int>());
        Assert.Equal(422, StatusOf(await admin.SettingsPut(Json("[1]"), default)));
    }

    [Fact]
    public async Task The_flag_off_hides_the_settings_routes()
    {
        var off = Controller(Answering(), new FakeAuthorizer(true), Opts(enabled: false));
        Assert.Equal(404, StatusOf(await off.SettingsGet(default)));
    }

    [Fact]
    public async Task Per_agent_pass_rules_need_manage_and_pass_a_refusal_through()
    {
        var refusal = Fixture("error.looser_than_tenant.json").ToJsonString();
        var client = new RecordingClient { Respond = p => new AgentBuilderReply(422, "{\"detail\":" + refusal + "}") };
        var editor = Controller(client, new FakeAuthorizer(false, "view", "edit"));
        Assert.Equal(403, StatusOf(await editor.PolicyGet("demo", default)));
        Assert.Equal(404, StatusOf(await editor.PolicyGet("Bad Slug!", default)));

        var admin = Controller(client, new FakeAuthorizer(false, "manage"));
        var result = await admin.PolicyPut("demo", Json(Fixture("policy.put.request.json").ToJsonString()), default);
        Assert.Equal(422, StatusOf(result));
        Assert.Contains("looser_than_tenant", Assert.IsType<ContentResult>(result).Content);
        Assert.Equal("agents/demo/publish-policy", Assert.Single(client.Calls).Path);
    }

    [Fact]
    public async Task The_model_of_an_agent_is_read_with_view_and_passed_through()
    {
        var client = Answering("{\"slug\":\"demo\",\"can_change\":false}");
        Assert.Equal(200, StatusOf(await Controller(client, new FakeAuthorizer(false, "view")).ModelGet("demo", default)));
        Assert.Equal("agents/demo/model", Assert.Single(client.Calls).Path);
        Assert.Equal(404, StatusOf(await Controller(client, new FakeAuthorizer(true)).ModelGet("Bad Slug!", default)));
    }

    [Fact]
    public async Task Only_an_admin_with_manage_or_staff_changes_the_model_of_an_agent()
    {
        var client = Answering();
        var body = Json("{\"model_id\":null}");
        Assert.Equal(403, StatusOf(await Controller(client, new FakeAuthorizer(false, "view", "edit", "manage")).ModelPut("demo", body, default)));
        Assert.Equal(403, StatusOf(await Controller(client, FakeAuthorizer.AsAdmin("view", "edit")).ModelPut("demo", body, default)));
        Assert.Empty(client.Calls);

        var admin = Controller(client, FakeAuthorizer.AsAdmin("view", "manage"));
        Assert.Equal(422, StatusOf(await admin.ModelPut("demo", Json("[]"), default)));
        Assert.Equal(200, StatusOf(await admin.ModelPut("demo", body, default)));
        Assert.Equal(200, StatusOf(await Controller(client, new FakeAuthorizer(true)).ModelPut("demo", body, default)));
        Assert.All(client.Calls, c => Assert.Equal((HttpMethod.Put, "agents/demo/model", "{\"model_id\":null}"), (c.Method, c.Path, c.Body)));
        Assert.Equal(2, client.Calls.Count);
    }

    [Fact]
    public async Task A_refused_model_keeps_its_reason()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(409, "{\"detail\":{\"error\":\"models_not_open\",\"detail\":\"Ask EZOFIS.\"}}") };
        var result = await Controller(client, FakeAuthorizer.AsAdmin("manage")).ModelPut("demo", Json("{\"model_id\":null}"), default);
        Assert.Equal(409, StatusOf(result));
        Assert.Equal("models_not_open", JsonNode.Parse(Assert.IsType<ContentResult>(result).Content!)!["error"]!.GetValue<string>());
    }

    [Fact]
    public async Task The_role_split_is_for_staff_only_and_is_a_dry_run_unless_apply_is_true()
    {
        var split = new FakeSplit();
        var services = new ServiceCollection().AddSingleton<IAgentBuilderRoleSplit>(split).BuildServiceProvider();
        var admin = Controller(Answering(), FakeAuthorizer.AsAdmin("view", "manage"), services: services);
        Assert.Equal(403, StatusOf(await admin.RoleSplitDryRun(default)));
        Assert.Empty(split.Calls);

        var staff = Controller(Answering(), new FakeAuthorizer(true), services: services);
        var dry = await staff.RoleSplitDryRun(default);
        Assert.Equal(200, StatusOf(dry));
        Assert.False(split.Calls[0]);
        Assert.Contains("\"mode\":\"dry_run\"", Assert.IsType<ContentResult>(dry).Content);
        await staff.RoleSplitApply(new AgentBuilderController.RoleSplitRequest(null), default);
        Assert.False(split.Calls[1]);
        await staff.RoleSplitApply(new AgentBuilderController.RoleSplitRequest(true), default);
        Assert.True(split.Calls[2]);
    }

    private sealed class FakeSplit : IAgentBuilderRoleSplit
    {
        public List<bool> Calls { get; } = new();

        public Task<RoleSplitPlan> RunAsync(Guid tenantId, bool apply, CancellationToken cancellationToken)
        {
            Calls.Add(apply);
            return Task.FromResult(AgentBuilderRoleSplitPlanner.Plan(tenantId, [], apply));
        }
    }

    // ---- the plan itself

    private static readonly string[] All = { "approve", "create", "delete", "edit", "export", "manage", "view" };

    private static RoleSplitInput Role(string name, string[]? actions = null, bool done = false) => new(Guid.NewGuid(), name, actions ?? All, done);

    [Fact]
    public void Only_the_built_in_editor_role_loses_manage_and_delete()
    {
        var plan = AgentBuilderRoleSplitPlanner.Plan(Tenant, new[] { Role("Admin"), Role("TenantAdmin"), Role("TenantUser"), Role("Reviewers") }, false);
        var byName = plan.Roles.ToDictionary(r => r.Role);
        Assert.Empty(byName["Admin"].Remove);
        Assert.Empty(byName["TenantAdmin"].Remove);
        Assert.Empty(byName["Reviewers"].Remove);
        Assert.Equal("custom", byName["Reviewers"].Kind);
        Assert.Equal(new[] { "delete", "manage" }, byName["TenantUser"].Remove);
        Assert.Equal(new[] { "approve", "create", "edit", "export", "view" }, byName["TenantUser"].After);
        Assert.Equal(1, plan.RolesChanged);
        Assert.Equal(2, plan.ActionsRemoved);
        Assert.Equal(1, plan.CustomRolesUntouched);
        Assert.False(plan.Applied);
    }

    [Fact]
    public void A_role_already_split_or_without_those_actions_is_left_alone_so_a_rerun_changes_nothing()
    {
        var plan = AgentBuilderRoleSplitPlanner.Plan(Tenant, new[]
        {
            Role("TenantUser", All, done: true),                       // an admin gave manage back after the split: kept
            Role("TenantUser", new[] { "view", "edit" }),              // nothing to remove
        }, false);
        Assert.All(plan.Roles, r => Assert.Equal("none", r.Action));
        Assert.Equal(0, plan.ActionsRemoved);
    }

    [Fact]
    public void The_dry_run_answer_has_the_documented_shape()
    {
        var plan = AgentBuilderRoleSplitPlanner.Plan(Tenant, new[] { Role("Admin"), Role("TenantAdmin"), Role("TenantUser"), Role("Reviewers") }, false);
        var actual = plan.ToJson();
        var expected = Fixture("role-split.dry-run.json").AsObject();
        Assert.Equal(expected.Select(p => p.Key).OrderBy(k => k), actual.Select(p => p.Key).OrderBy(k => k));
        Assert.Equal(expected["roles"]!.AsArray().Count, actual["roles"]!.AsArray().Count);
        Assert.Equal(expected["roles"]!.AsArray()[2]!.ToJsonString(), actual["roles"]!.AsArray().Single(r => r!["role"]!.GetValue<string>() == "TenantUser")!.ToJsonString());
        Assert.Equal(expected["summary"]!.ToJsonString(), actual["summary"]!.ToJsonString());
        Assert.DoesNotContain("role_id", actual.ToJsonString());
    }
}
