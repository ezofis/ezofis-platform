using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Caching.Memory;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>
/// Audit &amp; Logs shows names, never internal ids. The log keeps ids (a ticket's id, RoleId, UserId...), so when the page
/// reads it they are looked up in the tenant's own database: a ticket becomes its request number and workflow, a role
/// change "Admin → User", a folder field its folder. Done on read, so older entries read the same way. Anything that is
/// gone (a deleted role) reads "(removed)"; if the tenant database cannot be read the entries are shown as they are.
/// </summary>
public sealed partial class AuditNameResolver(
    ILogger<AuditNameResolver> logger,
    IMemoryCache cache,
    IWorkflowJsonStorageService workflowJson,
    IWorkflowLegacyMailboxSyncService mailbox,
    IWorkflowEzfbFormDataLoader formData)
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
            return rows.Select(AgentTitle).ToList();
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
            return rows.Select(AgentTitle).ToList();
        var tickets = rows.Where(r => r.TargetType == "ticket" && Guid.TryParse(r.TargetId, out _))
            .Select(r => Guid.Parse(r.TargetId!)).Distinct().ToList();
        await AddTitlesAsync(source, names, tickets, ct);
        return rows.Select((r, i) => AgentTitle(WithSubject(WithActor(Name(r, refs[i], names), refs[i], names)))).ToList();
    }

    /// <summary>
    /// "Ocr finished INV-0482.pdf" says nothing about the work: a finished agent run reads as what the agent did,
    /// "OCR extracted text from INV-0482.pdf", "Summary created for Circular 1.pdf", "Dashboard viewed for Accounts
    /// Payable". Done on read, so older entries read the same way. Review and failed runs keep their own wording.
    /// </summary>
    internal static AuditEventRow AgentTitle(AuditEventRow r)
    {
        if (TestTitle(r) is { } test)
            return test;
        if (r.Category != "agent" || r.Action != "agent.run_finished" || string.IsNullOrWhiteSpace(r.Agent))
            return r;
        var agent = r.Agent.Trim();
        var prefix = $"{agent} finished";
        if (!r.Title.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            return r;
        var subject = r.Title[prefix.Length..].Trim();
        if (subject.Length == 0)
            subject = Readable(r.TargetName) ?? "";
        var place = Readable(r.Place);
        string Of(string word) => subject.Length > 0 ? $" {word} {subject}" : place is not null ? $" {word} {place}" : "";
        string In() => place is not null ? $" in {place}" : "";

        var title = Key(agent) switch
        {
            "ocr" => subject.Length > 0 ? $"OCR extracted text from {subject}" : "OCR extracted text" + In(),
            "summary" => "Summary created" + Of("for"),
            "dashboard" => "Dashboard viewed" + Of("for"),
            "chatbot" or "assistant" => "Chatbot answered a question" + (subject.Length > 0 ? $" about {subject}" : In()),
            "reportagent" => "Report created" + Of("for"),
            "apagent" => subject.Length > 0 ? $"AP Agent processed {subject}" : "AP Agent processed an invoice" + In(),
            "fieldmap" or "fieldmapping" => "Fields mapped" + Of("for"),
            "tableagent" => "Table data read" + Of("from"),
            "retentionagent" => "Retention rules applied" + Of("to"),
            _ => $"{agent} completed" + (subject.Length > 0 ? $" {subject}" : In()),
        };
        if (Key(agent) != "ocr")
            return r with { Title = title };
        // "Ocr" is the service's name; people know it as OCR.
        return r with { Title = title, Agent = "OCR", ActorName = Key(r.ActorName ?? "") == "ocr" ? "OCR" : r.ActorName };
    }

    /// <summary>
    /// An Agent Builder run on sample data (a test set case or Try it) has no ticket: "AP Invoice finished" read as if a
    /// ticket was missing. It reads as a test: "AP Invoice answered a test case". Null when the entry is not a test run.
    /// </summary>
    internal static AuditEventRow? TestTitle(AuditEventRow r)
    {
        if (r.Category != "agent" || string.IsNullOrWhiteSpace(r.Agent) || !r.Action.StartsWith("agent.run_", StringComparison.Ordinal)
            || !ParseRefs(r.Refs).TryGetValue("Test", out var test) || string.IsNullOrEmpty(test))
            return null;
        var agent = r.Agent.Trim();
        var what = test switch { "evaluation" => "test case", "try" => "Try it run", _ => "test run" };
        var title = r.Action switch
        {
            "agent.run_review" => $"{agent} {what} sent for review",
            "agent.run_failed" => $"{agent} {what} failed",
            _ => test == "try" ? $"{agent} answered in Try it" : $"{agent} answered a {what}",
        };
        return r with { Title = title };
    }

    private static string Key(string agent) =>
        new string(agent.Where(char.IsLetterOrDigit).ToArray()).ToLowerInvariant();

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
            if (HiddenFields.Contains(field) || IsEmptyChange(c) || IsNotDeletedOnCreate(field, c, row))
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

    /// <summary>A field that had no value before and has none now ("Group: - → -") says nothing.</summary>
    internal static bool IsEmptyChange(JsonElement c) =>
        !c.TryGetProperty("large", out _) && IsBlank(c, "old") && IsBlank(c, "new");

    private static bool IsBlank(JsonElement c, string key) =>
        !c.TryGetProperty(key, out var v) || v.ValueKind == JsonValueKind.Null
        || v.ValueKind == JsonValueKind.String && string.IsNullOrWhiteSpace(v.GetString());

    /// <summary>"Is deleted: false" on something just created is noise.</summary>
    private static bool IsNotDeletedOnCreate(string field, JsonElement c, AuditEventRow row) =>
        field == "IsDeleted" && row.Action.EndsWith(".created", StringComparison.Ordinal)
        && c.TryGetProperty("new", out var v) && v.ValueKind == JsonValueKind.False;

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
            {
                // A ticket is known by its title (the workflow's Request Title field, e.g. the project), else its number.
                var label = t.Title ?? t.Number ?? Readable(r.TargetName);
                return r with
                {
                    Title = label is null ? r.Title : TicketInTitle().Replace(r.Title, label, 1),
                    TargetName = label, Place = t.Workflow, PlaceType = "workflow",
                };
            }
            case "role_permission" or "role_action" or "role_menu":
                return r with { TargetName = Ref("RoleId") ?? r.TargetName, Place = Ref("MenuId"), PlaceType = Ref("MenuId") is null ? null : "menu" };
            case "user_role":
                return r with { TargetName = Ref("UserId") ?? r.TargetName, Place = Ref("RoleId"), PlaceType = "role" };
            case "group_member":
                return r with { TargetName = Ref("UserId") ?? r.TargetName, Place = Ref("GroupId"), PlaceType = "group" };
            case "workflow_security" or "workflow_user":
                return r with
                {
                    Title = AccessTitle(r), TargetName = Ref("UserId") ?? Ref("GroupId") ?? r.TargetName,
                    Place = Ref("WorkflowId"), PlaceType = "workflow",
                };
            case "file":
                return r with { Place = Ref("RepositoryId"), PlaceType = Ref("RepositoryId") is null ? null : "folder" };
            case "repository_field":
                return r with { Place = Ref("RepositoryId"), PlaceType = "folder" };
        }
        if (Readable(r.TargetName) is null && Guid.TryParse(r.TargetId, out var id) && names.Name(id) is { } name)
            r = r with { TargetName = name };
        if (r.Place is null && Ref("WorkflowId") is { } wf)
            r = r with { Place = wf, PlaceType = "workflow" };
        else if (r.Place is null && Ref("RepositoryId") is { } folder)
            r = r with { Place = folder, PlaceType = "folder" };
        return r;
    }

    /// <summary>"Workflow User created" says little: "Workflow access given: RAJA" (the workflow is in its own column).</summary>
    internal static string AccessTitle(AuditEventRow r) =>
        r.Action[(r.Action.LastIndexOf('.') + 1)..] switch
        {
            "created" => "Workflow access given",
            "deleted" => "Workflow access removed",
            _ => "Workflow access changed",
        };

    /// <summary>
    /// Changes made by code with its own connection kept only the person's user id (trigger v3), and older
    /// "created" rows recorded as done by the system still carry it in CreatedBy: name that person.
    /// </summary>
    private static AuditEventRow WithActor(AuditEventRow r, Dictionary<string, string?> refs, Names names)
    {
        if (!string.IsNullOrWhiteSpace(r.ActorName) || r.ActorType == "agent")
            return r;
        var key = refs.ContainsKey("ActorId") ? "ActorId"
            : r.ActorType == "system" && r.Action.EndsWith(".created", StringComparison.Ordinal) ? "CreatedBy" : null;
        return key is not null && refs.TryGetValue(key, out var v) && Guid.TryParse(v, out var id) && names.Name(id) is { } who
            ? r with { ActorType = "user", ActorName = who }
            : r;
    }

    /// <summary>Who or what a change was about goes in its title: "User Role updated: UAT Tester".</summary>
    private static AuditEventRow WithSubject(AuditEventRow r) =>
        r.TargetType is null or "ticket" || Readable(r.TargetName) is not { } name
        || r.Title.Contains(name, StringComparison.OrdinalIgnoreCase)
            ? r
            : r with { Title = $"{r.Title}: {name}" };

    /// <summary>How agents name a ticket in a title: "ticket 3ca3…", "ticket QT-2026-00318" or "a ticket".</summary>
    [GeneratedRegex(@"\b(?:a ticket|ticket (?=\S*\d)\S+)", RegexOptions.IgnoreCase)]
    private static partial Regex TicketInTitle();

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
        public Dictionary<Guid, (string? Number, string Workflow, Guid WorkflowId, string? Title)> Tickets { get; } = [];
        public string? Name(Guid id) => Tickets.TryGetValue(id, out var t) ? t.Title ?? t.Number ?? t.Workflow : ById.GetValueOrDefault(id);
    }

    /// <summary>
    /// Each ticket's title, as the Requests page shows it: the value of the workflow's Request Title field(s)
    /// (settings.general.requestTitleFields / requestTitleField, first value or joined). Cached a few minutes.
    /// </summary>
    private async Task AddTitlesAsync(AuditLogSource source, Names names, IReadOnlyList<Guid> instances, CancellationToken ct)
    {
        foreach (var instance in instances)
        {
            if (!names.Tickets.TryGetValue(instance, out var t))
                continue;
            var title = await cache.GetOrCreateAsync($"audit-ticket-title:{source.TenantId:N}:{instance:N}", async e =>
            {
                e.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5);
                try
                {
                    var (fields, join) = await TitleFieldsAsync(source, t.WorkflowId, ct);
                    if (fields.Count == 0
                        || await mailbox.TryGetProcessFormIdentityAsync(t.WorkflowId, instance, ct) is not { } identity
                        || string.IsNullOrWhiteSpace(identity.FormId) || identity.FormEntryId is not { } entry || entry == Guid.Empty)
                        return null;
                    var values = await WorkflowFormFieldValues.ResolveAsync(formData, identity.FormId!, entry, null, null, null, ct);
                    var filled = fields.Select(f => values.TryGetValue(f, out var v) ? v?.Trim() : null)
                        .Where(v => !string.IsNullOrEmpty(v)).ToList();
                    return filled.Count == 0 ? null : join ? string.Join(" - ", filled) : filled[0];
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    logger.LogDebug(ex, "Audit & Logs: no title for ticket {InstanceId}; the request number is shown.", instance);
                    return null;
                }
            });
            if (!string.IsNullOrWhiteSpace(title))
                names.Tickets[instance] = t with { Title = title.Length > 120 ? title[..120] + "…" : title };
        }
    }

    private async Task<(List<string> Fields, bool Join)> TitleFieldsAsync(AuditLogSource source, Guid workflowId, CancellationToken ct) =>
        await cache.GetOrCreateAsync($"audit-title-fields:{source.TenantId:N}:{workflowId:N}", async e =>
        {
            e.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(10);
            var raw = await workflowJson.GetWorkflowJsonAsync(workflowId, ct);
            if (string.IsNullOrWhiteSpace(raw))
                return ([], false);
            using var doc = JsonDocument.Parse(raw);
            if (!doc.RootElement.TryGetProperty("settings", out var settings) || settings.ValueKind != JsonValueKind.Object
                || !settings.TryGetProperty("general", out var general) || general.ValueKind != JsonValueKind.Object)
                return ([], false);
            var fields = new List<string>();
            if (general.TryGetProperty("requestTitleFields", out var list) && list.ValueKind == JsonValueKind.Array)
                fields.AddRange(list.EnumerateArray().Where(v => v.ValueKind == JsonValueKind.String)
                    .Select(v => v.GetString()!.Trim()).Where(v => v.Length > 0).Distinct());
            if (fields.Count == 0 && general.TryGetProperty("requestTitleField", out var one) && one.ValueKind == JsonValueKind.String
                && one.GetString()?.Trim() is { Length: > 0 } single)
                fields.Add(single);
            var join = general.TryGetProperty("requestTitleMode", out var mode) && mode.ValueKind == JsonValueKind.String
                && mode.GetString() == "JOIN";
            return (fields, join);
        });

    /// <summary>
    /// The ids the search words name in the tenant DB: tickets by request number, people by name, email or
    /// sign-in name, and workflows / folders by name. Empty when nothing matches or the DB cannot be read.
    /// </summary>
    public async Task<IReadOnlyList<string>> SearchIdsAsync(AuditLogSource source, string? search, CancellationToken ct)
    {
        var term = search?.Trim();
        if (string.IsNullOrEmpty(term) || term.Length < 2 || string.IsNullOrEmpty(source.TenantConnectionString))
            return [];
        var like = "%" + term.Replace(@"\", @"\\").Replace("%", @"\%").Replace("_", @"\_") + "%";
        var ids = new HashSet<string>();
        try
        {
            var b = new NpgsqlConnectionStringBuilder(source.TenantConnectionString) { CommandTimeout = 15 };
            await using var conn = new NpgsqlConnection(b.ConnectionString);
            await conn.OpenAsync(ct);

            await using (var cmd = new NpgsqlCommand(
                """
                (SELECT "Id"::text FROM users."Users"
                  WHERE coalesce("DisplayName", '') ILIKE @q OR trim(concat_ws(' ', "FirstName", "LastName")) ILIKE @q
                     OR coalesce("Email", '') ILIKE @q OR coalesce("LoginName", '') ILIKE @q LIMIT 50)
                UNION (SELECT "Id"::text FROM workflow."Workflows" WHERE "Name" ILIKE @q LIMIT 20)
                UNION (SELECT "Id"::text FROM repository."Repositories" WHERE "Name" ILIKE @q LIMIT 20)
                """, conn))
            {
                cmd.Parameters.AddWithValue("q", like);
                await using var r = await cmd.ExecuteReaderAsync(ct);
                while (await r.ReadAsync(ct))
                    if (!r.IsDBNull(0))
                        ids.Add(r.GetString(0));
            }

            // Request numbers live in each workflow's own table, workflow_instances_<first 8 of its id>.
            var tables = new List<string>();
            await using (var cmd = new NpgsqlCommand(
                """
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'reference_number' AND NOT a.attisdropped
                WHERE n.nspname = 'workflow' AND c.relkind IN ('r', 'p') AND c.relname ~ '^workflow_instances_[0-9a-f]{8}$'
                """, conn))
            {
                await using var r = await cmd.ExecuteReaderAsync(ct);
                while (await r.ReadAsync(ct))
                    tables.Add(r.GetString(0));
            }
            if (tables.Count > 0)
            {
                var sql = string.Join(" UNION ALL ", tables.Select(t =>
                    $"(SELECT id::text FROM workflow.{t} WHERE reference_number::text ILIKE @q LIMIT 50)"));
                await using var cmd = new NpgsqlCommand(sql, conn);
                cmd.Parameters.AddWithValue("q", like);
                await using var r = await cmd.ExecuteReaderAsync(ct);
                while (await r.ReadAsync(ct))
                    if (!r.IsDBNull(0))
                        ids.Add(r.GetString(0));
            }
        }
        catch (Exception ex) when (ex is NpgsqlException or InvalidOperationException)
        {
            logger.LogWarning(ex, "Audit & Logs search could not read the tenant database");
        }
        return ids.Take(500).ToList();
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
                    names.Tickets[t.Instance] = (numbers.GetValueOrDefault(t.Instance), t.Name, t.Workflow, null);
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
