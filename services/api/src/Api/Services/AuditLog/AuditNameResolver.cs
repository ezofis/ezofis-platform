using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Npgsql;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>
/// Audit &amp; Logs shows names, never internal ids. The log keeps ids (a ticket's id, RoleId, UserId...), so when the page
/// reads it they are looked up in the tenant's own database: a ticket becomes its request number and workflow, a role
/// change "Admin → User", a folder field its folder. Done on read, so older entries read the same way. Anything that is
/// gone (a deleted role) reads "(removed)"; if the tenant database cannot be read the entries are shown as they are.
/// </summary>
public sealed partial class AuditNameResolver(ILogger<AuditNameResolver> logger)
{
    /// <summary>Fields that say nothing to the customer: the row's own id, the tenant, and when/who (shown as "Done by").</summary>
    private static readonly HashSet<string> HiddenFields = new(StringComparer.OrdinalIgnoreCase)
    {
        "Id", "TenantId", "CreatedAtUtc", "CreatedBy", "ConcurrencyStamp", "NormalizedName", "NormalizedEmail",
        "SqlColumnName", "ItemsTableName", "StageTableName",
    };

    private const string Removed = "(removed)";

    public async Task<IReadOnlyList<AuditEventRow>> NameRowsAsync(AuditLogSource source, IReadOnlyList<AuditEventRow> rows,
        CancellationToken ct)
    {
        if (rows.Count == 0 || string.IsNullOrEmpty(source.TenantConnectionString))
            return rows;
        var refs = rows.Select(r => ParseRefs(r.Refs)).ToList();
        var ids = new HashSet<Guid>();
        for (var i = 0; i < rows.Count; i++)
        {
            foreach (var v in refs[i].Values)
                if (Guid.TryParse(v, out var g))
                    ids.Add(g);
            if (Guid.TryParse(rows[i].TargetId, out var t))
                ids.Add(t);
        }
        var names = await LookupAsync(source, ids, ct);
        if (names is null)
            return rows;
        return rows.Select((r, i) => Name(r, refs[i], names)).ToList();
    }

    public async Task<AuditEventDetail> NameDetailAsync(AuditLogSource source, AuditEventDetail detail, CancellationToken ct)
    {
        var row = (await NameRowsAsync(source, [detail.Event], ct))[0];
        detail = await WithTicketLinkAsync(source, detail, ct);
        if (detail.Changes is not { ValueKind: JsonValueKind.Array } changes)
            return detail with { Event = row };

        var ids = new HashSet<Guid>();
        foreach (var c in changes.EnumerateArray())
            foreach (var key in new[] { "old", "new" })
                if (c.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String && Guid.TryParse(v.GetString(), out var g))
                    ids.Add(g);
        var names = ids.Count == 0 ? new Names() : await LookupAsync(source, ids, ct);

        var list = new JsonArray();
        foreach (var c in changes.EnumerateArray())
        {
            var field = c.TryGetProperty("field", out var f) ? f.GetString() ?? "" : "";
            if (HiddenFields.Contains(field))
                continue;
            var node = JsonNode.Parse(c.GetRawText())!.AsObject();
            var isRef = field.Length > 2 && field.EndsWith("Id", StringComparison.Ordinal);
            if (names is not null)
                foreach (var key in new[] { "old", "new" })
                    if (c.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String && Guid.TryParse(v.GetString(), out var g))
                        node[key] = names.Name(g) ?? (isRef ? Removed : v.GetString());
            node["field"] = Label(isRef && names is not null ? field[..^2] : field);
            list.Add(node);
        }
        return detail with { Event = row, Changes = JsonSerializer.SerializeToElement(list) };
    }

