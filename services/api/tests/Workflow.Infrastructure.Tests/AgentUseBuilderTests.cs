using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.AgentUse;
using SaaSApp.Workflow.Application.Workflows.Commands.CreateWorkflow;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// Agents module A2 (contracts/agent-builder/use-api.md): the definitions "Start a workflow with this agent" produces validate like editor-built
/// ones, "Add to a workflow" never changes the steps that were there, the checks refuse broken workflows in plain words, and where-used finds
/// shared and own-copy steps. Every test value is built here at runtime.
/// </summary>
public sealed class AgentUseBuilderTests
{
    private static readonly Guid User = Guid.NewGuid();

    private static AgentUseAgent Agent(
        IReadOnlyList<string>? fields = null, bool files = true, IReadOnlyList<string>? outcomes = null, IReadOnlyList<AgentUseOutputField>? outputs = null) =>
        new("purchase-triage", "Purchase triage", 3,
            fields ?? new[] { "supplier", "amount", "customer.name" },
            files,
            outcomes ?? new[] { "APPROVE", "NEEDS_REVIEW" },
            outputs ?? new[] { new AgentUseOutputField("decision", "Decision", "text"), new AgentUseOutputField("reason", "Reason", "long_text"), new AgentUseOutputField("total", "Total", "number") });

    // ------------------------------------------------------------------------------------------------ start form + new workflow

    [Fact]
    public void Start_form_has_a_field_per_usable_input_a_file_upload_and_the_result_fields()
    {
        var form = AgentUseBuilder.BuildStartForm("Triage form", Agent(), User);

        Assert.Equal(new[] { "supplier", "amount", "files" }, form.Inputs.Select(i => i.Input));
        Assert.Equal("form.in_supplier", form.InputFieldSources["supplier"]);
        Assert.False(form.InputFieldSources.ContainsKey("customer.name")); // dotted paths are not simple names
        Assert.Equal(new[] { "decision", "reason", "total" }, form.OutputMapping.Select(m => m.Path));
        Assert.All(form.OutputMapping, m => Assert.StartsWith("out_", m.ControlJsonId));

        var controls = AgentUseFormControls.Extract(form.FormJson);
        Assert.Equal(form.Controls.Select(c => c.Id), controls.Select(c => c.Id));
        Assert.Contains(controls, c => c.Type == "FILE_UPLOAD");
        Assert.Equal("PUBLISHED", form.FormJson["settings"]!["publish"]!["publishOption"]!.GetValue<string>());
        Assert.Equal("Triage form", form.FormJson["settings"]!["general"]!["name"]!.GetValue<string>());
    }

    [Fact]
    public void Start_form_reads_through_the_form_designer_normalizer_as_a_published_form_with_fields()
    {
        var form = AgentUseBuilder.BuildStartForm("Triage form", Agent(), User);
        using var doc = JsonDocument.Parse(form.FormJson.ToJsonString());
        var dto = SaaSApp.Workflow.Application.Forms.FormJsonNormalizer.NormalizeForCreate(doc.RootElement);
        Assert.Equal("Triage form", dto.Settings!.General!.Name);
        Assert.Equal("PUBLISHED", dto.Settings.Publish!.PublishOption);
        Assert.Equal(new[] { User.ToString("D") }, dto.Settings.General.SuperUser);
        Assert.Equal(form.Controls.Select(c => c.Id), dto.Panels!.SelectMany(p => p.Fields!).Select(f => f.Id));
        Assert.Equal("Supplier", dto.Panels![0].Fields![0].ControlName());
    }

    [Fact]
    public void Without_usable_inputs_the_form_has_a_file_upload_and_a_request_text_sent_as_message()
    {
        var form = AgentUseBuilder.BuildStartForm("F", Agent(fields: new[] { "a.b", "files", "9bad" }, files: false), User);
        Assert.Equal(new[] { AgentUseBuilder.FilesControlId, AgentUseBuilder.RequestControlId }, form.Controls.Where(c => c.Id.StartsWith("in_")).Select(c => c.Id));
        Assert.Equal("form." + AgentUseBuilder.RequestControlId, form.InputFieldSources[AgentUseBuilder.FallbackInput]);
    }

