using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using SaaSApp.Workflow.Application.Contracts;
using static SaaSApp.Workflow.Application.Workflows.AgentUse.AgentUseJson;

namespace SaaSApp.Workflow.Application.Workflows.AgentUse;

/// <summary>
/// Builds what the Use-it routes save (contracts/agent-builder/use-api.md): the start form and the draft workflow of "Start a workflow with this
/// agent" (decision 8: start form from the agent's inputs, the agent step, a person's review, end) and the changed definition of "Add to a
/// workflow". Pure: no I/O, so every rule is unit tested. The output is the workflow editor's own designer JSON (what <c>exportWorkflow</c> in the
/// web app writes), and it is saved through the editor's create and update commands.
/// </summary>
public static partial class AgentUseBuilder
{
    public const int MaxFields = 30;
    public const string FilesControlId = "in_documents";
    public const string RequestControlId = "in_request";
    public const string FallbackInput = "message";

    private static readonly HashSet<string> ReservedInputs = new(StringComparer.OrdinalIgnoreCase) { "files", "steps", "documents" };
    private static readonly string[] LongTextHints = { "message", "text", "body", "description", "details", "notes", "reason", "summary", "explanation", "comment", "comments", "request" };
    private static readonly string[] TicketFields = { "subject", "body", "from", "receivedAt" };

    [GeneratedRegex("^[A-Za-z][A-Za-z0-9_]{0,63}$")]
    private static partial Regex UsableFieldPattern();

    [GeneratedRegex("[^a-z0-9]+")]
    private static partial Regex NonAlnum();

    [GeneratedRegex("([a-z0-9])([A-Z])")]
    private static partial Regex CamelBoundary();

    // ------------------------------------------------------------------------------------------------ naming

    /// <summary>Declared inputs a form field can feed: simple names (letters, digits, <c>_</c>), not files/steps/documents, at most 30.</summary>
    public static IReadOnlyList<string> UsableFields(IEnumerable<string>? declared) =>
        (declared ?? Enumerable.Empty<string>())
            .Where(f => !string.IsNullOrWhiteSpace(f))
            .Select(f => f.Trim())
            .Where(f => UsableFieldPattern().IsMatch(f) && !ReservedInputs.Contains(f))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Take(MaxFields)
            .ToList();

    /// <summary><c>supplier_name</c> / <c>supplierName</c> -> "Supplier name".</summary>
    public static string Humanize(string path)
    {
        var last = path.Split('.').Last();
        var spaced = CamelBoundary().Replace(last, "$1 $2").Replace('_', ' ').Replace('-', ' ').Trim();
        spaced = Regex.Replace(spaced, @"\s+", " ").ToLowerInvariant();
        return spaced.Length == 0 ? path : char.ToUpperInvariant(spaced[0]) + spaced[1..];
    }

    /// <summary>Letters and digits only, lower case: the key used to match names to labels.</summary>
    public static string Norm(string? text) => NonAlnum().Replace((text ?? string.Empty).ToLowerInvariant(), string.Empty);

    private static string IdPart(string text)
    {
        var part = NonAlnum().Replace(text.ToLowerInvariant(), "_").Trim('_');
        if (part.Length > 50)
            part = part[..50].TrimEnd('_');
        return part.Length == 0 ? "field" : part;
    }

    private static string Unique(string wanted, ISet<string> taken)
    {
        var id = wanted;
        for (var n = 2; taken.Contains(id); n++)
            id = $"{wanted}_{n}";
        taken.Add(id);
        return id;
    }

    /// <summary>The id the agent step gets: <c>agent_&lt;slug&gt;</c>, made unique against the workflow's step ids.</summary>
    public static string AgentStepId(string slug, ISet<string> taken) => Unique("agent_" + IdPart(slug), taken);

    /// <summary>Same rule as the agents service (<c>workflow_copy_repo.copy_slug</c>): <c>&lt;slug&gt;--&lt;first 8 hex of the workflow id&gt;</c>.</summary>
    public static string CopySlug(string baseSlug, Guid workflowId)
    {
        const int slugMax = 80;
        var tail = workflowId.ToString("N")[..8];
        var head = baseSlug.Length > slugMax - 2 - tail.Length ? baseSlug[..(slugMax - 2 - tail.Length)] : baseSlug;
        return $"{head}--{tail}";
    }