    /// <summary>Older agent entries kept only the ticket's id: add its workflow so the popup can open the ticket.</summary>
    private async Task<AuditEventDetail> WithTicketLinkAsync(AuditLogSource source, AuditEventDetail detail, CancellationToken ct)
    {
        var e = detail.Event;
        if (e.TargetType != "ticket" || !Guid.TryParse(e.TargetId, out var instance)
            || detail.Context is { ValueKind: JsonValueKind.Object } c && c.TryGetProperty("workflow_id", out _))
            return detail;
        if (await LookupAsync(source, [instance], ct) is not { } names || !names.Tickets.TryGetValue(instance, out var t))
            return detail;
        var context = detail.Context is { ValueKind: JsonValueKind.Object } ctx ? JsonNode.Parse(ctx.GetRawText())!.AsObject() : new JsonObject();
        context["workflow_id"] = t.WorkflowId.ToString();
        context["instance_id"] = instance.ToString();
        return detail with { Context = JsonSerializer.SerializeToElement(context) };
    }

    /// <summary>"PermissionKey" → "Permission key", "RoleId" (already cut to "Role") → "Role".</summary>
    internal static string Label(string field)
    {
        if (string.IsNullOrEmpty(field) || field.Contains(' ') || field.Contains('_'))
            return field.Replace('_', ' ');
        var words = Words().Split(field).Where(w => w.Length > 0).ToList();
        if (words.Count == 0)
            return field;
        var text = string.Join(' ', words.Select((w, i) => i == 0 || w.All(char.IsUpper) ? w : w.ToLowerInvariant()));
        return text.Replace(" utc", "", StringComparison.Ordinal);
    }

    [GeneratedRegex("(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")]
    private static partial Regex Words();

    /// <summary>"On" (what the entry is about) and where it lives (workflow, folder, role) in words.</summary>
    private static AuditEventRow Name(AuditEventRow r, Dictionary<string, string?> refs, Names names)
    {
        string? Ref(string key) => refs.TryGetValue(key, out var v) && Guid.TryParse(v, out var g) ? names.Name(g) : null;

        switch (r.TargetType)
        {
            case "ticket" when Guid.TryParse(r.TargetId, out var instance) && names.Tickets.TryGetValue(instance, out var t):
                return r with { TargetName = Readable(r.TargetName) ?? t.Number, Place = t.Workflow, PlaceType = "workflow" };
            case "role_permission" or "role_action" or "role_menu":
                return r with { TargetName = Ref("RoleId") ?? r.TargetName, Place = Ref("MenuId"), PlaceType = Ref("MenuId") is null ? null : "menu" };
            case "user_role":
                return r with { TargetName = Ref("UserId") ?? r.TargetName, Place = Ref("RoleId"), PlaceType = "role" };
            case "group_member":
                return r with { TargetName = Ref("UserId") ?? r.TargetName, Place = Ref("GroupId"), PlaceType = "group" };
            case "workflow_security" or "workflow_user":
                return r with { TargetName = Ref("UserId") ?? r.TargetName, Place = Ref("WorkflowId"), PlaceType = "workflow" };
            case "repository_field":
                return r with { Place = Ref("RepositoryId"), PlaceType = "folder" };
        }
        if (Readable(r.TargetName) is null && Guid.TryParse(r.TargetId, out var id) && names.Name(id) is { } name)
            r = r with { TargetName = name };
        if (r.Place is null && Ref("WorkflowId") is { } wf)
            r = r with { Place = wf, PlaceType = "workflow" };
        return r;
    }

    private static string? Readable(string? v) =>
        string.IsNullOrWhiteSpace(v) || Guid.TryParse(v, out _) ? null : v.Trim();

    private static Dictionary<string, string?> ParseRefs(string? json)
    {
        if (string.IsNullOrEmpty(json))
            return [];
        try
        {
            return JsonSerializer.Deserialize<Dictionary<string, string?>>(json) ?? [];
        }
        catch (JsonException)
        {
            return [];
        }
    }

    private sealed class Names
    {
        public Dictionary<Guid, string> ById { get; } = [];
        public Dictionary<Guid, (string? Number, string Workflow, Guid WorkflowId)> Tickets { get; } = [];
        public string? Name(Guid id) => Tickets.TryGetValue(id, out var t) ? t.Number ?? t.Workflow : ById.GetValueOrDefault(id);
    }

