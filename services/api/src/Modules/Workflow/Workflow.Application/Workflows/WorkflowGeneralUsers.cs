using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// The workflow-wide people in the workflow JSON's main settings: <c>settings.general.superuser</c> and
/// <c>settings.general.coordinator</c>, each a list of tenant user ids. Superusers get every open request
/// in their inbox, at every stage, but only requests raised after they were made superuser
/// (<c>settings.general.superuserAssignedAt</c>, stamped by the API when the workflow is saved).
/// </summary>
public static class WorkflowGeneralUsers
{
    private const string SuperuserAssignedAt = "superuserAssignedAt";

    public static IReadOnlyList<Guid> ReadSuperusers(string? workflowJson) => Read(workflowJson, "superuser");

    /// <summary>
    /// Superusers with the time they were made superuser. One saved before stamping existed has no time
    /// of its own and gets <paramref name="fallbackAssignedAt"/> (the workflow's last save).
    /// </summary>
    public static IReadOnlyList<(Guid UserId, DateTimeOffset? AssignedAt)> ReadSuperusersWithAssignedAt(
        string? workflowJson,
        DateTimeOffset? fallbackAssignedAt = null)
    {
        var users = Read(workflowJson, "superuser");
        if (users.Count == 0)
            return Array.Empty<(Guid, DateTimeOffset?)>();

        var stamps = ReadAssignedAt(TryParseNode(workflowJson));
        return users
            .Select(id => (id, stamps.TryGetValue(id, out var at) ? at : fallbackAssignedAt))
            .ToList();
    }

    /// <summary>
    /// Adds <c>superuserAssignedAt</c> to the JSON being saved: a superuser keeps the time from the
    /// previous save, a new one gets <paramref name="now"/>, a removed one is dropped. A superuser from
    /// before stamping existed (in the previous JSON, no time) gets <paramref name="previousSavedAt"/>.
    /// Returns the JSON unchanged when it cannot be read.
    /// </summary>
    public static string StampSuperuserAssignedAt(
        string workflowJson,
        string? previousJson,
        DateTimeOffset now,
        DateTimeOffset? previousSavedAt = null)
    {
        var root = TryParseNode(workflowJson);
        if (root?["settings"] is not JsonObject settings)
            return workflowJson;
        var general = FindObject(settings, "general");
        if (general == null)
            return workflowJson;

        var oldKeys = general.Select(p => p.Key).Where(IsAssignedAtKey).ToList();
        var superusers = Read(workflowJson, "superuser");
        // Nothing to stamp or drop: keep the JSON exactly as sent.
        if (superusers.Count == 0 && oldKeys.Count == 0)
            return workflowJson;

        foreach (var key in oldKeys)
            general.Remove(key);

        if (superusers.Count > 0)
        {
            var previous = ReadAssignedAt(TryParseNode(previousJson));
            var previousUsers = Read(previousJson, "superuser");
            var stamps = new JsonObject();
            foreach (var userId in superusers)
            {
                var at = previous.TryGetValue(userId, out var kept)
                    ? kept
                    : previousUsers.Contains(userId) ? previousSavedAt ?? now : now;
                stamps[userId.ToString("D")] = at.UtcDateTime.ToString("O", CultureInfo.InvariantCulture);
            }

            general[SuperuserAssignedAt] = stamps;
        }

        return root.ToJsonString();
    }

    private static bool IsAssignedAtKey(string key) =>
        string.Equals(key, SuperuserAssignedAt, StringComparison.OrdinalIgnoreCase);

    private static Dictionary<Guid, DateTimeOffset> ReadAssignedAt(JsonNode? root)
    {
        var stamps = new Dictionary<Guid, DateTimeOffset>();
        if (root?["settings"] is not JsonObject settings
            || FindObject(settings, "general") is not JsonObject general)
            return stamps;

        var map = general.FirstOrDefault(p => IsAssignedAtKey(p.Key)).Value as JsonObject;
        if (map == null)
            return stamps;

        foreach (var (key, value) in map)
        {
            if (Guid.TryParse(key, out var userId)
                && value is JsonValue raw
                && raw.TryGetValue<string>(out var text)
                && DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var at))
                stamps[userId] = at;
        }

        return stamps;
    }

    private static JsonObject? FindObject(JsonObject parent, string name) =>
        parent.FirstOrDefault(p => string.Equals(p.Key, name, StringComparison.OrdinalIgnoreCase)).Value as JsonObject;

    private static JsonNode? TryParseNode(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return null;
        try
        {
            return JsonNode.Parse(json);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public static IReadOnlyList<Guid> ReadCoordinators(string? workflowJson) => Read(workflowJson, "coordinator");

    private static IReadOnlyList<Guid> Read(string? workflowJson, string name)
    {
        if (string.IsNullOrWhiteSpace(workflowJson))
            return Array.Empty<Guid>();

        try
        {
            using var document = JsonDocument.Parse(workflowJson);
            if (document.RootElement.ValueKind != JsonValueKind.Object
                || !TryGet(document.RootElement, "settings", out var settings)
                || settings.ValueKind != JsonValueKind.Object
                || !TryGet(settings, "general", out var general)
                || general.ValueKind != JsonValueKind.Object
                || !TryGet(general, name, out var list)
                || list.ValueKind != JsonValueKind.Array)
                return Array.Empty<Guid>();

            var users = new List<Guid>();
            foreach (var entry in list.EnumerateArray())
            {
                // Saved as user id strings; older JSON may hold objects with an id.
                var raw = entry.ValueKind switch
                {
                    JsonValueKind.String => entry.GetString(),
                    JsonValueKind.Object when TryGet(entry, "id", out var id) => id.ToString(),
                    _ => null,
                };
                if (Guid.TryParse(raw?.Trim(), out var userId) && userId != Guid.Empty && !users.Contains(userId))
                    users.Add(userId);
            }

            return users;
        }
        catch (JsonException)
        {
            return Array.Empty<Guid>();
        }
    }

    private static bool TryGet(JsonElement element, string name, out JsonElement value)
    {
        foreach (var property in element.EnumerateObject())
        {
            if (string.Equals(property.Name, name, StringComparison.OrdinalIgnoreCase))
            {
                value = property.Value;
                return true;
            }
        }

        value = default;
        return false;
    }
}
