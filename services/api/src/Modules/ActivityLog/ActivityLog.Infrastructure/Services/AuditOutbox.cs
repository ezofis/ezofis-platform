using System.Text.Json;
using System.Text.Json.Nodes;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.ActivityLog.Application.Contracts;

namespace SaaSApp.ActivityLog.Infrastructure.Services;

/// <summary>
/// Audit &amp; Logs: writes rows to <c>activitylog."AuditOutbox"</c> in a tenant DB. The log shipping worker copies them
/// to the customer's log database. The payload keys are the log DB column names (<c>audit.events</c> etc.).
/// </summary>
public static class AuditOutbox
{
    public const string Event = "event";
    public const string RunStart = "run_start";
    public const string RunEnd = "run_end";
    public const string Step = "step";

    /// <summary>
    /// One INSERT on the given connection, inside <paramref name="transaction"/> when given, so the record is saved only
    /// when the change it describes is.
    /// </summary>
    public static Task AddAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction? transaction,
        AuditOutboxRow row,
        CancellationToken cancellationToken = default) =>
        AddManyAsync(connection, transaction, [row], cancellationToken);

    /// <summary>Many rows in one INSERT.</summary>
    public static async Task AddManyAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction? transaction,
        IReadOnlyList<AuditOutboxRow> rows,
        CancellationToken cancellationToken = default)
    {
        if (rows.Count == 0)
            return;

        const string sql = """
            INSERT INTO activitylog."AuditOutbox" ("Id", "Kind", "CreatedAtUtc", "Payload")
            SELECT * FROM unnest(@ids, @kinds, @times, @payloads::jsonb[])
            ON CONFLICT DO NOTHING
            """;

        await using var command = new NpgsqlCommand(sql, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter<Guid[]>("ids", rows.Select(r => r.Id).ToArray()));
        command.Parameters.Add(new NpgsqlParameter<string[]>("kinds", rows.Select(r => r.Kind).ToArray()));
        command.Parameters.Add(new NpgsqlParameter<DateTime[]>("times", rows.Select(r => r.CreatedAtUtc).ToArray())
        {
            NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.TimestampTz
        });
        command.Parameters.Add(new NpgsqlParameter<string[]>("payloads", rows.Select(r => r.PayloadJson).ToArray()));
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>A business event (<c>audit.Record</c>): one row of <c>audit.events</c> with <c>source = record</c>.</summary>
    public static AuditOutboxRow FromRecord(AuditRecord record, AuditActor actor, DateTime? createdAtUtc = null)
    {
        var id = Guid.NewGuid();
        var at = DateTime.SpecifyKind(createdAtUtc ?? DateTime.UtcNow, DateTimeKind.Utc);
        var payload = new JsonObject
        {
            ["source"] = "record",
            ["created_at"] = at,
            ["category"] = record.Category,
            ["action"] = record.Action,
            ["title"] = Truncate(record.Title, 512),
            ["severity"] = record.Severity,
            ["result"] = record.Result,
            ["actor_type"] = actor.Type,
            ["actor_id"] = actor.Id,
            ["actor_name"] = actor.Name,
            ["actor_email"] = actor.Email,
            ["correlation_id"] = actor.CorrelationId,
            ["target_type"] = record.TargetType,
            ["target_id"] = record.TargetId,
            ["target_name"] = Truncate(record.TargetName, 512),
            ["agent"] = record.Agent,
            ["run_id"] = record.RunId,
            ["ip_address"] = actor.IpAddress,
            ["changes"] = ToNode(record.Changes),
            ["context"] = ToNode(record.Context)
        };
        return new AuditOutboxRow(id, Event, at, payload.ToJsonString());
    }

    /// <summary>An API request event (the same row the old Event Log keeps): <c>source = api</c>.</summary>
    public static AuditOutboxRow FromEventLog(EventLogEntry entry)
    {
        var at = DateTime.SpecifyKind(entry.CreatedAtUtc, DateTimeKind.Utc);
        var payload = new JsonObject
        {
            ["source"] = "api",
            ["created_at"] = at,
            ["category"] = MapCategory(entry.Category),
            ["action"] = ToAction(entry.EventType),
            ["title"] = Truncate(entry.EventTitle, 512),
            ["severity"] = MapSeverity(entry.Severity),
            ["result"] = MapResult(entry.StatusCode),
            ["actor_type"] = entry.UserId is null && string.IsNullOrWhiteSpace(entry.UserEmail) ? "system" : "user",
            ["actor_id"] = entry.UserId?.ToString(),
            ["actor_name"] = entry.UserDisplayName,
            ["actor_email"] = entry.UserEmail,
            ["correlation_id"] = entry.CorrelationId,
            ["ip_address"] = entry.IpAddress,
            ["http_method"] = entry.HttpMethod,
            ["path"] = Truncate(entry.Path, 512),
            ["status_code"] = entry.StatusCode
        };
        return new AuditOutboxRow(entry.Id, Event, at, payload.ToJsonString());
    }

    /// <summary>Old Event Log categories to the Audit &amp; Logs ones.</summary>
    public static string MapCategory(string? category)
    {
        var c = (category ?? string.Empty).Trim().ToLowerInvariant();
        if (c.Contains("permission") || c.Contains("role") || c.Contains("group") || c.Contains("access")) return "access";
        if (c.Contains("user")) return "users";
        if (c.Contains("security") || c.Contains("auth") || c.Contains("sign")) return "sign_in";
        if (c.Contains("workflow")) return "workflow";
        if (c.Contains("repository") || c.Contains("form") || c.Contains("document") || c.Contains("folder")) return "data";
        if (c.Contains("connector")) return "connector";
        if (c.Contains("setting")) return "settings";
        if (c.Contains("billing") || c.Contains("credit") || c.Contains("plan")) return "billing";
        if (c.Contains("agent")) return "agent";
        return "system";
    }

    public static string MapSeverity(string? severity) => (severity ?? string.Empty).Trim().ToLowerInvariant() switch
    {
        "warning" => "warning",
        "error" => "error",
        "critical" => "critical",
        _ => "info"
    };

    public static string MapResult(int? statusCode) => statusCode switch
    {
        401 or 403 => "denied",
        >= 400 => "failed",
        _ => "success"
    };

    /// <summary>"User Created" → "user_created".</summary>
    public static string ToAction(string? eventType)
    {
        var chars = (eventType ?? "request").Trim().ToLowerInvariant()
            .Select(ch => char.IsLetterOrDigit(ch) ? ch : '_').ToArray();
        var action = string.Join('_', new string(chars).Split('_', StringSplitOptions.RemoveEmptyEntries));
        return Truncate(action.Length == 0 ? "request" : action, 128)!;
    }

    private static JsonNode? ToNode(object? value) => value switch
    {
        null => null,
        JsonNode node => node.DeepClone(),
        JsonElement element => JsonNode.Parse(element.GetRawText()),
        _ => JsonSerializer.SerializeToNode(value)
    };

    private static string? Truncate(string? value, int max) =>
        value is null || value.Length <= max ? value : value[..max];
}

/// <summary>One outbox row. <see cref="Id"/> becomes the log row id, so a retried copy never saves it twice.</summary>
public sealed record AuditOutboxRow(Guid Id, string Kind, DateTime CreatedAtUtc, string PayloadJson);
