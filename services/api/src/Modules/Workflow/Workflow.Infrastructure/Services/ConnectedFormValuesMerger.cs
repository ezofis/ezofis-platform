using System.Text.Json;
using System.Text.Json.Nodes;
using Npgsql;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Multi-form requests: the request list's <c>formData</c> holds only the first form. This adds the values
/// of the request's other filled forms (<c>workflow.instance_forms</c>), so the request title and preview
/// fields can come from any form. Values the row already has always win.
/// </summary>
internal static class ConnectedFormValuesMerger
{
    /// <summary>One filled connected form of a request.</summary>
    internal sealed record ConnectedFormValues(string FormId, string ValuesJson);

    /// <summary>Loads the filled connected forms of the given requests, in tab order. Empty when none.</summary>
    internal static async Task<Dictionary<string, List<ConnectedFormValues>>> LoadAsync(
        NpgsqlConnection connection,
        IReadOnlyCollection<Guid> instanceIds,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, List<ConnectedFormValues>>(StringComparer.OrdinalIgnoreCase);
        if (instanceIds.Count == 0)
            return result;

        const string sql = """
            SELECT instance_id::text, form_id, form_values::text
            FROM workflow.instance_forms
            WHERE instance_id = ANY(@ids) AND filled
            ORDER BY instance_id, sort_order
            """;
        try
        {
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("ids", instanceIds.ToArray());
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var instanceId = reader.GetString(0);
                if (!result.TryGetValue(instanceId, out var list))
                    result[instanceId] = list = [];
                list.Add(new ConnectedFormValues(reader.GetString(1), reader.GetString(2)));
            }
        }
        catch (PostgresException ex) when (ex.SqlState is PostgresErrorCodes.UndefinedTable or PostgresErrorCodes.InvalidSchemaName)
        {
            // No multi-form request in this tenant yet: the table is created on first use.
        }

        return result;
    }

    /// <summary>
    /// Adds each connected form's values to <paramref name="formData"/> where the row has no value for that
    /// key. The row's own form (<paramref name="ownFormId"/>) is skipped. Returns the input when nothing changes.
    /// </summary>
    internal static string? Merge(string? formData, string? ownFormId, IReadOnlyList<ConnectedFormValues> forms)
    {
        if (forms.Count == 0)
            return formData;

        JsonObject target;
        try
        {
            target = string.IsNullOrWhiteSpace(formData)
                ? new JsonObject()
                : JsonNode.Parse(formData) as JsonObject ?? new JsonObject();
        }
        catch (JsonException)
        {
            return formData;
        }

        var changed = false;
        foreach (var form in forms)
        {
            if (!string.IsNullOrWhiteSpace(ownFormId) && SameId(form.FormId, ownFormId))
                continue;
            JsonObject? values;
            try
            {
                values = JsonNode.Parse(form.ValuesJson) as JsonObject;
            }
            catch (JsonException)
            {
                continue;
            }
            if (values == null)
                continue;

            foreach (var (key, value) in values)
            {
                if (!HasValue(value) || HasValue(target[key]))
                    continue;
                target[key] = value?.DeepClone();
                changed = true;
            }
        }

        return changed ? target.ToJsonString() : formData;
    }

    private static bool HasValue(JsonNode? node) => node switch
    {
        null => false,
        JsonValue v when v.TryGetValue<string>(out var s) => !string.IsNullOrWhiteSpace(s),
        JsonArray a => a.Count > 0,
        _ => true,
    };

    private static bool SameId(string a, string b) =>
        string.Equals(a.Trim().Replace("-", ""), b.Trim().Replace("-", ""), StringComparison.OrdinalIgnoreCase);
}