    private static bool IsLongText(string name)
    {
        var n = Norm(name);
        return LongTextHints.Any(h => n == h || n.EndsWith(h, StringComparison.Ordinal));
    }

    // ------------------------------------------------------------------------------------------------ start form

    /// <summary>
    /// The start form: panel "Request" with one text field per usable declared input (a file upload "Documents" when the agent reads files);
    /// with no usable input, a file upload and a long text "Request" (sent as <c>message</c>). Panel "Agent result": one field per top-level
    /// output, filled by the agent step. Published, so the workflow can start with it.
    /// </summary>
    public static AgentUseStartForm BuildStartForm(string formName, AgentUseAgent agent, Guid ownerUserId)
    {
        var taken = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var requestFields = new JsonArray();
        var controls = new List<AgentUseFormControl>();
        var inputs = new List<AgentUseInput>();
        var sources = new Dictionary<string, string>(StringComparer.Ordinal);

        var usable = UsableFields(agent.DeclaredFields);
        foreach (var field in usable)
        {
            var id = Unique("in_" + IdPart(field), taken);
            var label = Humanize(field);
            var type = IsLongText(field) ? "LONG_TEXT" : "SHORT_TEXT";
            requestFields.Add(Field(id, label, type));
            controls.Add(new AgentUseFormControl(id, label, type));
            inputs.Add(new AgentUseInput(field, "form." + id, label));
            sources[field] = "form." + id;
        }

        if (agent.ReadsDocuments || usable.Count == 0)
        {
            var id = Unique(FilesControlId, taken);
            requestFields.Add(Field(id, "Documents", "FILE_UPLOAD"));
            controls.Add(new AgentUseFormControl(id, "Documents", "FILE_UPLOAD"));
            inputs.Add(new AgentUseInput("files", "attachments", "Documents"));
        }

        if (usable.Count == 0)
        {
            var id = Unique(RequestControlId, taken);
            requestFields.Add(Field(id, "Request", "LONG_TEXT"));
            controls.Add(new AgentUseFormControl(id, "Request", "LONG_TEXT"));
            inputs.Add(new AgentUseInput(FallbackInput, "form." + id, "Request"));
            sources[FallbackInput] = "form." + id;
        }

        var resultFields = new JsonArray();
        var outputs = new List<AgentUseOutput>();
        var mapping = new List<AgentMappingEntry>();
        foreach (var output in agent.OutputFields.Take(MaxFields))
        {
            var id = Unique("out_" + IdPart(output.Path), taken);
            var type = output.Kind switch { "number" => "NUMBER", "long_text" => "LONG_TEXT", _ => "SHORT_TEXT" };
            resultFields.Add(Field(id, output.Label, type));
            controls.Add(new AgentUseFormControl(id, output.Label, type));
            outputs.Add(new AgentUseOutput(output.Path, id, output.Label));
            mapping.Add(new AgentMappingEntry { Path = output.Path, Kind = "field", ControlJsonId = id });
        }

        var panels = new JsonArray
        {
            new JsonObject
            {
                ["id"] = "panel_request",
                ["settings"] = new JsonObject { ["title"] = "Request", ["description"] = string.Empty },
                ["fields"] = requestFields,
            },
        };
        if (resultFields.Count > 0)
        {
            panels.Add(new JsonObject
            {
                ["id"] = "panel_result",
                ["settings"] = new JsonObject { ["title"] = "Agent result", ["description"] = $"Filled by the agent {agent.Name}." },
                ["fields"] = resultFields,
            });
        }

        var owner = ownerUserId.ToString("D");
        var form = new JsonObject
        {
            ["panels"] = panels,
            ["secondaryPanels"] = new JsonArray(),
            ["settings"] = new JsonObject
            {
                ["general"] = new JsonObject
                {
                    ["name"] = formName,
                    ["description"] = $"Start form for the agent {agent.Name}.",
                    ["layout"] = "CLASSIC",
                    ["type"] = "WORKFLOW",
                    ["coordinator"] = owner,
                    ["superUser"] = new JsonArray(owner),
                    ["entryUser"] = new JsonArray(owner),
                    ["viewUser"] = new JsonArray(),
                    ["qrFields"] = new JsonArray(),
                    ["uniqueColumns"] = new JsonArray(),
                },
                ["publish"] = new JsonObject { ["publishOption"] = "PUBLISHED", ["publishSchedule"] = string.Empty, ["unpublishSchedule"] = string.Empty },
                ["rules"] = new JsonArray(),
            },
            ["isDeleted"] = false,
        };

        return new AgentUseStartForm(form, inputs, outputs, controls, sources, mapping);
    }

