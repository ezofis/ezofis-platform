using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Services;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Design;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows.AgentUse;

namespace SaaSApp.Api.Controllers;

// Agents module slice A2, "Use it" (contracts/agent-builder/use-api.md; design decision 8): start a draft workflow with the agent, add the agent
// step to an existing workflow, and where the agent is used. The workflow is built by the workflow module (AgentUseBuilder), checked like an
// editor-built one (AgentUseValidator) and saved through the editor's own create/update commands (IAgentUseWorkflowStore). Answers are camelCase.
public sealed partial class AgentBuilderController
{
    private const int UseNameMax = 120;
    private const int UseIdMax = 100;
    private const int WhereUsedMaxWorkflows = 1000;
    private const int WhereUsedMaxRows = 200;
    private const string PlaceholderFormId = "00000000-0000-4000-8000-000000000000";

    public sealed record UseNewWorkflowRequest(string? Name);
    public sealed record UseAttachRequest(string? WorkflowId, string? AfterStepId, string? RuleId, string? StepName, bool? ConfirmLive, string? Etag = null);

    /// <summary>Start a workflow with this agent: a start form from its inputs, the agent step, a person's review and an end, saved as a draft.</summary>
    [HttpPost("agents/{slug}/use/new-workflow")]
    public async Task<IActionResult> UseNewWorkflow(string slug, [FromBody] UseNewWorkflowRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound(new { error = "not_found" });
        var (caller, denied) = await Gate(AgentBuilderRoutes.UseNewWorkflow, cancellationToken);
        if (denied != null)
            return denied;
        var name = request?.Name?.Trim();
        if (name is { Length: 0 } || name is { Length: > UseNameMax })
            return Invalid("name", $"Give the workflow a name of 1 to {UseNameMax} characters, or leave it out.");
        if (await WorkflowRightAsync() is { } noRight)
            return noRight;
        var store = _services.GetService<IAgentUseWorkflowStore>();
        if (store == null)
            return StatusCode(503, new { error = "workflows_unavailable", message = "Workflows are not available right now. Try again later." });

        var (agent, schema, agentError) = await UseAgentAsync(caller!, slug, cancellationToken);
        if (agentError != null)
            return agentError;
        _ = schema;

        if (name != null)
        {
            if (await store.WorkflowNameTakenAsync(name, cancellationToken))
                return StatusCode(409, new { error = "workflow_name_taken", message = $"A workflow named \"{name}\" already exists. Choose another name." });
        }
        else
        {
            var wanted = $"{agent!.Name} workflow";
            if (wanted.Length > UseNameMax)
                wanted = wanted[..UseNameMax];
            name = wanted;
            for (var n = 2; await store.WorkflowNameTakenAsync(name, cancellationToken); n++)
            {
                if (n > 50)
                    return StatusCode(409, new { error = "workflow_name_taken", message = "Choose a name for the workflow: the usual names are taken." });
                name = $"{wanted} ({n})";
            }
        }

        var userId = Guid.Parse(caller!.UserId);
        var form = AgentUseBuilder.BuildStartForm($"{name} form", agent!, userId);

        // Check the definition before anything is stored (with a stand-in form id), so a refusal leaves no form behind.
        Func<string, IReadOnlyList<string>?> outcomesOf = s => string.Equals(s, agent!.Slug, StringComparison.OrdinalIgnoreCase) ? agent.Outcomes : null;
        var draft = AgentUseBuilder.BuildNewWorkflow(name, PlaceholderFormId, agent!, form, userId);
        var issues = AgentUseValidator.Validate(draft.WorkflowJson, _ => form.Controls, outcomesOf);
        if (issues.Count > 0)
            return StatusCode(422, new { error = "invalid", message = "The workflow could not be made.", issues });

        string? formId = null;
        var formName = $"{name} form";
        for (var n = 2; formId == null; n++)
        {
            if (n > 20)
                return StatusCode(409, new { error = "form_name_taken", message = $"Forms named \"{name} form\" already exist. Choose another workflow name." });
            var formJson = (JsonObject)form.FormJson.DeepClone();
            ((JsonObject)((JsonObject)formJson["settings"]!)["general"]!)["name"] = formName;
            try
            {
                var created = await store.CreateFormAsync(formJson, cancellationToken);
                if (created.NameTaken)
                    formName = $"{name} form ({n})";
                else
                    formId = created.FormId;
            }
            catch (InvalidOperationException ex)
            {
                return StatusCode(422, new { error = "invalid", message = "The start form could not be made.", issues = new[] { new AgentUseIssue("form", ex.Message) } });
            }
        }

        var built = AgentUseBuilder.BuildNewWorkflow(name, formId!, agent!, form, userId);
        Guid workflowId;
        try
        {
            workflowId = await store.CreateWorkflowAsync(name, built.WorkflowJson, cancellationToken);
        }
        catch (InvalidOperationException ex)
        {
            // The form was made for this workflow only: take it away again so a refusal leaves nothing behind.
            try
            {
                await store.DeleteFormAsync(formId!, CancellationToken.None);
            }
            catch (Exception cleanup) when (cleanup is not OperationCanceledException)
            {
                _logger.LogWarning(cleanup, "Agent Builder: could not remove start form {FormId} after the workflow save failed", formId);
            }

            return StatusCode(422, new { error = "invalid", message = "The workflow could not be made.", issues = new[] { new AgentUseIssue("workflow", ex.Message) } });
        }

        Audit("use.new-workflow", caller!, $"agent={agent!.Slug} version={agent.Version} workflow={workflowId:D} form={formId} step={built.AgentStepId}");
        var notes = new List<string>
        {
            "The workflow is a draft. Open it in the editor, check the steps and publish it when you are ready.",
            "Review is assigned to you. Change who reviews in the Review step.",
        };
        if (AgentUseBuilder.UsableFields(agent.DeclaredFields).Count < agent.DeclaredFields.Count)
            notes.Add("Some inputs of the agent are not simple names and have no field on the form. Choose their source in the agent step.");
        return StatusCode(201, new
        {
            workflowId,
            workflowName = name,
            formId,
            formName,
            editorUrl = $"/workflow-builder/{workflowId:D}",
            published = false,
            agent = new { slug = agent.Slug, name = agent.Name, version = agent.Version, versionPolicy = "latest" },
            agentStepId = built.AgentStepId,
            steps = built.Steps,
            inputs = form.Inputs,
            outputs = form.Outputs,
            notes,
        });
    }

