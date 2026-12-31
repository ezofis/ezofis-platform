using System.Text.Json;

namespace SaaSApp.Workflow.Application.Connectors;

/// <summary>
/// A mailbox a user connected for themselves. Its connector is marked in ConfigJson and only its owner can see or
/// use it; the workflow's start step says who may connect one.
/// </summary>
public static class UserMailbox
{
    /// <summary>The OAuth "purpose" of a sign-in for one's own mailbox.</summary>
    public const string Purpose = "UserMailbox";

    public const string PrivateProperty = "privateToOwner";

    public static bool IsPrivate(string? configJson)
    {
        using var doc = Parse(configJson);
        return doc?.RootElement.ValueKind == JsonValueKind.Object
            && doc.RootElement.TryGetProperty(PrivateProperty, out var value)
            && value.ValueKind == JsonValueKind.True;
    }

    /// <summary>
    /// Whether the start step lets this user connect their own mailbox: <c>mailboxAccess</c> "all", or "selected"
    /// with the user in the step's <c>users</c> (the one list shared with uploading). Anything else means no one.
    /// </summary>
    public static bool Allows(string? workflowJson, Guid userId)
    {
        using var doc = Parse(workflowJson);
        if (userId == Guid.Empty
            || doc?.RootElement.ValueKind != JsonValueKind.Object
            || !doc.RootElement.TryGetProperty("blocks", out var blocks)
            || blocks.ValueKind != JsonValueKind.Array)
        {
            return false;
        }

        foreach (var block in blocks.EnumerateArray())
        {
            if (block.ValueKind != JsonValueKind.Object
                || !block.TryGetProperty("type", out var type)
                || !string.Equals(type.ToString(), "START", StringComparison.OrdinalIgnoreCase)
                || !block.TryGetProperty("settings", out var settings)
                || settings.ValueKind != JsonValueKind.Object
                || !settings.TryGetProperty("mailboxAccess", out var access))
            {
                continue;
            }

            if (access.ToString() == "all")
                return true;
            if (access.ToString() != "selected"
                || !settings.TryGetProperty("users", out var users)
                || users.ValueKind != JsonValueKind.Array)
            {
                continue;
            }

            foreach (var user in users.EnumerateArray())
            {
                // Saved as plain ids by the builder; { id, name } is accepted too.
                var id = user.ValueKind == JsonValueKind.Object && user.TryGetProperty("id", out var value)
                    ? value.ToString()
                    : user.ToString();
                if (Guid.TryParse(id, out var parsed) && parsed == userId)
                    return true;
            }
        }

        return false;
    }

    private static JsonDocument? Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return null;
        try
        {
            return JsonDocument.Parse(json);
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