    private static JsonObject Field(string id, string label, string type) => new()
    {
        ["id"] = id,
        ["label"] = label,
        ["type"] = type,
        ["settings"] = new JsonObject
        {
            ["validation"] = new JsonObject { ["fieldRule"] = "OPTIONAL" },
            ["specific"] = new JsonObject(),
        },
    };

    // ------------------------------------------------------------------------------------------------ new workflow

    public const string StartId = "start";
    public const string ReviewId = "review";
    public const string EndId = "end";
    public const string RuleStartAgent = "r_start_agent";
    public const string RuleAgentReview = "r_agent_review";
    public const string RuleReviewApprove = "r_review_approve";
    public const string RuleReviewReject = "r_review_reject";

    /// <summary>
    /// A draft workflow started by the form: Start -> the agent step (latest version, inputs from the form, output to the "Agent result" fields)
    /// -> Review (the caller; Approve and Reject) -> End. Every outcome and the failure route go to Review, so a person sees every result.
    /// </summary>
    public static AgentUseNewWorkflow BuildNewWorkflow(string workflowName, string formId, AgentUseAgent agent, AgentUseStartForm form, Guid userId)
    {
        var user = userId.ToString("D");
        var agentId = AgentStepId(agent.Slug, new HashSet<string>(StringComparer.OrdinalIgnoreCase) { StartId, ReviewId, EndId });

        var outcomes = new JsonObject();
        foreach (var outcome in agent.Outcomes.Where(o => !string.IsNullOrWhiteSpace(o)).Distinct(StringComparer.OrdinalIgnoreCase))
            outcomes[outcome] = RuleAgentReview;

        var node = BuildAgentNode(
            agent,
            form.InputFieldSources,
            steps: null,
            form.OutputMapping.Count > 0 ? formId : null,
            form.OutputMapping,
            outcomes,
            new JsonObject { ["policy"] = AgentFailurePolicies.RouteToReview, ["ruleId"] = RuleAgentReview });

        var blocks = new JsonArray
        {
            Block(StartId, "START", "Start", "form_submission", 80, 200, "#2BCCBA", "mdi-form-select", new JsonArray(user), start: true),
            Block(agentId, "AGENT", agent.Name, "agent", 480, 200, "#A65EEA", "mdi-robot-outline", new JsonArray(), agentNode: node),
            Block(ReviewId, "INTERNAL_ACTOR", "Review", "manual_user", 880, 200, "#A65EEA", "mdi-account-check-outline", new JsonArray(user)),
            Block(EndId, "END", "End", "end", 1280, 200, "#A65EEA", "mdi-flag-checkered", new JsonArray()),
        };
        var rules = new JsonArray
        {
            Rule(RuleStartAgent, StartId, agentId, "Submit"),
            Rule(RuleAgentReview, agentId, ReviewId, "Review"),
            Rule(RuleReviewApprove, ReviewId, EndId, "Approve"),
            Rule(RuleReviewReject, ReviewId, EndId, "Reject"),
        };

        var firstWord = workflowName.Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "AGENT";
        var shortName = new string(firstWord.Where(char.IsLetterOrDigit).Take(10).ToArray()).ToUpperInvariant();

        var json = new JsonObject
        {
            ["blocks"] = blocks,
            ["blockStatus"] = 0,
            ["hasSLASettings"] = 0,
            ["initiateUserDomain"] = new JsonArray(),
            ["layoutVersion"] = 2,
            ["masterFormIds"] = new JsonArray(),
            ["mlPredictions"] = new JsonArray(),
            ["modifiedBlockIds"] = new JsonArray(),
            ["rules"] = rules,
            ["settings"] = new JsonObject
            {
                ["general"] = new JsonObject
                {
                    ["name"] = workflowName,
                    ["description"] = $"Made from the agent {agent.Name}.",
                    ["coordinator"] = new JsonArray(),
                    ["fileSize"] = 20,
                    ["initiateUsing"] = new JsonObject { ["type"] = "FORM", ["formId"] = formId, ["repositoryId"] = null },
                    ["isStageBased"] = 0,
                    ["kanbanSettings"] = new JsonArray(),
                    ["linkMasterFormId"] = 0,
                    ["ocr"] = new JsonObject { ["credit"] = 0, ["required"] = false },
                    ["requestTabs"] = new JsonArray(),
                    ["scheduleReport"] = new JsonObject(),
                    ["shortName"] = shortName.Length == 0 ? "AGENT" : shortName,
                    ["slaRules"] = new JsonArray(),
                    ["superuser"] = new JsonArray(user),
                    ["verifiedDocument"] = new JsonArray(),
                },
                ["publish"] = new JsonObject { ["publishOption"] = "DRAFT", ["publishSchedule"] = string.Empty, ["unpublishSchedule"] = string.Empty },
            },
        };

        var steps = new[]
        {
            new AgentUseStep(StartId, "start", "Start"),
            new AgentUseStep(agentId, "agent", agent.Name),
            new AgentUseStep(ReviewId, "review", "Review"),
            new AgentUseStep(EndId, "end", "End"),
        };
        return new AgentUseNewWorkflow(json, agentId, steps);
    }