    /// <summary>Add the agent step to an existing workflow after a chosen step. Existing steps never change; a refusal saves nothing.</summary>
    [HttpPost("agents/{slug}/use/attach")]
    public async Task<IActionResult> UseAttach(string slug, [FromBody] UseAttachRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound(new { error = "not_found" });
        var (caller, denied) = await Gate(AgentBuilderRoutes.UseAttach, cancellationToken);
        if (denied != null)
            return denied;
        if (request == null || !Guid.TryParse(request.WorkflowId, out var workflowId))
            return Invalid("workflowId", "Choose the workflow to add the agent step to.");
        var afterStepId = request.AfterStepId?.Trim();
        if (string.IsNullOrEmpty(afterStepId) || afterStepId.Length > UseIdMax)
            return Invalid("afterStepId", "Choose the step the agent step comes after.");
        if (request.RuleId is { Length: > UseIdMax } || request.StepName is { Length: > UseIdMax })
            return Invalid(request.RuleId is { Length: > UseIdMax } ? "ruleId" : "stepName", $"Use at most {UseIdMax} characters.");
        if (await WorkflowRightAsync() is { } noRight)
            return noRight;
        var store = _services.GetService<IAgentUseWorkflowStore>();
        if (store == null)
            return StatusCode(503, new { error = "workflows_unavailable", message = "Workflows are not available right now. Try again later." });

        var workflow = await store.GetWorkflowAsync(workflowId, cancellationToken);
        if (workflow == null)
            return NotFound(new { error = "workflow_not_found", message = "That workflow does not exist or was deleted." });
        JsonNode? before = null;
        try
        {
            before = string.IsNullOrWhiteSpace(workflow.Json) ? null : JsonNode.Parse(workflow.Json);
        }
        catch (JsonException)
        {
        }

        if (before is not JsonObject)
            return Invalid("workflowId", $"\"{workflow.Name}\" has no saved steps that could be read. Open it in the editor and save it once.");
        // Optional concurrency guard: the workflow changed since the caller read it (design N-12).
        var ifMatch = HttpContext?.Request.Headers.IfMatch.ToString();
        var given = WorkflowDesignETag.FromHeader(string.IsNullOrWhiteSpace(ifMatch) ? request.Etag : ifMatch);
        if (given != null && !WorkflowDesignETag.Matches(given, workflow.Json))
            return StatusCode(409, new
            {
                error = "stale_etag",
                message = "The workflow changed since you read it. Read it again and repeat your change.",
                current_etag = WorkflowDesignETag.Of(workflow.Json),
            });
        if (workflow.Live && request.ConfirmLive != true)
        {
            return StatusCode(409, new
            {
                error = "workflow_is_live",
                message = $"\"{workflow.Name}\" is published: new requests would run the agent step at once. Send confirmLive to add it anyway, or unpublish the workflow first.",
            });
        }

        var (agent, schema, agentError) = await UseAgentAsync(caller!, slug, cancellationToken);
        if (agentError != null)
            return agentError;

        var (_, formId) = AgentUseBuilder.InitiateUsing(before);
        IReadOnlyList<AgentUseFormControl>? controls = null;
        IReadOnlyList<AgentMappingEntry> mapping = Array.Empty<AgentMappingEntry>();
        var notes = new List<string>();
        if (formId != null)
        {
            try
            {
                controls = await store.FormControlsAsync(formId, cancellationToken);
                var mapper = _services.GetService<IAgentOutputMapper>();
                if (mapper != null)
                    mapping = (await mapper.SuggestAsync(formId, schema, cancellationToken)).Mapping;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Agent Builder: could not read the form {FormId} of workflow {WorkflowId} for attach", formId, workflowId);
                notes.Add("The workflow's form could not be read, so no field was matched. Choose the inputs and outputs in the agent step.");
            }
        }

        var result = AgentUseBuilder.Attach(before, agent!, new AgentUseAttachRequest(afterStepId, request.RuleId?.Trim(), request.StepName), controls, formId, mapping);
        if (result.StepNotFound)
            return NotFound(new { error = "step_not_found", message = $"\"{workflow.Name}\" has no step with that id." });
        if (result.Issues.Count > 0)
            return StatusCode(422, new { error = "invalid", message = "The agent step could not be added.", issues = result.Issues, rules = result.RuleChoices });

        Func<string, IReadOnlyList<AgentUseFormControl>?> formControls = id => formId != null && string.Equals(id, formId, StringComparison.OrdinalIgnoreCase) ? controls : null;
        Func<string, IReadOnlyList<string>?> outcomesOf = s => string.Equals(s, agent!.Slug, StringComparison.OrdinalIgnoreCase) ? agent.Outcomes : null;
        var issues = AgentUseValidator.ValidateAttach(before, result.WorkflowJson!, result.StepId, result.InsertedOnRuleId!, result.RuleId, formControls, outcomesOf);
        if (issues.Count > 0)
            return StatusCode(422, new { error = "invalid", message = "The agent step could not be added.", issues });

        try
        {
            // The stored publish option follows the real state, so this save never publishes or unpublishes.
            if (result.WorkflowJson is JsonObject saved)
                WorkflowDesignService.KeepState(saved, workflow.Live);
            if (!await store.UpdateWorkflowAsync(workflowId, result.WorkflowJson!, cancellationToken))
                return NotFound(new { error = "workflow_not_found", message = "That workflow does not exist or was deleted." });
        }
        catch (InvalidOperationException ex)
        {
            return StatusCode(422, new { error = "invalid", message = "The agent step could not be added.", issues = new[] { new AgentUseIssue("workflow", ex.Message) } });
        }

        Audit("use.attach", caller!, $"agent={agent!.Slug} version={agent.Version} workflow={workflowId:D} step={result.StepId} after={afterStepId} rule={result.InsertedOnRuleId} live={workflow.Live}");
        return Ok(new
        {
            workflowId,
            workflowName = workflow.Name,
            stepId = result.StepId,
            stepName = result.StepName,
            afterStepId,
            ruleId = result.RuleId,
            editorUrl = $"/workflow-builder/{workflowId:D}",
            live = workflow.Live,
            etag = WorkflowDesignETag.Of((await store.GetWorkflowAsync(workflowId, cancellationToken))?.Json),
            agent = new { slug = agent.Slug, name = agent.Name, version = agent.Version, versionPolicy = "latest" },
            inputs = result.Inputs,
            unmappedInputs = result.UnmappedInputs,
            outputs = result.Outputs,
            notes = result.Notes.Concat(notes).ToList(),
        });
    }

