using System.Text.Json;
using System.Text.Json.Nodes;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Secret fields inside dbo."connector"."ConfigJson" (for example a GCP service-account key). Only these fields
/// are encrypted — the rest of ConfigJson stays plain, because other readers (the Python SFTP agent) read it
/// directly. API responses show secrets masked; an update that sends the mask back keeps the stored value.
/// </summary>
public static class ConnectorConfigSecrets
{
    public const string Mask = "********";

    /// <summary>Field names that hold secrets, compared case-insensitively.</summary>
    public static readonly IReadOnlySet<string> SecretFields =
        // Only fields no other reader needs in plain text. SAP/HANA connectors keep their clientSecret in
        // ConfigJson and read it directly, so it is not listed here.
        new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "serviceAccountKey" };

    /// <summary>
    /// Encrypts secret fields of <paramref name="incomingJson"/>. A secret sent as the mask (or left out) keeps the
    /// value from <paramref name="existingJson"/>. Not a JSON object → stored unchanged, as before.
    /// </summary>
    public static string? ProtectForStorage(string? incomingJson, string? existingJson, ConnectorSecretProtector protector)
    {
        if (TryParseObject(incomingJson) is not { } incoming)
            return incomingJson;

        var existing = TryParseObject(existingJson);
        foreach (var name in SecretFields)
        {
            var key = FindKey(incoming, name);
            var existingKey = existing == null ? null : FindKey(existing, name);

            if (key == null)
            {
                if (existingKey != null)
                    incoming[existingKey] = existing![existingKey]?.DeepClone();
                continue;
            }

            var value = incoming[key] is JsonValue v && v.TryGetValue<string>(out var s)
                ? s
                // A key pasted as a JSON object rather than a string: store its text.
                : incoming[key]?.ToJsonString();

            if (string.IsNullOrEmpty(value))
                continue;

            if (value == Mask)
            {
                if (existingKey != null)
                    incoming[key] = existing![existingKey]?.DeepClone();
                else
                    incoming.Remove(key);
                continue;
            }

            incoming[key] = protector.Protect(value);
        }

        return incoming.ToJsonString();
    }

    /// <summary>ConfigJson with secret fields decrypted, for server-side use only.</summary>
    public static string? Reveal(string? storedJson, ConnectorSecretProtector protector)
    {
        if (TryParseObject(storedJson) is not { } obj)
            return storedJson;

        var changed = false;
        foreach (var name in SecretFields)
        {
            var key = FindKey(obj, name);
            if (key != null && obj[key] is JsonValue v && v.TryGetValue<string>(out var s) && ConnectorSecretProtector.IsProtected(s))
            {
                obj[key] = protector.Unprotect(s);
                changed = true;
            }
        }

        return changed ? obj.ToJsonString() : storedJson;
    }

    /// <summary>ConfigJson for API responses: secret fields replaced by the mask.</summary>
    public static string? MaskForResponse(string? storedJson)
    {
        if (TryParseObject(storedJson) is not { } obj)
            return storedJson;

        var changed = false;
        foreach (var name in SecretFields)
        {
            var key = FindKey(obj, name);
            if (key != null && obj[key] != null)
            {
                obj[key] = Mask;
                changed = true;
            }
        }

        return changed ? obj.ToJsonString() : storedJson;
    }

    private static JsonObject? TryParseObject(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return null;
        try
        {
            return JsonNode.Parse(json) as JsonObject;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static string? FindKey(JsonObject obj, string name) =>
        obj.Select(p => p.Key).FirstOrDefault(k => string.Equals(k, name, StringComparison.OrdinalIgnoreCase));
}