    /// <summary>An agent node as the editor writes it (<c>createAgentNode</c> + the choices made here), contract node-settings.schema.json.</summary>
    public static JsonObject BuildAgentNode(
        AgentUseAgent agent,
        IReadOnlyDictionary<string, string> fields,
        IReadOnlyDictionary<string, string>? steps,
        string? formId,
        IReadOnlyList<AgentMappingEntry> mapping,
        JsonObject outcomes,
        JsonObject onFailed)
    {
        var fieldObj = new JsonObject();
        foreach (var (key, source) in fields)
            fieldObj[key] = source;
        var stepObj = new JsonObject();
        foreach (var (key, id) in steps ?? new Dictionary<string, string>())
            stepObj[key] = id;

        JsonNode? form = null;
        if (formId != null)
        {
            form = new JsonObject
            {
                ["formId"] = formId,
                ["mapping"] = JsonSerializer.SerializeToNode(mapping, WorkflowAgentNodeJsonOptions),
                ["protectedFields"] = new JsonArray(),
                ["skipCalculated"] = true,
            };
        }

        return new JsonObject
        {
            ["schemaVersion"] = 1,
            ["agentSlug"] = agent.Slug,
            ["versionPolicy"] = AgentVersionPolicies.Latest,
            ["timeoutSec"] = 300,
            ["runMode"] = "auto",
            ["inputs"] = new JsonObject
            {
                ["attachments"] = "all",
                ["fields"] = fieldObj,
                ["steps"] = stepObj,
                ["nodeNote"] = string.Empty,
                ["ocr"] = AgentOcrModes.Auto,
            },
            ["form"] = form,
            ["outcomes"] = outcomes,
            ["onFailed"] = onFailed,
            ["validatorOverrides"] = new JsonObject(),
            ["display"] = new JsonObject { ["tabTitle"] = agent.Name },
        };
    }

    private static readonly JsonSerializerOptions WorkflowAgentNodeJsonOptions = new()
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    private static JsonObject Block(
        string id, string type, string label, string toolType, int left, int top, string color, string icon, JsonArray users,
        bool start = false, JsonObject? agentNode = null)
    {
        var settings = new JsonObject
        {
            ["label"] = label,
            ["toolType"] = toolType,
            ["users"] = users,
            ["groups"] = new JsonArray(),
        };
        if (start)
            settings["mailInitiate"] = new JsonObject { ["connectorId"] = string.Empty, ["connectorType"] = string.Empty };
        if (agentNode != null)
            settings["agentNode"] = agentNode;
        return new JsonObject
        {
            ["color"] = color,
            ["height"] = 90,
            ["icon"] = icon,
            ["id"] = id,
            ["left"] = left,
            ["top"] = top,
            ["type"] = type,
            ["width"] = 175,
            ["settings"] = settings,
        };
    }