    [Fact]
    public void Input_and_output_with_the_same_name_get_different_controls()
    {
        var form = AgentUseBuilder.BuildStartForm("F", Agent(fields: new[] { "decision" }, outputs: new[] { new AgentUseOutputField("decision", "Decision", "text") }), User);
        Assert.Equal("form.in_decision", form.InputFieldSources["decision"]);
        Assert.Equal("out_decision", Assert.Single(form.OutputMapping).ControlJsonId);
    }

    [Fact]
    public void New_workflow_validates_like_an_editor_built_one_and_reads_back_through_the_workflow_readers()
    {
        var agent = Agent();
        var formId = Guid.NewGuid().ToString("D");
        var form = AgentUseBuilder.BuildStartForm("Triage form", agent, User);
        var built = AgentUseBuilder.BuildNewWorkflow("Triage", formId, agent, form, User);

        var issues = AgentUseValidator.Validate(built.WorkflowJson, id => id == formId ? form.Controls : null, s => s == agent.Slug ? agent.Outcomes : null);
        Assert.Empty(issues);

        // The save path: the editor's DTO and SLA check.
        var raw = built.WorkflowJson.ToJsonString();
        var dto = JsonSerializer.Deserialize<WorkflowJsonDto>(raw, WorkflowJsonSerializerOptions.Deserialize)!;
        WorkflowSlaSettingsValidator.Validate(dto);
        Assert.Equal("Triage", dto.Settings!.General!.Name);
        Assert.Equal("FORM", dto.Settings.General.InitiateUsing!.Type);
        Assert.Equal(Guid.Parse(formId), dto.Settings.General.InitiateUsing.FormId!.Value.Guid);
        Assert.Equal("DRAFT", dto.Settings.Publish!.PublishOption);
        Assert.Equal(new[] { "START", "AGENT", "INTERNAL_ACTOR", "END" }, dto.Blocks!.Select(b => b.Type));

        // The engine's reader sees the agent step as configured.
        var node = Assert.Single(WorkflowAgentNodeJson.ReadAll(raw));
        Assert.Equal(built.AgentStepId, node.Key);
        Assert.Equal("purchase-triage", node.Value.AgentSlug);
        Assert.Equal(AgentVersionPolicies.Latest, node.Value.VersionPolicy);
        Assert.Equal("form.in_amount", node.Value.Inputs!.Fields!["amount"]);
        Assert.Equal(formId, node.Value.Form!.FormId);
        Assert.Equal(3, node.Value.Form.Mapping.Count);
        Assert.Equal(new[] { "APPROVE", "NEEDS_REVIEW" }, node.Value.Outcomes.Keys);
        Assert.All(node.Value.Outcomes.Values, r => Assert.Equal(AgentUseBuilder.RuleAgentReview, r));
        Assert.Equal(AgentFailurePolicies.RouteToReview, node.Value.OnFailed.Policy);
        Assert.Equal(AgentUseBuilder.RuleAgentReview, node.Value.OnFailed.RuleId);

        // The review step is a person: the caller.
        var review = dto.Blocks!.Single(b => b.Type == "INTERNAL_ACTOR");
        Assert.Equal(new[] { User.ToString("D") }, review.Settings.Users);
    }

    [Fact]
    public void New_workflow_for_an_agent_without_a_decision_field_or_outputs_still_validates()
    {
        var agent = Agent(fields: Array.Empty<string>(), outcomes: Array.Empty<string>(), outputs: Array.Empty<AgentUseOutputField>());
        var form = AgentUseBuilder.BuildStartForm("F", agent, User);
        var built = AgentUseBuilder.BuildNewWorkflow("W", Guid.NewGuid().ToString("D"), agent, form, User);
        Assert.Empty(AgentUseValidator.Validate(built.WorkflowJson, _ => form.Controls, _ => agent.Outcomes));
        var node = WorkflowAgentNodeJson.ReadAll(built.WorkflowJson.ToJsonString()).Single().Value;
        Assert.Null(node.Form);
        Assert.Empty(node.Outcomes);
    }

