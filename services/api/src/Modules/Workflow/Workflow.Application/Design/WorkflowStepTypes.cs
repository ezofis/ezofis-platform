using System.Text.Json.Nodes;

namespace SaaSApp.Workflow.Application.Design;

/// <summary>The step types of the design API and what each accepts.</summary>
public static class WorkflowStepTypes
{
    public const string Start = "start";
    public const string Approval = "approval";
    public const string Condition = "condition";
    public const string Agent = "agent";
    public const string End = "end";

    public const string Satisfied = "SATISFIED";
    public const string NotSatisfied = "NOT SATISFIED";

    /// <summary>Operators of <c>WorkflowConditionEvaluator</c>.</summary>
    public static readonly string[] Operators =
    {
        "IS_EQUALS_TO", "IS_NOT_EQUALS_TO", "IS_GREATER_THAN", "IS_GREATER_THAN_OR_EQUALS_TO", "IS_LESSER_THAN",
        "IS_LESSER_THAN_OR_EQUALS_TO", "IS_ANY_OF", "CONTAINS", "NOT_CONTAINS", "STARTS_WITH", "ENDS_WITH",
        "IS_EMPTY", "IS_NOT_EMPTY", "DATE_RANGE",
    };

    /// <summary>The plain type of a stored block type.</summary>
    public static string Of(string blockType) => blockType.Trim().ToUpperInvariant() switch
    {
        "START" => Start,
        "INTERNAL_ACTOR" or "APPROVAL" => Approval,
        "CONDITION" or "RULES" => Condition,
        "AGENT" => Agent,
        "END" => End,
        var other => other.ToLowerInvariant(),
    };

    /// <summary>Which way out an operation uses when none is named.</summary>
    public static string[] MainWaysOut(string type) => type switch
    {
        Start => new[] { "Submit" },
        Approval => new[] { "Approve", "Submit", "Verify" },
        Condition => new[] { Satisfied },
        Agent => new[] { "Continue", "Review" },
        _ => new[] { "Submit", "Continue" },
    };

    public static JsonObject Catalogue()
    {
        static JsonObject Obj(JsonObject? properties = null) => new()
        {
            ["type"] = "object",
            ["properties"] = properties ?? new JsonObject(),
            ["additionalProperties"] = false,
        };
        static JsonObject Bool(string description) => new() { ["type"] = "boolean", ["description"] = description };
        static JsonArray Words(params string[] values) => new(values.Select(v => (JsonNode)v).ToArray());
        static JsonObject Entry(string type, string title, string what, JsonArray waysOut, JsonObject settings, bool assignable, bool addable) => new()
        {
            ["type"] = type,
            ["title"] = title,
            ["what_it_does"] = what,
            ["ways_out"] = waysOut,
            ["settings_schema"] = settings,
            ["assignable"] = assignable,
            ["addable"] = addable,
        };

        var rule = Obj(new JsonObject
        {
            ["field"] = new JsonObject { ["type"] = "string", ["description"] = "Id or label of a field of the workflow's form." },
            ["op"] = new JsonObject { ["type"] = "string", ["enum"] = Words(Operators) },
            ["value"] = new JsonObject { ["type"] = "string" },
            ["value_is_field"] = Bool("value names another field to compare with."),
        });
        rule["required"] = Words("field", "op");

        return new JsonObject
        {
            ["types"] = new JsonArray
            {
                Entry(Start, "Start", "Where a request begins. Every workflow has one; it is made with the workflow.", Words("Submit"), Obj(), true, false),
                Entry(Approval, "Person step", "A person or group acts on the request. Any one of them is enough.", Words("Approve", "Reject", "Submit", "Verify"),
                    Obj(new JsonObject
                    {
                        ["convert_attachments_to_pdf"] = Bool("When the step is done, attach PDF copies of the Word attachments."),
                        ["document_sign"] = Bool("The step's people sign an attachment before they act."),
                    }), true, true),
                Entry(Condition, "Condition", "Checks form values and routes the request, with nobody acting.", Words(Satisfied, NotSatisfied),
                    Obj(new JsonObject
                    {
                        ["match"] = new JsonObject { ["type"] = "string", ["enum"] = Words("all", "any") },
                        ["rules"] = new JsonObject { ["type"] = "array", ["items"] = rule },
                    }), false, true),
                Entry(Agent, "Agent", "A published AI agent works on the request. Add it with agent_use_attach; connect its ways out here.", Words("Continue"), Obj(), false, false),
                Entry(End, "End", "The request is finished.", new JsonArray(), Obj(), false, true),
            },
            ["note"] = "Other step types made in the workflow editor can be renamed, moved, removed and connected, but not added or reconfigured here.",
        };
    }
}
