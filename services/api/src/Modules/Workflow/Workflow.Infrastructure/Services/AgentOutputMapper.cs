using System.Text;
using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Agent Builder P2-C. Applies a node's <c>form.mapping</c> to an accepted run output and writes it through the existing form paths
/// (first run: values are returned for MoveToNextStepCommand; rerun: written via IWorkflowApAgentMoveNextService.ApplyFormDataToEzfbAsync
/// without moving the step). Never edits FtlAgentPipelineService; the FTL pieces it needs are copy-adapted into
/// <see cref="AgentFormWriter"/> and <see cref="AgentMapperCore"/>.
/// </summary>
public sealed class AgentOutputMapper : IAgentOutputMapper
{
    private readonly IAgentFormStore _store;
    private readonly IAgentNumberSeries? _numberSeries;

    public AgentOutputMapper(IAgentFormStore store, IAgentNumberSeries? numberSeries = null)
    {
        _store = store;
        _numberSeries = numberSeries;
    }

    public async Task<AgentMapResult> BuildAsync(AgentMapRequest request, CancellationToken cancellationToken = default)
    {
        var (mapped, existing) = await MapWithExistingAsync(request, cancellationToken);
        return new AgentMapResult
        {
            FormDataFields = mapped.FormData,
            FormLineItemsJson = mapped.LineItemsJson,
            // Same idea as FtlAgentPipelineService's MergeQuoteFormData: the move keeps what earlier steps wrote on the ticket.
            MailboxFormDataJson = mapped.FormData.Count == 0 && string.IsNullOrWhiteSpace(mapped.LineItemsJson)
                ? null
                : MoveToNextStepFormDataComposer.FromParsedFields(
                    AgentFormText.OverlayFormData(existing, mapped.FormData), mapped.LineItemsJson),
            SkippedProtected = mapped.SkippedProtected,
            Warnings = mapped.Warnings,
        };
    }

    public async Task<AgentMapWriteResult> WriteAsync(AgentMapRequest request, CancellationToken cancellationToken = default)
    {
        var form = request.Settings.Form;
        var mapped = await MapAsync(request, cancellationToken);
        if (form is null || string.IsNullOrWhiteSpace(form.FormId) || mapped.FormData.Count == 0)
            return new AgentMapWriteResult([], mapped.SkippedProtected, mapped.Warnings);

        var target = await _store.ResolveTargetAsync(request.WorkflowId, request.InstanceId, form.FormId, cancellationToken);
        if (target is null)
        {
            var warnings = mapped.Warnings.Append(new AgentMapWarning("form", "The ticket has no form entry to write to.")).ToList();
            return new AgentMapWriteResult([], mapped.SkippedProtected, warnings);
        }

        await _store.WriteAsync(
            new AgentFormWriteRequest(request.WorkflowId, request.InstanceId, target.FormId, target.FormEntryId, mapped.FormData, mapped.Tables, mapped.LineItemsJson),
            cancellationToken);
        return new AgentMapWriteResult(mapped.FormData.Keys.ToList(), mapped.SkippedProtected, mapped.Warnings);
    }

    public async Task<AgentMappingSuggestion> SuggestAsync(string formId, JsonElement outputSchema, CancellationToken cancellationToken = default)
    {
        var controls = await _store.LoadControlsAsync(formId, cancellationToken);
        return AgentMappingSuggest.Suggest(controls, outputSchema);
    }

    public async Task<IReadOnlyList<AgentMappingIssue>> ValidateAsync(AgentNodeSettings settings, JsonElement outputSchema, CancellationToken cancellationToken = default)
    {
        var form = settings.Form;
        if (form is null || string.IsNullOrWhiteSpace(form.FormId))
            return [];
        var controls = await _store.LoadControlsAsync(form.FormId, cancellationToken);
        return AgentMappingSuggest.Validate(settings, controls, outputSchema);
    }

    private async Task<AgentMappedForm> MapAsync(AgentMapRequest request, CancellationToken cancellationToken) =>
        (await MapWithExistingAsync(request, cancellationToken)).Mapped;