    /// <summary>A rule (edge) as the editor writes it.</summary>
    private static JsonObject Rule(string id, string from, string to, string action) => new()
    {
        ["action"] = action,
        ["confirm"] = false,
        ["fromBlockId"] = from,
        ["id"] = id,
        ["left"] = 0,
        ["passwordAccess"] = false,
        ["proceedAction"] = action,
        ["remarks"] = false,
        ["signature"] = false,
        ["toBlockId"] = to,
        ["top"] = 0,
    };

    // ------------------------------------------------------------------------------------------------ attach

    /// <summary>The workflow's start: <c>settings.general.initiateUsing</c> type (FORM, DOCUMENT, DOCUMENT_FORM, EMAIL) and form id.</summary>
    public static (string? Type, string? FormId) InitiateUsing(JsonNode? root)
    {
        var general = Get(Get(root as JsonObject, "settings") as JsonObject, "general") as JsonObject;
        var initiate = Get(general, "initiateUsing") as JsonObject;
        var formId = Str(initiate, "formId");
        return (Str(initiate, "type")?.Trim().ToUpperInvariant(), string.IsNullOrWhiteSpace(formId) || formId == "0" ? null : formId.Trim());
    }

    /// <summary>
    /// Puts the agent step on the way out of <see cref="AgentUseAttachRequest.AfterStepId"/>: that rule now ends at the agent step, a new rule
    /// "Continue" goes from the agent step to where the rule went. Nothing else is changed. <paramref name="root"/> is not modified (a copy is).
    /// </summary>
    /// <param name="formControls">Controls of the workflow's start form (null when it has none or they could not be read).</param>
    /// <param name="formId">The workflow's start form, for the output mapping.</param>
    /// <param name="outputMapping">Output mapping suggested onto that form (the editor's <c>mapping/suggest</c>).</param>
    public static AgentUseAttachResult Attach(
        JsonNode root,
        AgentUseAgent agent,
        AgentUseAttachRequest request,
        IReadOnlyList<AgentUseFormControl>? formControls,
        string? formId,
        IReadOnlyList<AgentMappingEntry> outputMapping)
    {
        var copy = root.DeepClone();
        var blocks = Blocks(copy);
        var rules = Rules(copy);
        if (blocks == null || rules == null)
            return Refused("definition", "The workflow has no steps that could be read. Open it in the editor and save it once.");

        var after = Objects(blocks).FirstOrDefault(b => SameId(Id(b), request.AfterStepId));
        if (after == null)
            return new AgentUseAttachResult { StepNotFound = true, Issues = new[] { new AgentUseIssue("afterStepId", "That step is not in the workflow.") } };
        var afterName = StepName(after);
        if (Type(after) == "END")
            return Refused("afterStepId", $"\"{afterName}\" ends the workflow, so nothing comes after it. Pick the step before it.");

        var outgoing = Objects(rules).Where(r => SameId(RuleFrom(r), Id(after))).ToList();
        JsonObject? rule;
        if (!string.IsNullOrWhiteSpace(request.RuleId))
        {
            rule = outgoing.FirstOrDefault(r => SameId(Id(r), request.RuleId));
            if (rule == null)
                return Refused("ruleId", $"\"{afterName}\" has no way out with that id.", Choices(outgoing, blocks));
        }
        else if (outgoing.Count == 0)
        {
            return Refused("afterStepId", $"\"{afterName}\" has no way out, so nothing would reach the agent step. Connect it in the editor first.");
        }
        else if (outgoing.Count > 1)
        {
            var ways = string.Join(", ", outgoing.Select(r => RuleAction(r) is { Length: > 0 } a ? a : Id(r)));
            return Refused("ruleId", $"Step \"{afterName}\" has {outgoing.Count} ways out ({ways}). Say which one the agent step goes on.", Choices(outgoing, blocks));
        }
        else
        {
            rule = outgoing[0];
        }

        var targetId = RuleTo(rule)!;
        var target = Objects(blocks).FirstOrDefault(b => SameId(Id(b), targetId));
        var targetName = target != null ? StepName(target) : targetId;

        var stepIds = new HashSet<string>(Objects(blocks).Select(Id).Where(i => i != null)!, StringComparer.OrdinalIgnoreCase);
        var stepId = AgentStepId(agent.Slug, stepIds);
        var ruleIds = new HashSet<string>(Objects(rules).Select(Id).Where(i => i != null)!, StringComparer.OrdinalIgnoreCase);
        var newRuleId = Unique("r_" + stepId + "_continue", ruleIds);
        var stepName = string.IsNullOrWhiteSpace(request.StepName) ? agent.Name : request.StepName.Trim();
        if (stepName.Length > 100)
            stepName = stepName[..100];

        // Inputs: declared fields matched to the start form's fields (label or id) and, for e-mail workflows, the ticket's fields.
        var (initiateType, _) = InitiateUsing(copy);
        var email = initiateType == "EMAIL";
        var fields = new Dictionary<string, string>(StringComparer.Ordinal);
        var inputs = new List<AgentUseInput>();
        var unmapped = new List<AgentUseUnmappedInput>();
        var usedControls = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var field in UsableFields(agent.DeclaredFields))
        {
            var key = Norm(field);
            var control = (formControls ?? Array.Empty<AgentUseFormControl>())
                .Where(c => !usedControls.Contains(c.Id) && !IsDecorative(c.Type))
                .FirstOrDefault(c => Norm(c.Label) == key || Norm(c.Id) == key);
            if (control != null)
            {
                usedControls.Add(control.Id);
                fields[field] = "form." + control.Id;
                inputs.Add(new AgentUseInput(field, "form." + control.Id, control.Label));
                continue;
            }

            var ticket = email ? TicketFields.FirstOrDefault(t => Norm(t) == key) : null;
            if (ticket != null)
            {
                fields[field] = "ticket." + ticket;
                inputs.Add(new AgentUseInput(field, "ticket." + ticket, Humanize(ticket)));
                continue;
            }

            unmapped.Add(new AgentUseUnmappedInput(field, $"No field of the workflow's form matches \"{field}\". Choose its source in the agent step."));
        }

