using System.Text.Json;
using System.Text.Json.Nodes;
using Npgsql;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Api.Services.Sandbox;

/// <summary>The App has something of its own in the way of the push. The message is meant for the user.</summary>
public sealed class SandboxPushConflictException(string userMessage) : Exception(userMessage)
{
    public string UserMessage => Message;
}

/// <summary>
/// The form designs (kept in the workspace's storage, not in dbo."wForm") and the rows whose id is a running number: each
/// database gives its own numbers, so the same number is another row in the App and must never be used to find one.
/// </summary>
public sealed partial class SandboxSetupCopier
{
    private const string FieldTable = "dbo.\"wFormControl\"";
    private const string AccessMark = "access:";

    private FormJsonStorageService FormStorage(Guid tenantId, string conn) =>
        new(new FixedTenantContext(tenantId, conn), configuration, loggerFactory.CreateLogger<FormJsonStorageService>());

    private static async Task ReadFormDesignsAsync(
        FormJsonStorageService storage, IReadOnlyList<string> formIds, Dictionary<string, string> designs, List<string> notes, CancellationToken ct)
    {
        foreach (var id in formIds)
            if (await storage.GetFormJsonAsync(id, ct) is { } json) designs[id] = json;
            else notes.Add($"Form {id} has no saved design (JSON); copied without it.");
    }