    /// <summary>The mapped values plus the ticket's current form data (mailbox JSON, jsonId keys) they were mapped against.</summary>
    private async Task<(AgentMappedForm Mapped, string? Existing)> MapWithExistingAsync(AgentMapRequest request, CancellationToken cancellationToken)
    {
        var form = request.Settings.Form;
        if (form is null || string.IsNullOrWhiteSpace(form.FormId))
            return (AgentMapperCore.Empty, null);

        var controls = await _store.LoadControlsAsync(form.FormId, cancellationToken);
        var existing = await _store.LoadExistingFormDataAsync(request.WorkflowId, request.InstanceId, cancellationToken);
        var mapped = AgentMapperCore.Map(form, request.Output, controls, AgentFormText.NonEmptyFormKeys(existing), request.IsRerun);

        // Number series: allocated once per (run, field). A rerun never takes a second number while the field still holds one.
        var series = form.NumberSeries;
        if (series is null)
            return (mapped, existing);

        var existingData = AgentFormText.ParseFormData(existing);
        var seriesControl = AgentMapperCore.FindControl(controls, series.ControlJsonId);
        if (seriesControl is null)
        {
            return (mapped with
            {
                Warnings = mapped.Warnings.Append(new AgentMapWarning(series.ControlJsonId, AgentMapCodes.Tag(AgentMapCodes.UnknownControl, $"Number series control '{series.ControlJsonId}' is not on the form."))).ToList(),
            }, existing);
        }

        var data = mapped.FormData.ToDictionary(p => p.Key, p => p.Value, StringComparer.OrdinalIgnoreCase);
        var warnings = mapped.Warnings.ToList();
        existingData.TryGetValue(seriesControl.JsonId, out var heldNumber);
        var number = AgentFormText.IsEmptyFormValue(heldNumber) ? null : heldNumber!.Trim();
        if (number is null && _numberSeries is not null
            && !string.IsNullOrWhiteSpace(series.Name) && !string.IsNullOrWhiteSpace(series.ControlJsonId))
        {
            number = await _numberSeries.AllocateAsync(series.Name, request.RunId, seriesControl.JsonId, null, cancellationToken);
            data[seriesControl.JsonId] = number;
        }

        // Derived numbers (e.g. Quote 2/3: "<number>-Q2") follow the series number, which is the one on the ticket or the one just allocated,
        // so a rerun neither burns a number nor lets the derived ones drift. A condition that is not met leaves the control alone.
        if (number is not null && series.Derived is { Count: > 0 })
        {
            var protectedIds = new HashSet<string>(form.ProtectedFields ?? [], StringComparer.OrdinalIgnoreCase);
            foreach (var derived in series.Derived)
            {
                var control = AgentMapperCore.FindControl(controls, derived.ControlJsonId);
                if (control is null)
                {
                    warnings.Add(new AgentMapWarning(derived.ControlJsonId, AgentMapCodes.Tag(AgentMapCodes.UnknownControl, $"Derived number control '{derived.ControlJsonId}' is not on the form.")));
                    continue;
                }

                if (!AgentMapperCore.WhenMet(request.Output, derived.WhenPath, derived.WhenEquals))
                    continue;
                if (protectedIds.Contains(control.JsonId) && existingData.TryGetValue(control.JsonId, out var held) && !AgentFormText.IsEmptyFormValue(held))
                    continue;
                data[control.JsonId] = $"{number}-{derived.Suffix.Trim()}";
            }
        }

        mapped = mapped with { FormData = data, Warnings = warnings };
        return (mapped, existing);
    }
}

/// <summary>Pure mapping of an output to jsonId -> value. Adapted from FtlAgentPipelineService (RemapFieldsToJsonIdsAsync, AddMappedControl, FormatQualifierTable, RemapTableKeysToControlNames, KeepAddedFields).</summary>
internal static class AgentMapperCore
{
    public static readonly AgentMappedForm Empty = new(
        new Dictionary<string, string>(), [], null, [], []);