    // ------------------------------------------------------------------------------------------------ attach

    /// <summary>An editor-style workflow: Intake -> Manager (Approve -> Finance -> End, Reject -> End); Intake can be followed by an agent step.</summary>
    private static JsonObject Existing(bool pascal = false, string? formId = null)
    {
        string K(string camel) => pascal ? char.ToUpperInvariant(camel[0]) + camel[1..] : camel;
        JsonObject Block(string id, string type, string label, JsonObject? extra = null)
        {
            var settings = new JsonObject { [K("label")] = label, ["toolType"] = type == "END" ? "end" : "manual_user", [K("users")] = new JsonArray(Guid.NewGuid().ToString("D")) };
            foreach (var (k, v) in extra ?? new JsonObject())
                settings[k] = v?.DeepClone();
            return new JsonObject { [K("id")] = id, [K("type")] = type, [K("left")] = 100, [K("top")] = 100, [K("settings")] = settings };
        }

        JsonObject Rule(string id, string from, string to, string action) =>
            new() { [K("id")] = id, [K("fromBlockId")] = from, [K("toBlockId")] = to, [K("proceedAction")] = action };

        return new JsonObject
        {
            [K("blocks")] = new JsonArray(
                Block("act_intake", "START", "Intake"),
                Block("act_manager", "INTERNAL_ACTOR", "Manager approval", new JsonObject { ["mandatoryFields"] = new JsonArray("ctl_amount") }),
                Block("act_finance", "INTERNAL_ACTOR", "Finance"),
                Block("act_end", "END", "End")),
            [K("rules")] = new JsonArray(
                Rule("r_intake_submit", "act_intake", "act_manager", "Submit"),
                Rule("r_approve", "act_manager", "act_finance", "Approve"),
                Rule("r_reject", "act_manager", "act_end", "Reject"),
                Rule("r_finance_done", "act_finance", "act_end", "Done")),
            [K("settings")] = new JsonObject
            {
                [K("general")] = new JsonObject
                {
                    [K("name")] = "Purchase requests",
                    [K("initiateUsing")] = new JsonObject { [K("type")] = "FORM", [K("formId")] = formId },
                },
                [K("publish")] = new JsonObject { [K("publishOption")] = "PUBLISHED" },
            },
        };
    }

    private static readonly IReadOnlyList<AgentUseFormControl> Controls = new[]
    {
        new AgentUseFormControl("ctl_supplier", "Supplier", "SHORT_TEXT"),
        new AgentUseFormControl("ctl_amount", "Amount", "NUMBER"),
        new AgentUseFormControl("ctl_decision", "decision", "SHORT_TEXT"),
        new AgentUseFormControl("ctl_files", "Documents", "FILE_UPLOAD"),
    };

