using System.Text.Json;
using Npgsql;
using NpgsqlTypes;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>Event names written to <c>repository."RetentionAudit"</c>.</summary>
internal static class RetentionAuditEvents
{
    public const string PolicyCreated = "policy_created";
    public const string PolicyChanged = "policy_changed";
    public const string PolicyDeleted = "policy_deleted";
    public const string PoliciesReordered = "policies_reordered";
    public const string Hidden = "hidden";
    public const string Unhidden = "unhidden";
    public const string Trashed = "trashed";
    public const string Restored = "restored";
    public const string Queued = "queued";
    public const string Approved = "approved";
    public const string Rejected = "rejected";
    public const string ApprovalCancelled = "approval_cancelled";
    public const string HoldOn = "hold_on";
    public const string HoldOff = "hold_off";
    public const string SkippedHold = "skipped_hold";
    public const string DryRunMatch = "dry_run_match";
    public const string PurgeScheduled = "purge_scheduled";
}

internal sealed record RetentionAuditEntry(
    Guid TenantId,
    Guid RepositoryId,
    string Event,
    Guid? ActorUserId,
    Guid? ItemId = null,
    string? ItemName = null,
    Guid? PolicyId = null,
    string? PolicyName = null,
    Guid? RunId = null,
    bool DryRun = false,
    object? Details = null);

/// <summary>Appends one row to the retention history. Rows are never updated or deleted.</summary>
internal static class RetentionAuditWriter
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static async Task WriteAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction? transaction,
        RetentionAuditEntry entry,
        CancellationToken cancellationToken)
    {
        const string sql = """
            INSERT INTO repository."RetentionAudit"
                ("TenantId", "RepositoryId", "ItemId", "ItemName", "PolicyId", "PolicyName", "RunId",
                 "Event", "ActorUserId", "ActorKind", "DryRun", "DetailsJson")
            VALUES (@TenantId, @RepositoryId, @ItemId, @ItemName, @PolicyId, @PolicyName, @RunId,
                    @Event, @ActorUserId, @ActorKind, @DryRun, @DetailsJson);
            """;
        await using var cmd = new NpgsqlCommand(sql, connection, transaction);
        cmd.Parameters.AddWithValue("@TenantId", entry.TenantId);
        cmd.Parameters.AddWithValue("@RepositoryId", entry.RepositoryId);
        cmd.Parameters.AddWithValue("@ItemId", (object?)entry.ItemId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@ItemName", (object?)Truncate(entry.ItemName, 512) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@PolicyId", (object?)entry.PolicyId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@PolicyName", (object?)Truncate(entry.PolicyName, 200) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@RunId", (object?)entry.RunId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@Event", entry.Event);
        cmd.Parameters.AddWithValue("@ActorUserId", (object?)entry.ActorUserId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@ActorKind", entry.ActorUserId.HasValue ? "user" : "system");
        cmd.Parameters.AddWithValue("@DryRun", entry.DryRun);
        cmd.Parameters.Add(new NpgsqlParameter("@DetailsJson", NpgsqlDbType.Jsonb)
        {
            Value = entry.Details == null ? DBNull.Value : JsonSerializer.Serialize(entry.Details, Json)
        });
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static string? Truncate(string? value, int max) =>
        value == null || value.Length <= max ? value : value[..max];
}