    /// <summary>Adapted from FtlAgentPipelineService.ResolveQualifierControl: jsonId, then control name, then normalised label.</summary>
    public static AgentFormControl? FindControl(IReadOnlyList<AgentFormControl> controls, string? reference)
    {
        if (string.IsNullOrWhiteSpace(reference))
            return null;
        var top = AgentFormText.TopLevel(controls);
        return top.FirstOrDefault(c => string.Equals(c.JsonId, reference, StringComparison.OrdinalIgnoreCase))
            ?? top.FirstOrDefault(c => !string.IsNullOrWhiteSpace(c.Name) && string.Equals(c.Name, reference, StringComparison.OrdinalIgnoreCase))
            ?? top.FirstOrDefault(c => AgentFormText.Normalize(c.Label) == AgentFormText.Normalize(reference));
    }

    /// <summary>True when <paramref name="path"/> resolves to <paramref name="equals"/> (case-insensitive), or to any non-empty value when <paramref name="equals"/> is null.</summary>
    public static bool WhenMet(JsonElement output, string? path, string? equals)
    {
        if (!AgentOutputPath.TryGet(output, path, out var value))
            return false;
        var text = AgentFormText.ToText(value);
        if (text is null)
            return false;
        return equals is null || string.Equals(text.Trim(), equals.Trim(), StringComparison.OrdinalIgnoreCase);
    }