    [Fact]
    public void Attach_puts_the_step_on_the_only_way_out_and_keeps_every_existing_step()
    {
        var formId = Guid.NewGuid().ToString("D");
        var before = Existing(formId: formId);
        var agent = Agent(fields: new[] { "supplier", "amount", "vat_number" });
        var mapping = new[] { new AgentMappingEntry { Path = "decision", Kind = "field", ControlJsonId = "ctl_decision" } };

        var result = AgentUseBuilder.Attach(before, agent, new AgentUseAttachRequest("act_intake", null, null), Controls, formId, mapping);

        Assert.Empty(result.Issues);
        Assert.Equal("r_intake_submit", result.InsertedOnRuleId);
        var after = result.WorkflowJson!;
        Assert.Empty(AgentUseValidator.ValidateAttach(before, after, result.StepId, result.InsertedOnRuleId!, result.RuleId,
            id => id == formId ? Controls : null, s => s == agent.Slug ? agent.Outcomes : null));

        // The original is untouched; the copy has the old rule ending at the agent and a Continue rule to where it went.
        Assert.Equal("act_manager", before["rules"]![0]!["toBlockId"]!.GetValue<string>());
        var rules = after["rules"]!.AsArray();
        Assert.Equal(result.StepId, rules.Single(r => r!["id"]!.GetValue<string>() == "r_intake_submit")!["toBlockId"]!.GetValue<string>());
        var cont = rules.Single(r => r!["id"]!.GetValue<string>() == result.RuleId)!;
        Assert.Equal(result.StepId, cont["fromBlockId"]!.GetValue<string>());
        Assert.Equal("act_manager", cont["toBlockId"]!.GetValue<string>());
        Assert.Equal("Continue", cont["proceedAction"]!.GetValue<string>());

        var node = WorkflowAgentNodeJson.ReadAll(after.ToJsonString())[result.StepId];
        Assert.Equal(AgentVersionPolicies.Latest, node.VersionPolicy);
        Assert.Equal("form.ctl_supplier", node.Inputs!.Fields!["supplier"]);
        Assert.Equal("form.ctl_amount", node.Inputs.Fields["amount"]);
        Assert.Equal("vat_number", Assert.Single(result.UnmappedInputs).Input);
        Assert.Equal(formId, node.Form!.FormId);
        Assert.Equal("ctl_decision", Assert.Single(node.Form.Mapping).ControlJsonId);
        Assert.All(node.Outcomes.Values, r => Assert.Equal(result.RuleId, r));
        Assert.Equal(AgentFailurePolicies.Stop, node.OnFailed.Policy);
        Assert.Contains(result.Inputs, i => i.Input == "files");
    }

    [Fact]
    public void Attach_on_a_step_with_several_ways_out_asks_which_one_and_then_uses_it()
    {
        var before = Existing();
        var refused = AgentUseBuilder.Attach(before, Agent(), new AgentUseAttachRequest("act_manager", null, null), null, null, Array.Empty<AgentMappingEntry>());
        var issue = Assert.Single(refused.Issues);
        Assert.Equal("ruleId", issue.Path);
        Assert.Contains("2 ways out (Approve, Reject)", issue.Message);
        Assert.Equal(new[] { "r_approve", "r_reject" }, refused.RuleChoices.Select(c => c.Id));
        Assert.Null(refused.WorkflowJson);

        var ok = AgentUseBuilder.Attach(before, Agent(), new AgentUseAttachRequest("act_manager", "r_approve", "Check the order"), null, null, Array.Empty<AgentMappingEntry>());
        Assert.Empty(ok.Issues);
        Assert.Equal("Check the order", ok.StepName);
        Assert.Empty(AgentUseValidator.ValidateAttach(before, ok.WorkflowJson!, ok.StepId, ok.InsertedOnRuleId!, ok.RuleId, null, s => s == "purchase-triage" ? Agent().Outcomes : null));
        // Reject still goes straight to the end.
        var reject = ok.WorkflowJson!["rules"]!.AsArray().Single(r => r!["id"]!.GetValue<string>() == "r_reject")!;
        Assert.Equal("act_end", reject["toBlockId"]!.GetValue<string>());
    }

    [Fact]
    public void Attach_refuses_an_end_step_an_unknown_rule_and_reports_an_unknown_step()
    {
        var before = Existing();
        Assert.Equal("afterStepId", Assert.Single(AgentUseBuilder.Attach(before, Agent(), new AgentUseAttachRequest("act_end", null, null), null, null, Array.Empty<AgentMappingEntry>()).Issues).Path);
        Assert.Equal("ruleId", Assert.Single(AgentUseBuilder.Attach(before, Agent(), new AgentUseAttachRequest("act_manager", "r_nope", null), null, null, Array.Empty<AgentMappingEntry>()).Issues).Path);
        Assert.True(AgentUseBuilder.Attach(before, Agent(), new AgentUseAttachRequest("act_missing", null, null), null, null, Array.Empty<AgentMappingEntry>()).StepNotFound);
    }