        if (agent.ReadsDocuments)
            inputs.Add(new AgentUseInput("files", "attachments", "Documents"));

        Dictionary<string, string>? steps = null;
        if (AgentNode(after) != null)
        {
            steps = new Dictionary<string, string>(StringComparer.Ordinal) { ["previous"] = Id(after)! };
            inputs.Add(new AgentUseInput("steps.previous", "steps." + Id(after), afterName));
        }

        var outcomes = new JsonObject();
        foreach (var outcome in agent.Outcomes.Where(o => !string.IsNullOrWhiteSpace(o)).Distinct(StringComparer.OrdinalIgnoreCase))
            outcomes[outcome] = newRuleId;
        var onFailed = agent.Outcomes.Count > 0
            ? new JsonObject { ["policy"] = AgentFailurePolicies.Stop }
            : new JsonObject { ["policy"] = AgentFailurePolicies.RouteToReview, ["ruleId"] = newRuleId };

        var mapping = formId != null ? outputMapping : Array.Empty<AgentMappingEntry>();
        var node = BuildAgentNode(agent, fields, steps, mapping.Count > 0 ? formId : null, mapping, outcomes, onFailed);
        var labels = (formControls ?? Array.Empty<AgentUseFormControl>()).ToDictionary(c => c.Id, c => c.Label, StringComparer.OrdinalIgnoreCase);
        var outputs = mapping.Select(m => new AgentUseOutput(m.Path, m.ControlJsonId, labels.TryGetValue(m.ControlJsonId, out var l) ? l : m.ControlJsonId)).ToList();