    public static AgentMappedForm Map(
        AgentNodeForm form,
        JsonElement output,
        IReadOnlyList<AgentFormControl> controls,
        IReadOnlySet<string> existingNonEmpty,
        bool isRerun)
    {
        var data = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var tables = new List<AgentMappedTable>();
        var skipped = new List<string>();
        var warnings = new List<AgentMapWarning>();
        var protectedIds = new HashSet<string>(form.ProtectedFields ?? [], StringComparer.OrdinalIgnoreCase);
        var skipCalculated = form.SkipCalculated ?? true;
        string? lineItemsJson = null;

        foreach (var entry in form.Mapping)
        {
            var control = FindControl(controls, entry.ControlJsonId);
            if (control is null)
            {
                warnings.Add(new AgentMapWarning(entry.Path, AgentMapCodes.Tag(AgentMapCodes.UnknownControl, $"The form has no control '{entry.ControlJsonId}'.")));
                continue;
            }

            if (skipCalculated && AgentFormText.IsCalculated(control.Type))
                continue;

            if (!AgentOutputPath.TryGet(output, entry.Path, out var value) || value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
                continue;

            // Protected: a real value already on the ticket stays (reruns, and a user-filled value on the first run).
            if (protectedIds.Contains(control.JsonId) && existingNonEmpty.Contains(control.JsonId))
            {
                skipped.Add(control.JsonId);
                continue;
            }

            var isTable = AgentFormText.IsTable(control.Type);
            if (string.Equals(entry.Kind, "table", StringComparison.OrdinalIgnoreCase) && !isTable)
            {
                warnings.Add(new AgentMapWarning(entry.Path, AgentMapCodes.Tag(AgentMapCodes.TypeMismatch, $"'{control.Label}' is not a table control.")));
                continue;
            }

            if (isTable)
            {
                MapTable(entry, control, value, controls, isRerun, data, tables, warnings, ref lineItemsJson);
                continue;
            }

            var text = AgentFormText.ToText(value);
            if (text is null)
                continue;

            if (AgentFormText.IsSingleSelect(control.Type) && control.Options is { Count: > 0 })
            {
                var option = control.Options.FirstOrDefault(o => string.Equals(o.Trim(), text.Trim(), StringComparison.OrdinalIgnoreCase));
                if (option is null)
                {
                    // Never write an invalid option; the warning becomes a review item.
                    warnings.Add(new AgentMapWarning(entry.Path, AgentMapCodes.Tag(
                        AgentMapCodes.InvalidOption,
                        $"'{text}' is not an option of '{control.Label}' (allowed: {string.Join(", ", control.Options)}). Not written.")));
                    continue;
                }

                text = option.Trim();
            }

            data[control.JsonId] = text;
        }

        return new AgentMappedForm(data, tables, lineItemsJson, skipped, warnings);
    }

    private static void MapTable(
        AgentMappingEntry entry,
        AgentFormControl control,
        JsonElement value,
        IReadOnlyList<AgentFormControl> controls,
        bool isRerun,
        Dictionary<string, string> data,
        List<AgentMappedTable> tables,
        List<AgentMapWarning> warnings,
        ref string? lineItemsJson)
    {
        // Adapted from AddMappedControl: an object value is stored whole, exactly as received.
        if (value.ValueKind == JsonValueKind.Object)
        {
            var raw = value.GetRawText();
            data[control.JsonId] = raw;
            tables.Add(new AgentMappedTable(control.JsonId, control.Label, control.ColumnName, raw, raw));
            return;
        }

        if (value.ValueKind != JsonValueKind.Array)
        {
            var text = AgentFormText.ToText(value);
            if (text is null)
                return;
            value = JsonDocument.Parse(JsonSerializer.Serialize(new[] { text })).RootElement.Clone();
        }

        var children = AgentFormText.Children(controls, control);
        var json = FormatTable(value, entry, control, children, warnings);
        if (json is null)
        {
            // Agent-owned table: a rerun with no rows empties it; a first run leaves it alone.
            if (isRerun && value.GetArrayLength() == 0)
            {
                data[control.JsonId] = "[]";
                tables.Add(new AgentMappedTable(control.JsonId, control.Label, control.ColumnName, "[]", "[]"));
            }
            return;
        }

        var ezfb = RemapKeysToColumnNames(json, children) ?? json;
        data[control.JsonId] = json;
        tables.Add(new AgentMappedTable(control.JsonId, control.Label, control.ColumnName, json, ezfb));
        if (lineItemsJson is null && IsLineItemTable(control.Label))
            lineItemsJson = json;
    }

    /// <summary>Adapted from FtlAgentPipelineService.IsQuoteLineItemTable (generic: any "line item(s)" label).</summary>
    private static bool IsLineItemTable(string label)
    {
        var key = AgentFormText.Normalize(label);
        return key is "lineitem" or "lineitems";
    }

    /// <summary>
    /// Adapted from FtlAgentPipelineService.FormatQualifierTable. Column order is the wFormControl order of the table's children
    /// (parentId, then id), not the order of the mapping. Rows that are empty in every column are dropped.
    /// </summary>
    private static string? FormatTable(
        JsonElement rows,
        AgentMappingEntry entry,
        AgentFormControl table,
        IReadOnlyList<AgentFormControl> children,
        List<AgentMapWarning> warnings)
    {
        if (rows.ValueKind != JsonValueKind.Array || rows.GetArrayLength() == 0)
            return null;

        // A table without column controls keeps the agent rows as they are.
        if (children.Count == 0)
            return rows.EnumerateArray().Any(r => r.ValueKind == JsonValueKind.Object) ? rows.GetRawText() : null;

        // child jsonId -> source path in the row
        var sources = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (entry.Columns is { Count: > 0 })
        {
            foreach (var column in entry.Columns)
            {
                var child = children.FirstOrDefault(c => string.Equals(c.JsonId, column.ColumnJsonId, StringComparison.OrdinalIgnoreCase))
                    ?? children.FirstOrDefault(c => AgentFormText.Normalize(c.Label) == AgentFormText.Normalize(column.ColumnJsonId));
                if (child is null)
                {
                    warnings.Add(new AgentMapWarning($"{entry.Path}.{column.Path}", AgentMapCodes.Tag(AgentMapCodes.UnknownColumn, $"'{table.Label}' has no column '{column.ColumnJsonId}'.")));
                    continue;
                }

                sources[child.JsonId] = column.Path;
            }
        }

        using var stream = new MemoryStream();
        var wrote = false;
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartArray();
            var rowNo = 0;
            foreach (var row in rows.EnumerateArray())
            {
                rowNo++;
                var cells = new List<(string Key, string Value)>();
                if (row.ValueKind == JsonValueKind.String)
                {
                    // Plain text rows go into the table's first column (as FTL does for Compare).
                    var text = row.GetString();
                    if (string.IsNullOrWhiteSpace(text))
                        continue;
                    foreach (var (child, i) in children.Select((c, i) => (c, i)))
                        cells.Add((child.JsonId, i == 0 ? GuardCell(child, text, $"{entry.Path}[{rowNo - 1}]", rowNo, warnings) ?? string.Empty : string.Empty));
                }
                else if (row.ValueKind == JsonValueKind.Object)
                {
                    foreach (var child in children)
                    {
                        string? cell = null;
                        if (sources.TryGetValue(child.JsonId, out var path))
                        {
                            if (AgentOutputPath.TryGet(row, path, out var v))
                                cell = AgentFormText.ToText(v);
                        }
                        else if (entry.Columns is not { Count: > 0 })
                        {
                            cell = ReadCellByName(row, child);
                        }

                        var at = sources.TryGetValue(child.JsonId, out var srcPath) ? srcPath : child.JsonId;
                        cells.Add((child.JsonId, GuardCell(child, cell, $"{entry.Path}[{rowNo - 1}].{at}", rowNo, warnings) ?? string.Empty));
                    }
                }
                else
                {
                    continue;
                }

                if (cells.All(c => string.IsNullOrWhiteSpace(c.Value)))
                    continue;

                writer.WriteStartObject();
                foreach (var (key, cell) in cells)
                {
                    writer.WritePropertyName(key);
                    writer.WriteStringValue(cell);
                }

                writer.WriteEndObject();
                wrote = true;
            }

            writer.WriteEndArray();
        }

        return wrote ? Encoding.UTF8.GetString(stream.ToArray()) : null;
    }

