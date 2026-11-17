using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage.Cloud;

/// <summary>
/// EZOFIS's own Google service account for GCP buckets. A customer connects a bucket by granting this account's email
/// the Storage Object Admin role on the bucket; they never handle a key file. The key stays on the server:
/// <c>RepositoryStorage:GcpServiceAccountKey</c> holds the key JSON (or the same JSON base64-encoded, which is easier to
/// put in an app setting or Key Vault). Connectors that use it carry <c>"auth": "ezofis"</c> in their ConfigJson.
/// </summary>
public sealed class GcpPlatformAccount : IGcpPlatformAccountInfo
{
    public const string SettingKey = "RepositoryStorage:GcpServiceAccountKey";

    /// <summary>ConfigJson value of <c>auth</c> for a connector that uses this account.</summary>
    public const string AuthValue = "ezofis";

    public GcpPlatformAccount(IConfiguration configuration)
    {
        var raw = configuration[SettingKey]?.Trim();
        if (string.IsNullOrEmpty(raw))
            return;

        var json = raw.StartsWith('{') ? raw : TryDecodeBase64(raw);
        if (json == null)
            return;

        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty("client_email", out var email)
                && email.GetString() is { Length: > 0 } value
                && doc.RootElement.TryGetProperty("private_key", out _))
            {
                KeyJson = json;
                Email = value;
            }
        }
        catch (JsonException)
        {
            // Not a key: treated as not configured; the guide then asks for the customer's own key.
        }
    }

    /// <summary>The key JSON, or null when the setting is missing or not a service-account key.</summary>
    public string? KeyJson { get; }

    public string? Email { get; }

    public bool IsConfigured => KeyJson != null;

    /// <summary>True when a GCP connector's settings say it uses EZOFIS's account.</summary>
    public static bool IsUsedBy(string? configJson) =>
        string.Equals(CloudPaths.ReadSetting(configJson, "auth")?.Trim(), AuthValue, StringComparison.OrdinalIgnoreCase);

    private static string? TryDecodeBase64(string value)
    {
        try
        {
            var text = Encoding.UTF8.GetString(Convert.FromBase64String(value));
            return text.TrimStart().StartsWith('{') ? text : null;
        }
        catch (FormatException)
        {
            return null;
        }
    }
}