    [Fact]
    public void Attach_keeps_the_key_style_of_a_PascalCase_definition()
    {
        var before = Existing(pascal: true);
        var result = AgentUseBuilder.Attach(before, Agent(), new AgentUseAttachRequest("act_intake", null, null), null, null, Array.Empty<AgentMappingEntry>());
        Assert.Empty(result.Issues);
        var added = result.WorkflowJson!["Blocks"]!.AsArray().Last()!.AsObject();
        Assert.True(added.ContainsKey("Id"));
        Assert.True(added["Settings"]!.AsObject().ContainsKey("agentNode"));
        Assert.Equal(result.StepId, result.WorkflowJson!["Rules"]!.AsArray()[0]!["ToBlockId"]!.GetValue<string>());
        Assert.Empty(AgentUseValidator.ValidateAttach(before, result.WorkflowJson!, result.StepId, result.InsertedOnRuleId!, result.RuleId, null, _ => Agent().Outcomes));
        Assert.True(WorkflowAgentNodeJson.TryRead(result.WorkflowJson!.ToJsonString(), result.StepId, out var node));
        Assert.Equal("purchase-triage", node.AgentSlug);
    }

    [Fact]
    public void Attach_after_an_agent_step_passes_its_result_and_gets_a_unique_step_id()
    {
        var agent = Agent();
        var first = AgentUseBuilder.Attach(Existing(), agent, new AgentUseAttachRequest("act_intake", null, null), null, null, Array.Empty<AgentMappingEntry>());
        var second = AgentUseBuilder.Attach(first.WorkflowJson!, agent, new AgentUseAttachRequest(first.StepId, null, null), null, null, Array.Empty<AgentMappingEntry>());
        Assert.Empty(second.Issues);
        Assert.NotEqual(first.StepId, second.StepId);
        var node = WorkflowAgentNodeJson.ReadAll(second.WorkflowJson!.ToJsonString())[second.StepId];
        Assert.Equal(first.StepId, node.Inputs!.Steps!["previous"]);
        Assert.Empty(AgentUseValidator.ValidateAttach(first.WorkflowJson!, second.WorkflowJson!, second.StepId, second.InsertedOnRuleId!, second.RuleId, null, _ => agent.Outcomes));
    }

    [Fact]
    public void Attach_of_an_agent_without_a_decision_field_continues_finished_runs()
    {
        var result = AgentUseBuilder.Attach(Existing(), Agent(outcomes: Array.Empty<string>()), new AgentUseAttachRequest("act_intake", null, null), null, null, Array.Empty<AgentMappingEntry>());
        var node = WorkflowAgentNodeJson.ReadAll(result.WorkflowJson!.ToJsonString())[result.StepId];
        Assert.Equal(AgentFailurePolicies.RouteToReview, node.OnFailed.Policy);
        Assert.Equal(result.RuleId, node.OnFailed.RuleId);
    }

    [Fact]
    public void ValidateAttach_refuses_any_change_to_an_existing_step_or_rule()
    {
        var before = Existing();
        var result = AgentUseBuilder.Attach(before, Agent(), new AgentUseAttachRequest("act_intake", null, null), null, null, Array.Empty<AgentMappingEntry>());

        var changedStep = result.WorkflowJson!.DeepClone();
        changedStep["blocks"]![1]!["settings"]!["label"] = "Someone else";
        Assert.Contains(AgentUseValidator.ValidateAttach(before, changedStep, result.StepId, result.InsertedOnRuleId!, result.RuleId, null, _ => Agent().Outcomes),
            i => i.Message.Contains("\"Manager approval\" would change"));

        var removedRule = result.WorkflowJson!.DeepClone();
        removedRule["rules"]!.AsArray().RemoveAt(2);
        Assert.Contains(AgentUseValidator.ValidateAttach(before, removedRule, result.StepId, result.InsertedOnRuleId!, result.RuleId, null, _ => Agent().Outcomes),
            i => i.Message.Contains("would be removed"));

        var changedSettings = result.WorkflowJson!.DeepClone();
        changedSettings["settings"]!["publish"]!["publishOption"] = "DRAFT";
        Assert.Contains(AgentUseValidator.ValidateAttach(before, changedSettings, result.StepId, result.InsertedOnRuleId!, result.RuleId, null, _ => Agent().Outcomes),
            i => i.Path == "settings");
    }