    /// <summary>The forms whose design in the App is missing or is not the sandbox's.</summary>
    private static async Task<IReadOnlyList<string>> OtherDesignsAsync(
        FormJsonStorageService sandbox, FormJsonStorageService app, IReadOnlyList<string> formIds, Func<string, string> rewrite, CancellationToken ct)
    {
        var other = new System.Collections.Concurrent.ConcurrentBag<string>();
        await Parallel.ForEachAsync(formIds, new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = ct }, async (id, token) =>
        {
            if (await sandbox.GetFormJsonAsync(id, token) is { } design && await app.GetFormJsonAsync(id, token) != rewrite(design))
                other.Add(id);
        });
        return other.ToList();
    }

    /// <summary>A folder name is unique in a workspace: say so instead of failing on the database rule.</summary>
    private static async Task RequireFreeFolderNamesAsync(NpgsqlConnection src, NpgsqlConnection dst, HashSet<string> folderIds, CancellationToken ct)
    {
        const string table = "repository.\"Repositories\"";
        if (folderIds.Count == 0 || !await TableExistsAsync(dst, table, ct)) return;
        var ids = folderIds.ToArray();
        var names = (await QueryAsync(src, $"SELECT \"Name\" FROM {table} WHERE \"Id\"::text = ANY(@ids) AND NOT \"IsDeleted\"", ct, ids)).Select(x => x[0]).ToHashSet();
        var taken = (await QueryAsync(dst, $"SELECT \"Name\" FROM {table} WHERE NOT \"Id\"::text = ANY(@ids) AND NOT \"IsDeleted\"", ct, ids))
            .Select(x => x[0]).FirstOrDefault(names.Contains);
        if (taken is not null)
            throw new SandboxPushConflictException($"App already has another folder named \"{taken}\". Rename one of the two folders, then push again. Nothing was changed in App.");
    }

    /// <summary>
    /// Rows with a running number as id, added under the App's own numbers. The fields of a form are replaced as a whole, as
    /// saving the form does. Access is added when the App does not have it yet; access given in the App stays.
    /// </summary>
    private static async Task<int> CopyNumberedRowsAsync(
        NpgsqlConnection dst, NpgsqlTransaction tx, CopySpec spec, IEnumerable<string> jsonRows, bool replace, CancellationToken ct)
    {
        var rows = jsonRows.Select(x => JsonNode.Parse(x)!.AsObject()).OrderBy(x => IdOf(x).Value!.GetValue<long>()).ToList();
        if (rows.Count == 0) return 0;
        var idName = IdOf(rows[0]).Key;
        var columns = string.Join(", ", (await QueryAsync(dst, """
            SELECT attname FROM pg_attribute WHERE attrelid = @t::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''
            """, ct, null, ("t", spec.Table))).Select(c => c[0]).Where(c => c != idName).Select(c => $"\"{c}\""));
        var insert = $"INSERT INTO {spec.Table} ({columns}) SELECT {columns} FROM json_populate_record(NULL::{spec.Table}, @j::json) n";

        if (spec.Table != FieldTable)
        {
            var same = string.Join(" AND ", spec.Numbered!.Select(c => $"t.\"{c}\" IS NOT DISTINCT FROM n.\"{c}\""));
            var deleted = rows[0].ContainsKey("IsDeleted") ? "IsDeleted" : "isDeleted";
            var added = 0;
            foreach (var row in rows)
            {
                await using var cmd = new NpgsqlCommand(
                    $"{insert} WHERE NOT EXISTS (SELECT 1 FROM {spec.Table} t WHERE {same} AND NOT COALESCE(t.\"{deleted}\", false))", dst, tx);
                cmd.Parameters.AddWithValue("j", row.ToJsonString());
                added += await cmd.ExecuteNonQueryAsync(ct);
            }
            return added;
        }

        var copied = 0;
        foreach (var form in rows.GroupBy(x => x["wFormId"]!.GetValue<string>()))
        {
            await using (var old = new NpgsqlCommand(replace
                ? $"DELETE FROM {spec.Table} WHERE \"wFormId\"::text = @f"
                : $"SELECT 1 FROM {spec.Table} WHERE \"wFormId\"::text = @f LIMIT 1", dst, tx))
            {
                old.Parameters.AddWithValue("f", form.Key);
                if (replace) await old.ExecuteNonQueryAsync(ct);
                else if (await old.ExecuteScalarAsync(ct) is not null) continue;
            }
            // A column of a table field names its field by number. The field has the lower number, so it is already there.
            var numbers = new Dictionary<long, long>();
            foreach (var row in form)
            {
                if (row["parentId"] is { } parent) row["parentId"] = numbers.GetValueOrDefault(parent.GetValue<long>());
                await using var cmd = new NpgsqlCommand($"{insert} RETURNING \"{idName}\"", dst, tx);
                cmd.Parameters.AddWithValue("j", row.ToJsonString());
                numbers[IdOf(row).Value!.GetValue<long>()] = Convert.ToInt64(await cmd.ExecuteScalarAsync(ct));
                copied++;
            }
        }
        return copied;
    }

    private static KeyValuePair<string, JsonNode?> IdOf(JsonObject row) =>
        row.First(x => string.Equals(x.Key, "id", StringComparison.OrdinalIgnoreCase));

    /// <summary>What to compare of such rows: access by who has it, a field without its numbers.</summary>
    private static IEnumerable<string> NumberedSignatures(CopySpec spec, IReadOnlyList<string> jsonRows)
    {
        var rows = jsonRows.Select(x => JsonNode.Parse(x)!.AsObject()).ToList();
        if (spec.Table != FieldTable)
            return rows.Select(row => AccessMark + spec.Table + JsonSerializer.Serialize(spec.Numbered!.Select(c => row[c]?.ToJsonString()))).Distinct().ToList();

        var names = rows.ToDictionary(x => IdOf(x).Value!.GetValue<long>(), x => x["jsonId"]?.GetValue<string>());
        return rows.Select(row =>
        {
            var text = row.DeepClone().AsObject();
            text.Remove(IdOf(row).Key);
            text["parentId"] = row["parentId"] is { } parent ? names.GetValueOrDefault(parent.GetValue<long>()) : null;
            return Normalize(text.ToJsonString());
        }).ToList();
    }

    private static bool SameSetup(List<string> sandbox, List<string> app) =>
        sandbox.SequenceEqual(app.Where(x => !x.StartsWith(AccessMark, StringComparison.Ordinal) || sandbox.Contains(x)));
}
