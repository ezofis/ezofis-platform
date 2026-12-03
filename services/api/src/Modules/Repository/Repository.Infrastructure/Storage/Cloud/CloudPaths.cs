using System.Text.Json;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage.Cloud;

/// <summary>Maps logical repository paths (archive/{repo}/{folders}/{file}) onto a provider's root folder.</summary>
internal static class CloudPaths
{
    /// <summary>Default folder for OneDrive / Google Drive when the connector names none.</summary>
    public const string DefaultRoot = "EZOFIS";

    /// <summary>Logical path split into clean segments (no empty parts, forward slashes).</summary>
    public static string[] Segments(string? path) =>
        (path ?? string.Empty).Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    /// <summary>Joins root + relative into one forward-slash path without leading or trailing slashes.</summary>
    public static string Join(string? root, string relativePath) =>
        string.Join('/', Segments(root).Concat(Segments(relativePath)));

    /// <summary>
    /// OneDrive/SharePoint name rules: no <c>" * : &lt; &gt; ? / \ |</c>, no leading/trailing spaces, no trailing dot.
    /// Applied the same way on every read and write, so a logical path always maps to the same item.
    /// </summary>
    public static string OneDriveSegment(string segment)
    {
        var chars = segment.Select(c => c is '"' or '*' or ':' or '<' or '>' or '?' or '/' or '\\' or '|' || char.IsControl(c) ? '_' : c);
        var cleaned = new string(chars.ToArray()).Trim().TrimEnd('.');
        return cleaned.Length == 0 ? "_" : cleaned;
    }

    public static string ContentTypeFor(string path) =>
        Path.GetExtension(path).ToLowerInvariant() switch
        {
            ".pdf" => "application/pdf",
            ".tif" or ".tiff" => "image/tiff",
            ".jpg" or ".jpeg" => "image/jpeg",
            ".png" => "image/png",
            ".gif" => "image/gif",
            ".json" => "application/json",
            ".txt" => "text/plain",
            ".csv" => "text/csv",
            ".eml" => "message/rfc822",
            ".doc" => "application/msword",
            ".docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ".xls" => "application/vnd.ms-excel",
            ".xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ".ppt" => "application/vnd.ms-powerpoint",
            ".pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            _ => "application/octet-stream"
        };

    /// <summary>Reads a string setting from connector or binding JSON (case-insensitive key).</summary>
    public static string? ReadSetting(string? json, string name)
    {
        if (string.IsNullOrWhiteSpace(json))
            return null;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
                return null;
            foreach (var p in doc.RootElement.EnumerateObject())
            {
                if (!string.Equals(p.Name, name, StringComparison.OrdinalIgnoreCase))
                    continue;
                return p.Value.ValueKind switch
                {
                    JsonValueKind.String => p.Value.GetString(),
                    JsonValueKind.Object or JsonValueKind.Array => p.Value.GetRawText(),
                    JsonValueKind.Null or JsonValueKind.Undefined => null,
                    _ => p.Value.ToString()
                };
            }
        }
        catch (JsonException)
        {
        }
        return null;
    }

    /// <summary>A tenant name made safe as one folder name on every provider (no slashes, at most 100 characters).</summary>
    public static string TenantFolderName(string tenantName)
    {
        var cleaned = OneDriveSegment(tenantName.Replace('/', ' ').Replace('\\', ' ').Trim());
        return cleaned.Length > 100 ? cleaned[..100].TrimEnd() : cleaned;
    }

    /// <summary>
    /// Root folder of a new storage binding: the connector's usual root plus the tenant's own folder, e.g.
    /// <c>EZOFIS/Acme Ltd</c> (OneDrive, Google Drive, GCP; a GCP connector set up with a prefix uses that instead of
    /// EZOFIS), so tenants that use the same
    /// account keep their files apart. Saved as the binding's RootPath, which the providers already put in front of every
    /// path. Bindings made before this keep RootPath empty and their old layout, so stored files are still found.
    /// </summary>
    public static string TenantRootPath(string providerCode, string? connectorConfigJson, string tenantName)
    {
        var tenant = TenantFolderName(tenantName);
        return providerCode switch
        {
            StorageProviderNames.OneDrive => Join(ReadSetting(connectorConfigJson, "rootPath") ?? DefaultRoot, tenant),
            // A configured Drive folder id is the root itself; the path goes under it.
            StorageProviderNames.GoogleDrive => string.IsNullOrWhiteSpace(ReadSetting(connectorConfigJson, "rootFolderId"))
                ? Join(DefaultRoot, tenant)
                : tenant,
            // On-premise share: EZOFIS/<tenant> under the share path they entered, like the cloud providers.
            StorageProviderNames.OnPremShare => Join(DefaultRoot, tenant),
            // GCP: EZOFIS/<tenant> in the bucket, like the other providers. Older connectors may carry a prefix: kept.
            _ => Join(ReadSetting(connectorConfigJson, "prefix") is { Length: > 0 } prefix && prefix.Trim('/').Length > 0
                ? prefix
                : DefaultRoot, tenant),
        };
    }

    /// <summary>Binding setting first (per folder), then connector setting (per account).</summary>
    public static string? Setting(CloudContext context, string name) =>
        ReadSetting(context.Binding.ConfigJson, name) ?? ReadSetting(context.Connector.ConfigJson, name);
}