    [Fact]
    public void A_problem_the_workflow_already_had_does_not_block_an_attach()
    {
        var before = Existing();
        // An existing agent step with no agent chosen yet (an editor error) on the Finance branch.
        before["blocks"]![2]!["settings"]!["agentNode"] = new JsonObject { ["agentSlug"] = "" };
        Assert.NotEmpty(AgentUseValidator.Validate(before));
        var result = AgentUseBuilder.Attach(before, Agent(), new AgentUseAttachRequest("act_intake", null, null), null, null, Array.Empty<AgentMappingEntry>());
        Assert.Empty(AgentUseValidator.ValidateAttach(before, result.WorkflowJson!, result.StepId, result.InsertedOnRuleId!, result.RuleId, null, s => s == "purchase-triage" ? Agent().Outcomes : null));
    }

    // ------------------------------------------------------------------------------------------------ checks

    [Fact]
    public void Validate_refuses_broken_agent_steps_and_graphs_in_plain_words()
    {
        var agent = Agent();
        var form = AgentUseBuilder.BuildStartForm("F", agent, User);
        var formId = Guid.NewGuid().ToString("D");
        JsonObject Fresh() => AgentUseBuilder.BuildNewWorkflow("W", formId, agent, form, User).WorkflowJson;
        IReadOnlyList<AgentUseIssue> Check(JsonObject json) => AgentUseValidator.Validate(json, id => id == formId ? form.Controls : null, _ => agent.Outcomes);
        JsonObject NodeOf(JsonObject json) => json["blocks"]![1]!["settings"]!["agentNode"]!.AsObject();

        var badOutcome = Fresh();
        NodeOf(badOutcome)["outcomes"]!["APPROVE"] = "r_gone";
        Assert.Contains(Check(badOutcome), i => i.Message == "Purchase triage: Outcome APPROVE points to a route that no longer exists.");

        var noFailureRoute = Fresh();
        NodeOf(noFailureRoute)["onFailed"] = new JsonObject { ["policy"] = "route_to_review" };
        Assert.Contains(Check(noFailureRoute), i => i.Message.EndsWith("Choose the review route used when the agent fails."));

        var unrouted = Fresh();
        NodeOf(unrouted)["onFailed"] = new JsonObject { ["policy"] = "stop" };
        NodeOf(unrouted)["outcomes"]!.AsObject().Remove("NEEDS_REVIEW");
        Assert.Contains(Check(unrouted), i => i.Message.EndsWith("Outcome NEEDS_REVIEW has no route."));

        var badControl = Fresh();
        NodeOf(badControl)["form"]!["mapping"]![0]!["controlJsonId"] = "ctl_not_there";
        Assert.Contains(Check(badControl), i => i.Message.EndsWith("is mapped to a control that is not on the form."));

        var badInput = Fresh();
        NodeOf(badInput)["inputs"]!["fields"]!["supplier"] = "somewhere";
        Assert.Contains(Check(badInput), i => i.Message.Contains("needs a name and a source"));

        var unreachable = Fresh();
        unreachable["rules"]!.AsArray().RemoveAt(0);
        Assert.Contains(Check(unreachable), i => i.Message.EndsWith("cannot be reached from the start."));

        var noWayOut = Fresh();
        noWayOut["rules"]!.AsArray().RemoveAt(3);
        noWayOut["rules"]!.AsArray().RemoveAt(2);
        Assert.Contains(Check(noWayOut), i => i.Message == "\"Review\" has no way out.");

        var dangling = Fresh();
        dangling["rules"]![0]!["toBlockId"] = "nowhere";
        Assert.Contains(Check(dangling), i => i.Message.Contains("joins a step that is not in the workflow"));
    }