    /// <summary>Null when the tenant database could not be read.</summary>
    private async Task<Names?> LookupAsync(AuditLogSource source, HashSet<Guid> ids, CancellationToken ct)
    {
        var names = new Names();
        if (ids.Count == 0)
            return names;
        try
        {
            var b = new NpgsqlConnectionStringBuilder(source.TenantConnectionString) { CommandTimeout = 15 };
            await using var conn = new NpgsqlConnection(b.ConnectionString);
            await conn.OpenAsync(ct);
            var arr = ids.ToArray();

            var tickets = new List<(Guid Instance, Guid Workflow, string Name)>();
            await using (var cmd = new NpgsqlCommand(
                """
                SELECT 'ticket', "InstanceId", "WorkflowName", "WorkflowId" FROM workflow."WorkflowInstanceLookup" WHERE "InstanceId" = ANY(@ids)
                UNION ALL SELECT 'x', "Id", "Name", NULL FROM users."Roles" WHERE "Id" = ANY(@ids)
                UNION ALL SELECT 'x', "Id", "Name", NULL FROM users."Groups" WHERE "Id" = ANY(@ids)
                UNION ALL SELECT 'x', "Id", coalesce(nullif("DisplayName", ''), nullif(trim(concat_ws(' ', "FirstName", "LastName")), ''), "Email"), NULL
                          FROM users."Users" WHERE "Id" = ANY(@ids)
                UNION ALL SELECT 'x', "Id", "Label", NULL FROM users."Menus" WHERE "Id" = ANY(@ids)
                UNION ALL SELECT 'x', "Id", "Name", NULL FROM workflow."Workflows" WHERE "Id" = ANY(@ids)
                UNION ALL SELECT 'x', "Id", "Name", NULL FROM repository."Repositories" WHERE "Id" = ANY(@ids)
                UNION ALL SELECT 'x', "Id", "Name", NULL FROM repository."RepositoryFields" WHERE "Id" = ANY(@ids)
                """, conn))
            {
                cmd.Parameters.AddWithValue("ids", arr);
                await using var r = await cmd.ExecuteReaderAsync(ct);
                while (await r.ReadAsync(ct))
                {
                    if (r.IsDBNull(2))
                        continue;
                    if (r.GetString(0) == "ticket")
                        tickets.Add((r.GetGuid(1), r.GetGuid(3), r.GetString(2)));
                    else
                        names.ById.TryAdd(r.GetGuid(1), r.GetString(2));
                }
            }

            // The request number lives in the workflow's own table, workflow_instances_<first 8 of its id>.
            foreach (var group in tickets.GroupBy(t => t.Workflow))
            {
                var table = $"workflow.workflow_instances_{group.Key.ToString("N")[..8]}";
                var numbers = new Dictionary<Guid, string>();
                await using (var check = new NpgsqlCommand("SELECT to_regclass(@t) IS NOT NULL", conn))
                {
                    check.Parameters.AddWithValue("t", table);
                    if (await check.ExecuteScalarAsync(ct) is true)
                    try
                    {
                        await using var cmd = new NpgsqlCommand(
                            $"SELECT id::text, reference_number::text FROM {table} WHERE id::text = ANY(@ids)", conn);
                        cmd.Parameters.AddWithValue("ids", group.Select(t => t.Instance.ToString()).ToArray());
                        await using var r = await cmd.ExecuteReaderAsync(ct);
                        while (await r.ReadAsync(ct))
                            if (!r.IsDBNull(1) && Guid.TryParse(r.GetString(0), out var id) && !string.IsNullOrWhiteSpace(r.GetString(1)))
                                numbers[id] = r.GetString(1).Trim();
                    }
                    catch (PostgresException) // a workflow table without request numbers: the workflow name is still shown
                    {
                    }
                }
                foreach (var t in group)
                    names.Tickets[t.Instance] = (numbers.GetValueOrDefault(t.Instance), t.Name, t.Workflow);
            }
            return names;
        }
        catch (Exception ex) when (ex is NpgsqlException or TimeoutException or InvalidOperationException)
        {
            logger.LogWarning(ex, "Audit & Logs: names for tenant {TenantId} could not be read; ids are left out.", source.TenantId);
            return null;
        }
    }
}
