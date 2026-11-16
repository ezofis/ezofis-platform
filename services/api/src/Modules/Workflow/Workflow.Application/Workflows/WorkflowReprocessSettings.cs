using System.Text.Json;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// The End block's "Reprocess Request" setting (<c>settings.reprocess</c> in the workflow JSON):
/// whether a finished request can be re-initiated, and the stage it restarts from.
/// No stage means the start of the workflow.
/// <para>
/// Who may re-initiate (<c>audience</c>): <c>all</c> (the default) = anyone involved in any stage of the
/// request (raised it, assigned directly or by group, or actioned it); <c>stages</c> = only those involved in one of <c>audienceStageIds</c>.
/// </para>
/// </summary>
public sealed record WorkflowReprocessSettings(
    bool Enabled,
    string? TargetBlockId,
    bool OnlySelectedStages = false,
    IReadOnlyList<string>? AudienceStageIds = null)
{
    public const string AudienceStages = "stages";

    public static readonly WorkflowReprocessSettings Disabled = new(false, null);

    /// <summary>The stages whose actors may re-initiate; empty = any stage except End blocks.</summary>
    public IReadOnlyList<string> StageIds => AudienceStageIds ?? Array.Empty<string>();

    /// <summary>Reads the setting from the End block with this id; anything missing means off.</summary>
    public static WorkflowReprocessSettings Read(string? workflowJson, string? endBlockId)
    {
        if (string.IsNullOrWhiteSpace(workflowJson) || string.IsNullOrWhiteSpace(endBlockId))
            return Disabled;

        try
        {
            using var document = JsonDocument.Parse(workflowJson);
            if (document.RootElement.ValueKind != JsonValueKind.Object
                || !TryGet(document.RootElement, "blocks", out var blocks)
                || blocks.ValueKind != JsonValueKind.Array)
                return Disabled;

            foreach (var block in blocks.EnumerateArray())
            {
                if (block.ValueKind != JsonValueKind.Object
                    || !TryGet(block, "id", out var id)
                    || !string.Equals(id.ToString(), endBlockId.Trim(), StringComparison.OrdinalIgnoreCase))
                    continue;

                if (!TryGet(block, "settings", out var settings)
                    || settings.ValueKind != JsonValueKind.Object
                    || !TryGet(settings, "reprocess", out var reprocess)
                    || reprocess.ValueKind != JsonValueKind.Object
                    || !TryGet(reprocess, "enabled", out var enabled)
                    || enabled.ValueKind != JsonValueKind.True)
                    return Disabled;

                var target = TryGet(reprocess, "targetBlockId", out var value)
                    && value.ValueKind == JsonValueKind.String
                    && !string.IsNullOrWhiteSpace(value.GetString())
                        ? value.GetString()!.Trim()
                        : null;

                var onlySelectedStages = TryGet(reprocess, "audience", out var audience)
                    && audience.ValueKind == JsonValueKind.String
                    && string.Equals(audience.GetString()?.Trim(), AudienceStages, StringComparison.OrdinalIgnoreCase);
                var stageIds = new List<string>();
                if (onlySelectedStages
                    && TryGet(reprocess, "audienceStageIds", out var ids)
                    && ids.ValueKind == JsonValueKind.Array)
                {
                    foreach (var item in ids.EnumerateArray())
                    {
                        var stageId = item.ValueKind == JsonValueKind.String ? item.GetString()?.Trim() : null;
                        if (!string.IsNullOrEmpty(stageId) && !stageIds.Contains(stageId, StringComparer.OrdinalIgnoreCase))
                            stageIds.Add(stageId);
                    }
                }

                return new WorkflowReprocessSettings(true, target, onlySelectedStages, stageIds);
            }
        }
        catch (JsonException)
        {
            return Disabled;
        }

        return Disabled;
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
