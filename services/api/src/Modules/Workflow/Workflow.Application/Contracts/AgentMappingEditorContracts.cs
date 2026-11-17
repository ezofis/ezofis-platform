using System.Text.Json;

namespace SaaSApp.Workflow.Application.Contracts;

// Agent Builder P4-5. Form binding and mapping editor: the form's fields derived as an output schema, and a dry run of the mapper.
// Generic: nothing here names a customer or a form.

/// <summary>One column of a table control.</summary>
public sealed record AgentFormSchemaColumn(
    string ColumnJsonId,
    string Label,
    string Type,
    /// <summary>text | number | date | choice | multi_choice | yes_no | file | other</summary>
    string ValueType,
    bool Computed,
    IReadOnlyList<string>? Options,
    /// <summary>list (choices typed in the form) | external (the form fetches them, e.g. a catalog or API) | none</summary>
    string OptionsSource);

/// <summary>One control of the form as the agent's output would have to supply it.</summary>
public sealed record AgentFormSchemaField(
    string ControlJsonId,
    string Label,
    string Type,
    string ValueType,
    /// <summary>field | table</summary>
    string Kind,
    bool Required,
    /// <summary>A calculated control: the form fills it, the agent never writes it.</summary>
    bool Computed,
    IReadOnlyList<string>? Options,
    string OptionsSource,
    IReadOnlyList<AgentFormSchemaColumn>? Columns);

/// <summary>An output the agent produces that is not a form control (confidence, insight...). It can be written to a text control if the person wants.</summary>
public sealed record AgentOnlyField(string Path, string Label, string ValueType, string Description);

public sealed record AgentFormSchema(
    string FormId,
    IReadOnlyList<AgentFormSchemaField> Fields,
    IReadOnlyList<AgentOnlyField> AgentFields,
    /// <summary>The same fields as a JSON schema (type, enum, x-computed) for tools that want one.</summary>
    JsonElement JsonSchema);

public sealed record AgentMappingPreviewRequest
{
    public AgentNodeSettings Settings { get; init; } = new();
    /// <summary>The run's output (or, for a run that went to review, its rejected output).</summary>
    public JsonElement Output { get; init; }
}

/// <summary>What would happen to one control. <c>Status</c>: written | kept_protected | calculated | no_value | not_written | unknown_control.</summary>
public sealed record AgentMappingPreviewRow(
    string Path,
    string ControlJsonId,
    string Label,
    string Kind,
    string Status,
    string? Value,
    string? Warning,
    string? Note,
    IReadOnlyList<string>? Columns,
    IReadOnlyList<IReadOnlyList<string>>? Rows);

public sealed record AgentMappingPreview(
    IReadOnlyList<AgentMappingPreviewRow> Rows,
    IReadOnlyList<AgentMapWarning> Warnings);

public interface IAgentMappingEditor
{
    Task<AgentFormSchema> DeriveFormSchemaAsync(string formId, CancellationToken cancellationToken = default);

    /// <summary>Dry run: the values the mapper would write for this output. Writes nothing and takes no number from a number series.</summary>
    Task<AgentMappingPreview> PreviewAsync(AgentMappingPreviewRequest request, CancellationToken cancellationToken = default);
}