    // ------------------------------------------------------------------------------------------------ where used

    [Fact]
    public void Where_used_lists_shared_and_own_copy_steps_and_ignores_other_agents()
    {
        var wf = Guid.NewGuid();
        var copy = AgentUseBuilder.CopySlug("purchase-triage", wf);
        Assert.Equal("purchase-triage--" + wf.ToString("N")[..8], copy);
        var json = new JsonObject
        {
            ["blocks"] = new JsonArray(
                new JsonObject { ["id"] = "a1", ["type"] = "AGENT", ["settings"] = new JsonObject { ["label"] = "Triage", ["agentNode"] = new JsonObject { ["agentSlug"] = "purchase-triage" } } },
                new JsonObject { ["id"] = "a2", ["type"] = "AGENT", ["settings"] = new JsonObject { ["label"] = "Second look", ["agentNode"] = new JsonObject { ["agentSlug"] = copy, ["versionPolicy"] = "pinned", ["pinnedVersion"] = 2 } } },
                new JsonObject { ["id"] = "a3", ["type"] = "AGENT", ["settings"] = new JsonObject { ["agentNode"] = new JsonObject { ["agentSlug"] = "other-agent" } } },
                new JsonObject { ["id"] = "a4", ["type"] = "AGENT", ["settings"] = new JsonObject { ["agentNode"] = new JsonObject { ["agentSlug"] = "purchase-triage--00000000" } } }),
        }.ToJsonString();

        var rows = AgentUseBuilder.WhereUsed(wf, "Purchases", true, json, "purchase-triage");

        Assert.Equal(2, rows.Count);
        Assert.Equal(("a1", "Triage", "shared", "latest", (int?)null, (string?)null), (rows[0].StepId, rows[0].StepName, rows[0].Scope, rows[0].VersionPolicy, rows[0].PinnedVersion, rows[0].CopySlug));
        Assert.Equal(("a2", "Second look", "own_copy", "pinned", (int?)2, copy), (rows[1].StepId, rows[1].StepName, rows[1].Scope, rows[1].VersionPolicy, rows[1].PinnedVersion, rows[1].CopySlug));
        Assert.Empty(AgentUseBuilder.WhereUsed(wf, "Empty", false, null, "purchase-triage"));
    }

    [Fact]
    public void Form_controls_are_read_from_a_stored_definition_with_table_columns()
    {
        var stored = new JsonObject
        {
            ["formJson"] = new JsonObject
            {
                ["panels"] = new JsonArray(new JsonObject
                {
                    ["fields"] = new JsonArray(
                        new JsonObject { ["id"] = "h1", ["type"] = "HEADING", ["label"] = "Title" },
                        new JsonObject { ["id"] = "ctl_supplier", ["type"] = "SHORT_TEXT", ["label"] = "Supplier" },
                        new JsonObject
                        {
                            ["id"] = "ctl_lines", ["type"] = "TABLE", ["label"] = "Lines",
                            ["settings"] = new JsonObject { ["specific"] = new JsonObject { ["tableColumns"] = new JsonArray(new JsonObject { ["id"] = "col_item" }, new JsonObject { ["name"] = "col_qty" }) } },
                        }),
                }),
            },
        };
        var controls = AgentUseFormControls.Extract(stored);
        Assert.Equal(new[] { "ctl_supplier", "ctl_lines" }, controls.Select(c => c.Id));
        Assert.Equal(new[] { "col_item", "col_qty" }, controls[1].ColumnIds);
    }
}
