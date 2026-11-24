using System.Text.Json;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// Reads an FTP block's own settings from the workflow designer JSON: the saved SFTP connection
/// (<c>settings.ftpAgent.connectorId</c>, else <c>settings.connectorId</c>) and the remote folder
/// (<c>settings.ftpAgent.remotePath</c>, else <c>settings.path</c>). The block is found by its id, which is the
/// step's activity id.
/// </summary>
public static class WorkflowFtpJson
{
    public sealed record FtpTarget(Guid? ConnectorId, string? RemotePath);

    public static FtpTarget? TryRead(string? workflowJson, string? activityId)
    {
        if (string.IsNullOrWhiteSpace(workflowJson) || string.IsNullOrWhiteSpace(activityId))
            return null;

        try
        {
            using var doc = JsonDocument.Parse(workflowJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Object
                || !TryGet(doc.RootElement, JsonValueKind.Array, out var blocks, "blocks", "Blocks"))
                return null;

            foreach (var block in blocks.EnumerateArray())
            {
                if (block.ValueKind != JsonValueKind.Object)
                    continue;
                var id = ReadString(block, "id", "Id", "activityId", "ActivityId");
                if (!string.Equals(id?.Trim(), activityId.Trim(), StringComparison.OrdinalIgnoreCase))
                    continue;
                if (!TryGet(block, JsonValueKind.Object, out var settings, "settings", "Settings"))
                    return null;

                TryGet(settings, JsonValueKind.Object, out var ftp, "ftpAgent", "FtpAgent");
                var connector = (ftp.ValueKind == JsonValueKind.Object
                        ? ReadString(ftp, "connectorId", "ConnectorId")
                        : null)
                    ?? ReadString(settings, "connectorId", "ConnectorId", "connection");
                var path = (ftp.ValueKind == JsonValueKind.Object
                        ? ReadString(ftp, "remotePath", "RemotePath", "path")
                        : null)
                    ?? ReadString(settings, "path", "remotePath");

                return new FtpTarget(
                    Guid.TryParse(connector, out var cid) && cid != Guid.Empty ? cid : null,
                    string.IsNullOrWhiteSpace(path) ? null : path.Trim());
            }
        }
        catch (JsonException)
        {
            return null;
        }

        return null;
    }

    private static bool TryGet(JsonElement obj, JsonValueKind kind, out JsonElement value, params string[] names)
    {
        foreach (var name in names)
        {
            if (obj.TryGetProperty(name, out value) && value.ValueKind == kind)
                return true;
        }

        value = default;
        return false;
    }

    private static string? ReadString(JsonElement obj, params string[] names)
    {
        foreach (var name in names)
        {
            if (obj.TryGetProperty(name, out var value)
                && value.ValueKind == JsonValueKind.String
                && !string.IsNullOrWhiteSpace(value.GetString()))
                return value.GetString();
        }

        return null;
    }
}
