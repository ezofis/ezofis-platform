using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace SaaSApp.Workflow.Application.Forms.Design;

/// <summary>Field-level form design (contracts/forms/design-api.md, MCP design 9.2).</summary>
public sealed record FormDesignIssue(
    [property: JsonPropertyName("code")] string Code,
    [property: JsonPropertyName("text")] string Text,
    [property: JsonPropertyName("field_id")] string? FieldId = null,
    [property: JsonPropertyName("severity")] string Severity = FormDesignIssue.Error)
{
    public const string Error = "error";
    public const string Warning = "warning";
}

/// <summary>One place outside the form definition that uses a field. Kind: workflow, agent_mapping, report, rule, formula.</summary>
public sealed record FormFieldUse(
    [property: JsonPropertyName("kind")] string Kind,
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name);

/// <summary>A refused design operation: HTTP status, error code, plain message and extra answer fields.</summary>
public sealed class FormDesignException(int status, string code, string message, JsonObject? extra = null) : Exception(message)
{
    public int Status { get; } = status;
    public string Code { get; } = code;
    public JsonObject? Extra { get; } = extra;

    public static FormDesignException Invalid(string message) => new(422, "invalid", message);
    public static FormDesignException NotFound(string what) => new(404, "not_found", $"{what} not found.");
}

public sealed class FormFieldSettingsInput
{
    [JsonPropertyName("placeholder")] public string? Placeholder { get; set; }
    [JsonPropertyName("help")] public string? Help { get; set; }
    /// <summary>full or half.</summary>
    [JsonPropertyName("width")] public string? Width { get; set; }
    [JsonPropertyName("read_only")] public bool? ReadOnly { get; set; }
    [JsonPropertyName("hidden")] public bool? Hidden { get; set; }
    [JsonPropertyName("default")] public string? Default { get; set; }
    [JsonPropertyName("options")] public List<string>? Options { get; set; }
    [JsonPropertyName("lookup")] public FormLookupInput? Lookup { get; set; }
    /// <summary>For calculated fields, e.g. <c>{Quantity} * {Unit price}</c>.</summary>
    [JsonPropertyName("formula")] public string? Formula { get; set; }
    [JsonPropertyName("min")] public decimal? Min { get; set; }
    [JsonPropertyName("max")] public decimal? Max { get; set; }
    [JsonPropertyName("pattern")] public string? Pattern { get; set; }
    /// <summary>For tables.</summary>
    [JsonPropertyName("columns")] public List<FormColumnInput>? Columns { get; set; }
    /// <summary>For paragraphs.</summary>
    [JsonPropertyName("text")] public string? Text { get; set; }
}

public sealed record FormLookupInput(
    [property: JsonPropertyName("form_id")] string? FormId,
    [property: JsonPropertyName("column")] string? Column);

public sealed record FormColumnInput(
    [property: JsonPropertyName("label")] string? Label,
    [property: JsonPropertyName("type")] string? Type,
    [property: JsonPropertyName("options")] List<string>? Options = null);

public sealed record FormRuleCondition(
    [property: JsonPropertyName("field")] string? Field,
    [property: JsonPropertyName("op")] string? Op,
    [property: JsonPropertyName("value")] string? Value = null);

/// <summary>What happens: show, hide, require, enable or disable one field or one panel.</summary>
public sealed record FormRuleEffect(
    [property: JsonPropertyName("action")] string? Action,
    [property: JsonPropertyName("field")] string? Field = null,
    [property: JsonPropertyName("panel")] string? Panel = null);

/// <summary>"When any of these is true, do these." Conditions are alternatives (OR), as the form builder evaluates them.</summary>
public sealed record FormRule(
    [property: JsonPropertyName("when")] List<FormRuleCondition>? When,
    [property: JsonPropertyName("then")] List<FormRuleEffect>? Then,
    [property: JsonPropertyName("match")] string? Match = null);

/// <summary>One design operation; also an item of <c>validate</c>'s <c>changes</c>.</summary>
public sealed class FormDesignChange
{
    /// <summary>panel_add, field_add, field_update, field_remove, field_move or rules_set.</summary>
    [JsonPropertyName("op")] public string? Op { get; set; }
    [JsonPropertyName("title")] public string? Title { get; set; }
    [JsonPropertyName("after_panel_id")] public string? AfterPanelId { get; set; }
    [JsonPropertyName("type")] public string? Type { get; set; }
    [JsonPropertyName("label")] public string? Label { get; set; }
    [JsonPropertyName("panel_id")] public string? PanelId { get; set; }
    [JsonPropertyName("field_id")] public string? FieldId { get; set; }
    [JsonPropertyName("after_field_id")] public string? AfterFieldId { get; set; }
    [JsonPropertyName("required")] public bool? Required { get; set; }
    [JsonPropertyName("settings")] public FormFieldSettingsInput? Settings { get; set; }
    [JsonPropertyName("force_rename")] public bool? ForceRename { get; set; }
    [JsonPropertyName("rules")] public List<FormRule>? Rules { get; set; }
}

public sealed record FormDesignCreateRequest(
    [property: JsonPropertyName("name")] string? Name,
    [property: JsonPropertyName("description")] string? Description = null,
    [property: JsonPropertyName("kind")] string? Kind = null);

public sealed record FormDesignValidateRequest([property: JsonPropertyName("changes")] List<FormDesignChange>? Changes = null);

public sealed record FormDesignPreviewRequest([property: JsonPropertyName("values")] Dictionary<string, System.Text.Json.JsonElement>? Values = null);