    /// <summary>
    /// Single-select guard for table cells (the same rule as top-level fields): a value that is not one of the column's options is never written;
    /// the cell stays empty and a warning names row, column and value. The option is written in the form's own spelling.
    /// </summary>
    private static string? GuardCell(AgentFormControl column, string? text, string path, int rowNo, List<AgentMapWarning> warnings)
    {
        if (text is null || !AgentFormText.IsSingleSelect(column.Type) || column.Options is not { Count: > 0 })
            return text;

        var option = column.Options.FirstOrDefault(o => string.Equals(o.Trim(), text.Trim(), StringComparison.OrdinalIgnoreCase));
        if (option is not null)
            return option.Trim();

        var shown = column.Options.Count <= 10
            ? string.Join(", ", column.Options)
            : string.Join(", ", column.Options.Take(10)) + $", ... ({column.Options.Count} options)";
        warnings.Add(new AgentMapWarning(path, AgentMapCodes.Tag(
            AgentMapCodes.InvalidOption,
            $"Row {rowNo}, column '{column.Label}': '{text}' is not an option (allowed: {shown}). Left empty.")));
        return null;
    }

    /// <summary>Auto mode: a row property whose normalised name equals the column's jsonId, name or label.</summary>
    private static string? ReadCellByName(JsonElement row, AgentFormControl child)
    {
        var wanted = new HashSet<string> { AgentFormText.Normalize(child.JsonId), AgentFormText.Normalize(child.Label), AgentFormText.Normalize(child.Name) };
        wanted.Remove(string.Empty);
        foreach (var prop in row.EnumerateObject())
        {
            if (wanted.Contains(AgentFormText.Normalize(prop.Name)))
                return AgentFormText.ToText(prop.Value);
        }

        return null;
    }

    /// <summary>Adapted from FtlAgentPipelineService.RemapTableKeysToControlNames: ezfb tables bind by column name, the inbox by jsonId.</summary>
    internal static string? RemapKeysToColumnNames(string tableJson, IReadOnlyList<AgentFormControl> children)
    {
        if (children.Count == 0)
            return tableJson;
        var names = children.ToDictionary(c => c.JsonId, AgentFormText.ColumnDisplayName, StringComparer.OrdinalIgnoreCase);
        try
        {
            using var doc = JsonDocument.Parse(tableJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Array)
                return tableJson;
            using var stream = new MemoryStream();
            using (var writer = new Utf8JsonWriter(stream))
            {
                writer.WriteStartArray();
                foreach (var row in doc.RootElement.EnumerateArray())
                {
                    if (row.ValueKind != JsonValueKind.Object)
                    {
                        row.WriteTo(writer);
                        continue;
                    }

                    writer.WriteStartObject();
                    foreach (var prop in row.EnumerateObject())
                    {
                        writer.WritePropertyName(names.TryGetValue(prop.Name, out var name) ? name : prop.Name);
                        prop.Value.WriteTo(writer);
                    }

                    writer.WriteEndObject();
                }

                writer.WriteEndArray();
            }

            return Encoding.UTF8.GetString(stream.ToArray());
        }
        catch (JsonException)
        {
            return tableJson;
        }
    }
}