    /// <summary>Every agent step that runs this agent or a workflow's own copy of it: workflow, step, version policy, shared or own copy.</summary>
    [HttpGet("agents/{slug}/use/where-used")]
    public async Task<IActionResult> UseWhereUsed(string slug, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound(new { error = "not_found" });
        var (_, denied) = await Gate(AgentBuilderRoutes.UseWhereUsed, cancellationToken);
        if (denied != null)
            return denied;
        var store = _services.GetService<IAgentUseWorkflowStore>();
        if (store == null)
            return StatusCode(503, new { error = "workflows_unavailable", message = "Workflows are not available right now. Try again later." });

        var rows = new List<AgentUseWhereUsedRow>();
        foreach (var workflow in await store.ListWorkflowsAsync(WhereUsedMaxWorkflows, cancellationToken))
        {
            rows.AddRange(AgentUseBuilder.WhereUsed(workflow.Id, workflow.Name, workflow.Live, workflow.Json, slug));
            if (await ChatFormUsesAsync(workflow.FormId, slug, cancellationToken))
                rows.Add(new AgentUseWhereUsedRow(workflow.Id, workflow.Name, workflow.Live, "chat-form", ChatFormStepName, AgentVersionPolicies.Latest, null, "shared", null, workflow.FormId));
        }

        return Ok(new
        {
            count = rows.Select(r => r.WorkflowId).Distinct().Count(),
            truncated = rows.Count > WhereUsedMaxRows,
            steps = rows.Take(WhereUsedMaxRows).Select(r => new
            {
                workflowId = r.WorkflowId,
                workflowName = r.WorkflowName,
                workflowLive = r.WorkflowLive,
                stepId = r.StepId,
                stepName = r.StepName,
                versionPolicy = r.VersionPolicy,
                pinnedVersion = r.PinnedVersion,
                scope = r.Scope,
                copySlug = r.CopySlug,
                formId = r.FormId,
            }),
        });
    }