        // The new step, in the same key style as the step it follows: half-way between that step and the next one across, and one row
        // below both, so it never lands on top of either card (cards are about 300 px wide and 90 px high in the editor).
        var pascal = IsPascal(after);
        var afterLeft = Num(after, "left") ?? 0;
        var afterTop = Num(after, "top") ?? 0;
        var left = (afterLeft + (target != null ? Num(target, "left") ?? 0 : afterLeft + 400)) / 2;
        var top = Math.Max(afterTop, target != null ? Num(target, "top") ?? 0 : afterTop) + 160;
        var settings = new JsonObject
        {
            [pascal ? "Label" : "label"] = stepName,
            ["toolType"] = "agent",
            [pascal ? "Users" : "users"] = new JsonArray(),
            [pascal ? "Groups" : "groups"] = new JsonArray(),
            ["agentNode"] = node,
        };
        blocks.Add(new JsonObject
        {
            [pascal ? "Color" : "color"] = "#A65EEA",
            [pascal ? "Height" : "height"] = 90,
            [pascal ? "Icon" : "icon"] = "mdi-robot-outline",
            [pascal ? "Id" : "id"] = stepId,
            [pascal ? "Left" : "left"] = Math.Round(left),
            [pascal ? "Top" : "top"] = Math.Round(top),
            [pascal ? "Type" : "type"] = "AGENT",
            [pascal ? "Width" : "width"] = 175,
            [pascal ? "Settings" : "settings"] = settings,
        });

        Set(rule, "toBlockId", stepId);
        var rulePascal = IsPascal(rule);
        rules.Add(rulePascal
            ? new JsonObject { ["Id"] = newRuleId, ["FromBlockId"] = stepId, ["ToBlockId"] = targetId, ["ProceedAction"] = "Continue" }
            : Rule(newRuleId, stepId, targetId, "Continue"));

        var notes = new List<string>
        {
            agent.Outcomes.Count > 0
                ? $"Every outcome of the agent continues to {targetName}. Change the routes in the agent step if some outcomes should go elsewhere."
                : $"The agent has no decision field, so every finished run continues to {targetName}.",
        };
        if (unmapped.Count > 0)
            notes.Add("Some inputs of the agent have no source yet. Choose them in the agent step before you publish.");
        if (formId != null && mapping.Count == 0 && agent.OutputFields.Count > 0)
            notes.Add("No field of the workflow's form matches the agent's output. Choose where the result goes in the agent step.");

        return new AgentUseAttachResult
        {
            WorkflowJson = copy,
            StepId = stepId,
            StepName = stepName,
            RuleId = newRuleId,
            InsertedOnRuleId = Id(rule),
            ContinuesToStepName = targetName,
            Inputs = inputs,
            UnmappedInputs = unmapped,
            Outputs = outputs,
            Notes = notes,
        };
    }

    private static bool IsDecorative(string? type) =>
        type?.Trim().ToUpperInvariant() is "DIVIDER" or "HEADING" or "LABEL" or "PARAGRAPH" or "IMAGE" or "BUTTON" or "FILE_UPLOAD" or "TABLE";

    private static IReadOnlyList<AgentUseRuleChoice> Choices(IEnumerable<JsonObject> rules, JsonArray blocks) =>
        rules.Select(r =>
        {
            var to = RuleTo(r) ?? string.Empty;
            var target = Objects(blocks).FirstOrDefault(b => SameId(Id(b), to));
            return new AgentUseRuleChoice(Id(r) ?? string.Empty, RuleAction(r), to, target != null ? StepName(target) : to);
        }).ToList();

    private static AgentUseAttachResult Refused(string path, string message, IReadOnlyList<AgentUseRuleChoice>? choices = null) =>
        new() { Issues = new[] { new AgentUseIssue(path, message) }, RuleChoices = choices ?? Array.Empty<AgentUseRuleChoice>() };

    // ------------------------------------------------------------------------------------------------ where used

    /// <summary>Agent steps of one workflow that run <paramref name="slug"/> (shared) or this workflow's own copy of it.</summary>
    public static IReadOnlyList<AgentUseWhereUsedRow> WhereUsed(Guid workflowId, string workflowName, bool live, string? workflowJson, string slug)
    {
        if (string.IsNullOrWhiteSpace(workflowJson))
            return Array.Empty<AgentUseWhereUsedRow>();
        var copySlug = CopySlug(slug, workflowId);
        var nodes = WorkflowAgentNodeJson.ReadAll(workflowJson);
        if (nodes.Count == 0)
            return Array.Empty<AgentUseWhereUsedRow>();

        JsonNode? root;
        try
        {
            root = JsonNode.Parse(workflowJson);
        }
        catch (JsonException)
        {
            return Array.Empty<AgentUseWhereUsedRow>();
        }

        var names = Objects(Blocks(root)).Where(b => Id(b) != null)
            .GroupBy(b => Id(b)!, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => StepName(g.First()), StringComparer.OrdinalIgnoreCase);
        var rows = new List<AgentUseWhereUsedRow>();
        foreach (var (stepId, node) in nodes)
        {
            var shared = string.Equals(node.AgentSlug, slug, StringComparison.OrdinalIgnoreCase);
            var own = !shared && string.Equals(node.AgentSlug, copySlug, StringComparison.OrdinalIgnoreCase);
            if (!shared && !own)
                continue;
            var policy = string.Equals(node.VersionPolicy, AgentVersionPolicies.Pinned, StringComparison.OrdinalIgnoreCase) ? AgentVersionPolicies.Pinned : AgentVersionPolicies.Latest;
            rows.Add(new AgentUseWhereUsedRow(
                workflowId, workflowName, live, stepId, names.TryGetValue(stepId, out var n) ? n : null,
                policy, policy == AgentVersionPolicies.Pinned ? node.PinnedVersion : null,
                shared ? "shared" : "own_copy", shared ? null : node.AgentSlug));
        }

        return rows;
    }
}

