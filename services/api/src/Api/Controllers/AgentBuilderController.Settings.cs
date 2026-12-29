using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;

namespace SaaSApp.Api.Controllers;

// Agents module settings and publish rules (contracts/agent-builder/settings-api.md). The agents service owns the values, the validation and the audit;
// these routes gate (flag, tenant, action) and pass through, bodies and answers snake_case like the draft API. The staff role-split is the one piece
// that lives here, because role data is in this API's database.
public sealed partial class AgentBuilderController
{
    /// <summary>The account's default publish rules and the evaluation gate. Everyone who can view may read them; only callers with <c>manage</c> see who changed them.</summary>
    [HttpGet("settings")]
    public Task<IActionResult> SettingsGet(CancellationToken cancellationToken) =>
        Proxy(AgentBuilderRoutes.SettingsRead, HttpMethod.Get, "settings", null, "settings.get", null, null, cancellationToken);

    /// <summary>Change the account's rules: <c>{gate_enabled?, correct_decisions?, important_cases?, min_cases?}</c>; send only what changes, null = back to the default. Needs <c>manage</c>.</summary>
    [HttpPut("settings")]
    public async Task<IActionResult> SettingsPut([FromBody] JsonElement request, CancellationToken cancellationToken)
    {
        if (request.ValueKind != JsonValueKind.Object)
            return StatusCode(422, new { error = "invalid", issues = new[] { new { path = "", message = "Send an object, for example {\"min_cases\": 5}." } } });
        return await Proxy(AgentBuilderRoutes.SettingsWrite, HttpMethod.Put, "settings", request.GetRawText(), "settings.put", null, null, cancellationToken);
    }

    /// <summary>The agent's own pass rules and the account defaults they can only tighten. Needs <c>manage</c>.</summary>
    [HttpGet("agents/{slug}/publish-policy")]
    public async Task<IActionResult> PolicyGet(string slug, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.PolicyRead, HttpMethod.Get, $"agents/{slug}/publish-policy", null, "policy.get", slug, null, cancellationToken);

    /// <summary>Set the agent's pass rules (<c>{min_critical_pass_rate, min_overall_match}</c>, null = follow the account). A value below the account default is 422 <c>looser_than_tenant</c>.</summary>
    [HttpPut("agents/{slug}/publish-policy")]
    public async Task<IActionResult> PolicyPut(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        if (request.ValueKind != JsonValueKind.Object)
            return StatusCode(422, new { error = "invalid", detail = "Send {\"min_critical_pass_rate\": number|null, \"min_overall_match\": number|null}." });
        return await Proxy(AgentBuilderRoutes.PolicyWrite, HttpMethod.Put, $"agents/{slug}/publish-policy", request.GetRawText(), "policy.put", slug, null, cancellationToken);
    }

    /// <summary>The model the agent runs on and where that choice comes from. Callers who may change it also get the models to choose from.</summary>
    [HttpGet("agents/{slug}/model")]
    public async Task<IActionResult> ModelGet(string slug, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.ModelRead, HttpMethod.Get, $"agents/{slug}/model", null, "model.get", slug, null, cancellationToken);

    /// <summary>Choose the agent's model from the ones opened for the account (<c>{model_id}</c>, null = back to the default). Admin only; 409 <c>models_not_open</c> when no model is open.</summary>
    [HttpPut("agents/{slug}/model")]
    public async Task<IActionResult> ModelPut(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.ModelWrite, cancellationToken);
        if (denied != null)
            return denied;
        if (!caller!.IsStaff && !caller.IsAdmin)
            return StatusCode(403, new { error = "forbidden", detail = "Only an Admin can change the model of an agent." });
        if (request.ValueKind != JsonValueKind.Object)
            return StatusCode(422, new { error = "invalid", detail = "Send {\"model_id\": \"<id>\"|null}." });
        var reply = await Send(caller, HttpMethod.Put, $"agents/{slug}/model", request.GetRawText(), cancellationToken);
        Audit("model.put", caller, $"target={slug} status={reply.Status}");
        return Reply(reply);
    }

    public sealed record RoleSplitRequest(bool? Apply);

    /// <summary>Staff only. What the one-time role split would change in this account (reads only).</summary>
    [HttpGet("staff/role-split")]
    public Task<IActionResult> RoleSplitDryRun(CancellationToken cancellationToken) => RoleSplit(false, cancellationToken);

    /// <summary>Staff only. <c>{"apply": true}</c> applies the split (once per role, never to admin or custom roles); anything else is the dry run.</summary>
    [HttpPost("staff/role-split")]
    public Task<IActionResult> RoleSplitApply([FromBody] RoleSplitRequest? request, CancellationToken cancellationToken) =>
        RoleSplit(request?.Apply == true, cancellationToken);

    private async Task<IActionResult> RoleSplit(bool apply, CancellationToken cancellationToken)
    {
        var (caller, denied) = await Gate(AgentBuilderRoutes.StaffRoleSplit, cancellationToken);
        if (denied != null)
            return denied;
        if (!caller!.IsStaff)
            return StatusCode(403, new { error = "forbidden", detail = "Only EZOFIS staff can run the role split." });
        var service = _services.GetService(typeof(IAgentBuilderRoleSplit)) as IAgentBuilderRoleSplit;
        if (service == null)
            return StatusCode(503, new { error = "agents_unavailable" });
        var plan = await service.RunAsync(caller.TenantId, apply, cancellationToken);
        if (apply)
            Audit("staff.role-split", caller, $"applied={plan.Applied} rolesChanged={plan.RolesChanged} actionsRemoved={plan.ActionsRemoved}");
        return Content(plan.ToJson().ToJsonString(), "application/json");
    }
}