    // ------------------------------------------------------------------------------------------------ helpers

    private IActionResult Invalid(string path, string message) =>
        StatusCode(422, new { error = "invalid", message, issues = new[] { new AgentUseIssue(path, message) } });

    /// <summary>The workflow editor's create and update routes need policy Admin; the Use-it writes ask the same of the signed-in user.</summary>
    private async Task<IActionResult?> WorkflowRightAsync()
    {
        var authorization = _services.GetService<IAuthorizationService>();
        var allowed = authorization != null
            ? (await authorization.AuthorizeAsync(User, null, AuthorizationPolicies.Admin)).Succeeded
            : User.IsInRole("Admin");
        return allowed
            ? null
            : StatusCode(403, new { error = "workflow_forbidden", message = "You can use this agent, but you may not create or change workflows. Ask an administrator." });
    }

    /// <summary>The agent's live version as the Use-it routes need it (inputs, outcomes, output fields) and its output schema.</summary>
    private async Task<(AgentUseAgent? Agent, JsonElement Schema, IActionResult? Error)> UseAgentAsync(AgentBuilderCaller caller, string slug, CancellationToken cancellationToken)
    {
        var versions = await Send(caller, HttpMethod.Get, $"agents/{slug}/versions", null, cancellationToken);
        if (!versions.Ok)
            return (null, default, Reply(versions));
        JsonNode? live;
        try
        {
            live = (JsonNode.Parse(versions.Body)?["versions"]?.AsArray() ?? new JsonArray())
                .Where(v => v?["state"]?.GetValue<string>() == "published")
                .OrderByDescending(v => v?["number"]?.GetValue<int>() ?? 0)
                .FirstOrDefault();
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or FormatException)
        {
            return (null, default, StatusCode(503, new { error = "agents_unavailable" }));
        }

        var versionId = live?["id"]?.GetValue<string>();
        if (versionId == null || !Guid.TryParse(versionId, out var vid))
        {
            return (null, default, StatusCode(409, new
            {
                error = "agent_not_published",
                message = "This agent has no live version yet. Publish it first: a workflow step always runs the live version.",
            }));
        }

        var summary = await Send(caller, HttpMethod.Get, $"agent-versions/{vid:D}/summary", null, cancellationToken);
        if (!summary.Ok)
            return (null, default, Reply(summary));
        try
        {
            var root = JsonNode.Parse(summary.Body) as JsonObject ?? throw new InvalidOperationException("summary");
            var (agent, schema) = ParseUseAgent(slug, root);
            return (agent, schema, null);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or FormatException)
        {
            _logger.LogWarning("Agent Builder: unexpected version summary for {Slug}", slug);
            return (null, default, StatusCode(503, new { error = "agents_unavailable" }));
        }
    }

