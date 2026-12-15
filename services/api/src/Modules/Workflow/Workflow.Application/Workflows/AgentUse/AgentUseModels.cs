using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Application.Workflows.AgentUse;

// Agents module slice A2 (contracts/agent-builder/use-api.md): the records of "start a workflow with this agent", "add it to a workflow" and
// "where is it used". Pure data: the builder and the validator next to this file work on them without I/O.

/// <summary>What the Use-it routes need to know about the agent's live version (from the agents' version summary).</summary>
/// <param name="DeclaredFields">The definition's <c>inputs.fields</c> (dotted paths as declared).</param>
/// <param name="ReadsDocuments">The agent reads files (documents input or a document tool).</param>
/// <param name="Outcomes">Distinct routing outcomes of the version, in the definition's order; empty when it has no decision field.</param>
/// <param name="OutputFields">Top-level text, number and yes/no properties of the output schema.</param>
public sealed record AgentUseAgent(
    string Slug,
    string Name,
    int Version,
    IReadOnlyList<string> DeclaredFields,
    bool ReadsDocuments,
    IReadOnlyList<string> Outcomes,
    IReadOnlyList<AgentUseOutputField> OutputFields);

/// <summary>One top-level output property. <c>Kind</c> is <c>text</c>, <c>long_text</c>, <c>number</c> or <c>yes_no</c>.</summary>
public sealed record AgentUseOutputField(string Path, string Label, string Kind);

/// <summary>A refusal reason in plain words. <c>Path</c> says where (for example <c>steps.review</c> or <c>ruleId</c>).</summary>
public sealed record AgentUseIssue(string Path, string Message);

/// <summary>One agent input and where its value comes from (<c>form.&lt;control&gt;</c>, <c>ticket.*</c>, <c>attachments</c> or <c>steps.&lt;id&gt;</c>).</summary>
public sealed record AgentUseInput(string Input, string Source, string Label);

/// <summary>A declared input nothing was found for.</summary>
public sealed record AgentUseUnmappedInput(string Input, string Message);

/// <summary>One output path written to a form control.</summary>
public sealed record AgentUseOutput(string Path, string ControlJsonId, string Label);

/// <summary>A control of a form, as far as the checks need it: id, label, type and, for a table, its column ids.</summary>
public sealed record AgentUseFormControl(string Id, string Label, string Type, IReadOnlyList<string>? ColumnIds = null);

/// <summary>A step of a workflow as the answers show it. <c>Kind</c>: start, agent, review, end or step.</summary>
public sealed record AgentUseStep(string Id, string Kind, string Name);

/// <summary>A way out of a step (for the "say which one" answer of attach).</summary>
public sealed record AgentUseRuleChoice(string Id, string Action, string ToStepId, string ToStepName);

/// <summary>The start form of a new workflow: the designer JSON to create, what feeds the agent and what the agent fills.</summary>
public sealed record AgentUseStartForm(
    JsonObject FormJson,
    IReadOnlyList<AgentUseInput> Inputs,
    IReadOnlyList<AgentUseOutput> Outputs,
    IReadOnlyList<AgentUseFormControl> Controls,
    IReadOnlyDictionary<string, string> InputFieldSources,
    IReadOnlyList<AgentMappingEntry> OutputMapping);

/// <summary>A new workflow's designer JSON (the editor's format) and its steps.</summary>
public sealed record AgentUseNewWorkflow(JsonObject WorkflowJson, string AgentStepId, IReadOnlyList<AgentUseStep> Steps);

/// <summary>Where to put the agent step: after <c>AfterStepId</c>, on its way out <c>RuleId</c> (optional when the step has one).</summary>
public sealed record AgentUseAttachRequest(string AfterStepId, string? RuleId, string? StepName);

/// <summary>
/// What attach would save. <see cref="Issues"/> non-empty means nothing may be saved; <see cref="RuleChoices"/> is filled when the step has several
/// ways out and none was named. <see cref="StepNotFound"/> lets the route answer 404.
/// </summary>
public sealed record AgentUseAttachResult
{
    public JsonNode? WorkflowJson { get; init; }
    public string StepId { get; init; } = string.Empty;
    public string StepName { get; init; } = string.Empty;
    public string RuleId { get; init; } = string.Empty;
    public string? InsertedOnRuleId { get; init; }
    public string? ContinuesToStepName { get; init; }
    public IReadOnlyList<AgentUseInput> Inputs { get; init; } = Array.Empty<AgentUseInput>();
    public IReadOnlyList<AgentUseUnmappedInput> UnmappedInputs { get; init; } = Array.Empty<AgentUseUnmappedInput>();
    public IReadOnlyList<AgentUseOutput> Outputs { get; init; } = Array.Empty<AgentUseOutput>();
    public IReadOnlyList<string> Notes { get; init; } = Array.Empty<string>();
    public IReadOnlyList<AgentUseIssue> Issues { get; init; } = Array.Empty<AgentUseIssue>();
    public IReadOnlyList<AgentUseRuleChoice> RuleChoices { get; init; } = Array.Empty<AgentUseRuleChoice>();
    public bool StepNotFound { get; init; }
}

/// <summary>One agent step that runs the agent (or a workflow's own copy of it).</summary>
public sealed record AgentUseWhereUsedRow(
    Guid WorkflowId,
    string WorkflowName,
    bool WorkflowLive,
    string StepId,
    string? StepName,
    string VersionPolicy,
    int? PinnedVersion,
    string Scope,
    string? CopySlug,
    string? FormId = null);
