using System.Text.Json.Nodes;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Secret fields inside dbo."connector"."ConfigJson" (API keys, bearer tokens, passwords, a GCP service-account
/// key, ...; the field names are in <see cref="ConnectorSecretRules"/>). They are encrypted at rest with
/// <see cref="ConnectorSecretProtector"/>. API responses show them masked and an update that sends the mask back
/// keeps the stored value. Everything else in ConfigJson stays plain. Nested objects and arrays of objects are
/// walked too, so <c>{"live":{"bearerToken":"..."}}</c> is covered.
/// <para>
/// Decrypting (<see cref="Reveal"/>) goes by the <c>enc:v1:</c> prefix, not by field name, so a value stays
/// readable even if the rules change later. Values without the prefix are plain text from before encryption and
/// are read as they are.
/// </para>
/// </summary>
public static class ConnectorConfigSecrets
{
    public const string Mask = "********";

    /// <summary>
    /// Encrypts the secret fields of <paramref name="incomingJson"/>. A secret sent as the mask (or left out)
    /// keeps the value from <paramref name="existingJson"/>. Not a JSON object → stored unchanged, as before.
    /// With no key configured the values are stored as they were sent (the protector logs one warning).
    /// </summary>
    public static string? ProtectForStorage(
        string? incomingJson,
        string? existingJson,
        ConnectorSecretProtector protector,
        string? providerCode = null) =>
        ProtectForStorage(incomingJson, existingJson, protector, ConnectorSecretRules.For(providerCode));

    public static string? ProtectForStorage(
        string? incomingJson,
        string? existingJson,
        ConnectorSecretProtector protector,
        ConnectorSecretRules rules)
    {
        if (ConnectorJson.TryParseObject(incomingJson) is not { } incoming)
            return incomingJson;

        ProtectObject(incoming, ConnectorJson.TryParseObject(existingJson), protector, rules);
        return incoming.ToJsonString();
    }

    /// <summary>ConfigJson with every <c>enc:v1:</c> value decrypted, for server-side use only.</summary>
    public static string? Reveal(string? storedJson, ConnectorSecretProtector protector)
    {
        if (ConnectorJson.TryParseObject(storedJson) is not { } obj)
            return storedJson;

        return RevealNode(obj, protector) ? obj.ToJsonString() : storedJson;
    }

    /// <summary>ConfigJson for API responses: secret fields (and anything stored encrypted) replaced by the mask.</summary>
    public static string? MaskForResponse(string? storedJson, string? providerCode = null) =>
        MaskForResponse(storedJson, ConnectorSecretRules.For(providerCode));

    public static string? MaskForResponse(string? storedJson, ConnectorSecretRules rules)
    {
        if (ConnectorJson.TryParseObject(storedJson) is not { } obj)
            return storedJson;

        return MaskNode(obj, rules, null) ? obj.ToJsonString() : storedJson;
    }

    /// <summary>
    /// Names (dotted path, for example <c>live.bearerToken</c>) of the secret fields that hold a value. Never the
    /// values. The connector list returns this next to the masked ConfigJson, as the "is set" flag.
    /// </summary>
    public static IReadOnlyList<string> ListSetSecrets(string? storedJson, string? providerCode = null)
    {
        var found = new List<string>();
        if (ConnectorJson.TryParseObject(storedJson) is { } obj)
            MaskNode(obj, ConnectorSecretRules.For(providerCode), found);
        return found;
    }

    /// <summary>
    /// One-time migration step: encrypts the plain secret fields of a stored ConfigJson. Fields already encrypted
    /// are left alone, so running it again changes nothing. <paramref name="encryptedFields"/> counts the fields
    /// that were plain (counted even when no key is configured, which is what a dry run reports). The input comes
    /// back unchanged when no key is configured or nothing was plain.
    /// </summary>
    public static string? EncryptPlainSecrets(
        string? storedJson,
        ConnectorSecretProtector protector,
        ConnectorSecretRules rules,
        out int encryptedFields)
    {
        encryptedFields = 0;
        if (ConnectorJson.TryParseObject(storedJson) is not { } obj)
            return storedJson;

        var encrypt = protector.IsEnabled;
        encryptedFields = EncryptPlainNode(obj, protector, rules, encrypt);
        return encrypt && encryptedFields > 0 ? obj.ToJsonString() : storedJson;
    }

    // ---------------------------------------------------------------- write

    private static void ProtectObject(
        JsonObject incoming, JsonObject? existing, ConnectorSecretProtector protector, ConnectorSecretRules rules)
    {
        // A secret that was left out of the update keeps its stored value.
        if (existing != null)
        {
            foreach (var (name, value) in existing.ToList())
            {
                if (value != null && rules.IsSecret(name) && ConnectorJson.FindKey(incoming, name) == null)
                    incoming[name] = value.DeepClone();
            }
        }

        foreach (var key in incoming.Select(p => p.Key).ToList())
        {
            var node = incoming[key];
            var existingKey = existing == null ? null : ConnectorJson.FindKey(existing, key);
            var existingNode = existingKey == null ? null : existing![existingKey];

            if (rules.IsSecret(key))
            {
                ProtectSecret(incoming, key, node, existing, existingKey, protector);
            }
            else if (node is JsonObject child)
            {
                ProtectObject(child, existingNode as JsonObject, protector, rules);
            }
            else if (node is JsonArray array)
            {
                for (var i = 0; i < array.Count; i++)
                {
                    if (array[i] is JsonObject item)
                        ProtectObject(item, (existingNode as JsonArray)?.ElementAtOrDefault(i) as JsonObject, protector, rules);
                }
            }
        }
    }

    private static void ProtectSecret(
        JsonObject incoming, string key, JsonNode? node, JsonObject? existing, string? existingKey,
        ConnectorSecretProtector protector)
    {
        string? value;
        if (node is null)
            return;
        if (node is JsonValue v)
        {
            if (!v.TryGetValue<string>(out value))
                return; // a number or a boolean is not a secret text; leave it
        }
        else
        {
            // A key pasted as a JSON object rather than a string: store its text.
            value = node.ToJsonString();
        }

        if (string.IsNullOrEmpty(value))
            return;

        if (value == Mask)
        {
            if (existingKey != null)
                incoming[key] = existing![existingKey]?.DeepClone();
            else
                incoming.Remove(key);
            return;
        }

        incoming[key] = protector.Protect(value);
    }

    // ----------------------------------------------------------------- read

    private static bool RevealNode(JsonNode node, ConnectorSecretProtector protector)
    {
        var changed = false;
        switch (node)
        {
            case JsonObject obj:
                foreach (var key in obj.Select(p => p.Key).ToList())
                {
                    var child = obj[key];
                    if (child is JsonValue v && v.TryGetValue<string>(out var s) && ConnectorSecretProtector.IsProtected(s))
                    {
                        obj[key] = protector.Unprotect(s);
                        changed = true;
                    }
                    else if (child != null)
                    {
                        changed |= RevealNode(child, protector);
                    }
                }
                break;
            case JsonArray array:
                for (var i = 0; i < array.Count; i++)
                {
                    if (array[i] is JsonValue v && v.TryGetValue<string>(out var s) && ConnectorSecretProtector.IsProtected(s))
                    {
                        array[i] = protector.Unprotect(s);
                        changed = true;
                    }
                    else if (array[i] != null)
                    {
                        changed |= RevealNode(array[i]!, protector);
                    }
                }
                break;
        }

        return changed;
    }

    private static bool MaskNode(JsonNode node, ConnectorSecretRules rules, List<string>? found, string path = "")
    {
        var changed = false;
        switch (node)
        {
            case JsonObject obj:
                foreach (var key in obj.Select(p => p.Key).ToList())
                {
                    var child = obj[key];
                    if (child == null)
                        continue;
                    var childPath = path.Length == 0 ? key : path + "." + key;
                    var isStoredSecret = child is JsonValue v && v.TryGetValue<string>(out var s) && ConnectorSecretProtector.IsProtected(s);
                    if ((rules.IsSecret(key) || isStoredSecret) && HasValue(child))
                    {
                        found?.Add(childPath);
                        obj[key] = Mask;
                        changed = true;
                    }
                    else if (child is JsonObject or JsonArray)
                    {
                        changed |= MaskNode(child, rules, found, childPath);
                    }
                }
                break;
            case JsonArray array:
                for (var i = 0; i < array.Count; i++)
                {
                    if (array[i] is JsonObject or JsonArray)
                        changed |= MaskNode(array[i]!, rules, found, $"{path}[{i}]");
                }
                break;
        }

        return changed;
    }

    /// <summary>An empty string or null is "not set": the mask would only suggest a secret that is not there.</summary>
    private static bool HasValue(JsonNode node) =>
        node is not JsonValue v || !v.TryGetValue<string>(out var s) || !string.IsNullOrEmpty(s);

    private static int EncryptPlainNode(JsonNode node, ConnectorSecretProtector protector, ConnectorSecretRules rules, bool encrypt)
    {
        var count = 0;
        switch (node)
        {
            case JsonObject obj:
                foreach (var key in obj.Select(p => p.Key).ToList())
                {
                    var child = obj[key];
                    if (child == null)
                        continue;
                    if (rules.IsSecret(key))
                    {
                        if (child is JsonValue v && v.TryGetValue<string>(out var s))
                        {
                            if (!string.IsNullOrEmpty(s) && s != Mask && !ConnectorSecretProtector.IsProtected(s))
                            {
                                if (encrypt)
                                    obj[key] = protector.Protect(s);
                                count++;
                            }
                        }
                        else if (child is JsonObject or JsonArray)
                        {
                            // same text form the write path stores
                            if (encrypt)
                                obj[key] = protector.Protect(child.ToJsonString());
                            count++;
                        }
                    }
                    else if (child is JsonObject or JsonArray)
                    {
                        count += EncryptPlainNode(child, protector, rules, encrypt);
                    }
                }
                break;
            case JsonArray array:
                foreach (var item in array)
                {
                    if (item is JsonObject or JsonArray)
                        count += EncryptPlainNode(item, protector, rules, encrypt);
                }
                break;
        }

        return count;
    }
}

internal static class ConnectorJson
{
    public static JsonObject? TryParseObject(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return null;
        try
        {
            return JsonNode.Parse(json) as JsonObject;
        }
        catch (System.Text.Json.JsonException)
        {
            return null;
        }
    }

    public static string? FindKey(JsonObject obj, string name) =>
        obj.Select(p => p.Key).FirstOrDefault(k => string.Equals(k, name, StringComparison.OrdinalIgnoreCase));
}
