using System.Globalization;
using System.Text.Json;
using Npgsql;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>
/// Owner notices: one in-app notification per owner per folder per run ("3 documents in Contracts were hidden by
/// 'Expired contracts'"), in the tenant's existing <c>dbo.notification</c> table that the bell icon reads
/// (rows addressed by <c>"CreatedByGuid"</c>, category <c>retention</c>). Sent after the action, only for rules
/// with Notify owner, never in dry run (decision D7). Tenants without that table are skipped, never altered.
/// </summary>
internal static class RetentionOwnerNotifier
{
    public const string Category = "retention";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <returns>Notices sent and owners skipped (no user id, or no notification table).</returns>
    public static async Task<(int Sent, int Skipped)> NotifyAsync(
        NpgsqlConnection connection,
        string folderName,
        Guid repositoryId,
        IReadOnlyList<RetentionAppliedItem> applied,
        IReadOnlySet<Guid> notifyPolicyIds,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var relevant = applied.Where(a => notifyPolicyIds.Contains(a.PolicyId)).ToList();
        if (relevant.Count == 0)
            return (0, 0);

        var withoutOwner = relevant.Count(a => a.OwnerUserId is null || a.OwnerUserId == Guid.Empty);
        if (!await TableReadyAsync(connection, cancellationToken))
            return (0, relevant.Select(a => a.OwnerUserId).Distinct().Count());

        var sent = 0;
        foreach (var group in relevant.Where(a => a.OwnerUserId is { } id && id != Guid.Empty)
                     .GroupBy(a => (Owner: a.OwnerUserId!.Value, a.PolicyId, a.PolicyName, a.Action)))
        {
            var count = group.Count();
            var verb = group.Key.Action switch
            {
                Application.Contracts.RetentionActions.Archive => "archived",
                Application.Contracts.RetentionActions.SoftDelete => "moved to the bin",
                _ => "changed"
            };
            var noun = count == 1 ? $"\"{group.First().FileName}\" was" : $"{count} documents were";
            var message = $"{noun} {verb} in \"{folderName}\" by the retention policy \"{group.Key.PolicyName}\".";
            var data = new
            {
                type = "retention",
                repositoryId,
                policyId = group.Key.PolicyId,
                action = group.Key.Action,
                items = group.Take(50).Select(a => new { a.ItemId, a.FileName }),
                more = Math.Max(0, count - 50),
            };

            const string sql = """
                INSERT INTO dbo.notification (
                    title, status, remarks, "inputJson", category, "createdAt", "modifiedAt", "createdBy", "modifiedBy",
                    "isDeleted", "lastActionBy", "readStatus", "Message", "Data", "Severity", "CreatedAtUtc", "ModifiedAtUtc", "CreatedByGuid")
                VALUES (@Title, @Status, @Message, @Data, @Category, @CreatedAt, NULL, 0, 0,
                        false, NULL, 0, @Message, @Data, 'info', @CreatedAtUtc, NULL, @Owner);
                """;
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@Title", "Retention policy applied");
            cmd.Parameters.AddWithValue("@Status", verb);
            cmd.Parameters.AddWithValue("@Message", message.Length > 1000 ? message[..1000] : message);
            cmd.Parameters.AddWithValue("@Data", JsonSerializer.Serialize(data, Json));
            cmd.Parameters.AddWithValue("@Category", Category);
            cmd.Parameters.AddWithValue("@CreatedAt", now.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture));
            cmd.Parameters.AddWithValue("@CreatedAtUtc", now);
            cmd.Parameters.AddWithValue("@Owner", group.Key.Owner);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
            sent++;
        }

        return (sent, withoutOwner);
    }

    private static async Task<bool> TableReadyAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("""
            SELECT count(*) FROM information_schema.columns
            WHERE table_schema = 'dbo' AND table_name = 'notification'
              AND column_name IN ('CreatedByGuid', 'Message', 'Data', 'Severity', 'CreatedAtUtc');
            """, connection);
        return Convert.ToInt32(await cmd.ExecuteScalarAsync(cancellationToken)) == 5;
    }
}
