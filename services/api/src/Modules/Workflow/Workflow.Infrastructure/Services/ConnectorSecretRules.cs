namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Which field names inside dbo."connector"."ConfigJson" hold secrets. One place for the whole API: writing
/// (encrypt), responses (mask), the one-time migration and the docs all use these rules.
/// <para>
/// Names are compared case-insensitively with <c>_</c>, <c>-</c>, <c>.</c> and spaces removed, so
/// <c>api_key</c>, <c>apiKey</c> and <c>API-KEY</c> are the same. A name is a secret when it is in
/// <see cref="ExactNames"/> or ends with one of <see cref="Suffixes"/>. Fields such as <c>tokenUrl</c>,
/// <c>tokenEndpoint</c> or <c>passwordPolicy</c> are deliberately not matched.
/// </para>
/// <para>
/// Per provider: <see cref="ProviderOverrides"/> can add names that only matter for one provider code, or
/// exclude a name that would otherwise match. Add an entry there, not an <c>if</c> in a reader.
/// </para>
/// </summary>
public sealed class ConnectorSecretRules
{
    /// <summary>Normalized names that are always secrets.</summary>
    public static readonly IReadOnlySet<string> ExactNames = new HashSet<string>(StringComparer.Ordinal)
    {
        "apikey", "bearertoken", "token", "accesstoken", "refreshtoken", "authtoken", "idtoken", "sastoken",
        "secret", "secretkey", "secretaccesskey", "clientsecret", "webhooksecret", "signingsecret", "sharedsecret",
        "password", "passphrase", "privatekey", "serviceaccountkey", "connectionstring"
    };

    /// <summary>Normalized endings that make a name a secret (<c>dbPassword</c>, <c>hmacSecret</c>, <c>vendorApiKey</c>).</summary>
    public static readonly IReadOnlyList<string> Suffixes = new[]
    {
        "secret", "password", "apikey", "privatekey", "accesstoken", "refreshtoken", "bearertoken"
    };

    /// <summary>Per provider code (case-insensitive): names to add and names to leave alone. Empty today.</summary>
    public static readonly IReadOnlyDictionary<string, ConnectorSecretRules> ProviderOverrides =
        new Dictionary<string, ConnectorSecretRules>(StringComparer.OrdinalIgnoreCase);

    public static ConnectorSecretRules Default { get; } = new();

    private readonly HashSet<string> _extra;
    private readonly HashSet<string> _excluded;

    public ConnectorSecretRules(IEnumerable<string>? extraSecretNames = null, IEnumerable<string>? excludedNames = null)
    {
        _extra = new HashSet<string>((extraSecretNames ?? []).Select(Normalize), StringComparer.Ordinal);
        _excluded = new HashSet<string>((excludedNames ?? []).Select(Normalize), StringComparer.Ordinal);
    }

    /// <summary>The rules for a provider code: its override when there is one, otherwise the defaults.</summary>
    public static ConnectorSecretRules For(string? providerCode) =>
        !string.IsNullOrWhiteSpace(providerCode) && ProviderOverrides.TryGetValue(providerCode.Trim(), out var rules)
            ? rules
            : Default;

    public bool IsSecret(string fieldName)
    {
        var name = Normalize(fieldName);
        if (name.Length == 0 || _excluded.Contains(name))
            return false;
        if (_extra.Contains(name) || ExactNames.Contains(name))
            return true;
        foreach (var suffix in Suffixes)
            if (name.EndsWith(suffix, StringComparison.Ordinal))
                return true;
        return false;
    }

    private static string Normalize(string name) =>
        new(name.Where(c => c is not ('_' or '-' or '.' or ' ')).Select(char.ToLowerInvariant).ToArray());
}