    /// <summary>Reads the agents' version summary (catalog_api.build_version_summary) into what the builder needs.</summary>
    public static (AgentUseAgent Agent, JsonElement Schema) ParseUseAgent(string slug, JsonObject summary)
    {
        var name = summary["name"]?.GetValue<string>();
        var number = summary["number"]?.GetValue<int>() ?? 0;
        var inputs = summary["inputs"] as JsonObject;
        var fields = (inputs?["fields"] as JsonArray ?? new JsonArray()).Select(f => f?.GetValue<string>()).Where(f => !string.IsNullOrWhiteSpace(f)).Select(f => f!).ToList();
        var readsFiles = inputs?["accepts_files"]?.GetValue<bool>() == true || inputs?["documents"]?.GetValue<bool>() == true;
        var outcomes = ((summary["routing"] as JsonObject)?["outcomes"] as JsonArray ?? new JsonArray())
            .Select(o => o?["outcome"]?.GetValue<string>())
            .Where(o => !string.IsNullOrWhiteSpace(o))
            .Select(o => o!)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        var schemaNode = summary["output_schema"] as JsonObject ?? new JsonObject { ["type"] = "object" };
        var outputs = new List<AgentUseOutputField>();
        foreach (var (path, prop) in schemaNode["properties"] as JsonObject ?? new JsonObject())
        {
            if (prop is not JsonObject p)
                continue;
            var type = p["type"] switch
            {
                JsonValue v when v.TryGetValue<string>(out var t) => t,
                JsonArray a => a.Select(x => x is JsonValue xv && xv.TryGetValue<string>(out var xs) ? xs : null).FirstOrDefault(x => x != null && x != "null"),
                _ => null,
            };
            var label = p["title"] is JsonValue tv && tv.TryGetValue<string>(out var title) && !string.IsNullOrWhiteSpace(title) ? title.Trim() : AgentUseBuilder.Humanize(path);
            var kind = type switch
            {
                "number" or "integer" => "number",
                "boolean" => "yes_no",
                "string" => (p["maxLength"] is JsonValue ml && ml.TryGetValue<int>(out var max) && max > 200) || LongOutput(path) ? "long_text" : "text",
                _ => null,
            };
            if (kind != null)
                outputs.Add(new AgentUseOutputField(path, label, kind));
        }

        using var doc = JsonDocument.Parse(schemaNode.ToJsonString());
        var agent = new AgentUseAgent(slug, string.IsNullOrWhiteSpace(name) ? slug : name.Trim(), number, fields, readsFiles, outcomes, outputs);
        return (agent, doc.RootElement.Clone());
    }

    private static bool LongOutput(string path)
    {
        var n = AgentUseBuilder.Norm(path);
        return n.EndsWith("reason", StringComparison.Ordinal) || n.EndsWith("reasoning", StringComparison.Ordinal) || n.EndsWith("summary", StringComparison.Ordinal)
               || n.EndsWith("explanation", StringComparison.Ordinal) || n.EndsWith("notes", StringComparison.Ordinal) || n.EndsWith("insight", StringComparison.Ordinal);
    }
}