/// <summary>Fields and tables of a stored form definition (the web's <c>extractFormControls</c>): panels and secondary panels, no decorative items.</summary>
public static class AgentUseFormControls
{
    private static readonly HashSet<string> Decorative = new(StringComparer.OrdinalIgnoreCase) { "DIVIDER", "HEADING", "LABEL", "PARAGRAPH", "IMAGE", "BUTTON" };

    public static IReadOnlyList<AgentUseFormControl> Extract(JsonNode? form)
    {
        if (form is JsonValue value && value.TryGetValue<string>(out var text))
        {
            try
            {
                form = JsonNode.Parse(text);
            }
            catch (JsonException)
            {
                return Array.Empty<AgentUseFormControl>();
            }
        }

        var obj = form as JsonObject;
        if (AgentUseJson.Get(obj, "formJson") is { } inner)
            return Extract(inner);

        var controls = new List<AgentUseFormControl>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var panels = AgentUseJson.Objects(AgentUseJson.Get(obj, "panels") as JsonArray)
            .Concat(AgentUseJson.Objects(AgentUseJson.Get(obj, "secondaryPanels") as JsonArray));
        foreach (var panel in panels)
        {
            foreach (var field in AgentUseJson.Objects(AgentUseJson.Get(panel, "fields") as JsonArray))
            {
                var id = AgentUseJson.Str(field, "id");
                var type = (AgentUseJson.Str(field, "type") ?? "SHORT_TEXT").Trim().ToUpperInvariant();
                if (string.IsNullOrWhiteSpace(id) || Decorative.Contains(type) || !seen.Add(id))
                    continue;
                var label = AgentUseJson.Str(field, "label") is { Length: > 0 } l ? l.Trim() : AgentUseJson.Str(field, "name")?.Trim() ?? id;
                IReadOnlyList<string>? columns = null;
                if (type == "TABLE")
                {
                    var specific = AgentUseJson.Get(AgentUseJson.Get(field, "settings") as JsonObject, "specific") as JsonObject;
                    columns = AgentUseJson.Objects(AgentUseJson.Get(specific, "tableColumns") as JsonArray)
                        .Select(c => AgentUseJson.Str(c, "id") ?? AgentUseJson.Str(c, "name"))
                        .Where(c => !string.IsNullOrWhiteSpace(c))
                        .Select(c => c!)
                        .ToList();
                }

                controls.Add(new AgentUseFormControl(id, label, type, columns));
            }
        }

        return controls;
    }
}
