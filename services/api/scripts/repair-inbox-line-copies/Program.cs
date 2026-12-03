using System.Text.Json;
using Npgsql;
using SaaSApp.Tools.RepairInboxLineCopies;
using SaaSApp.Workflow.Infrastructure.Services;

// See README.md. Dry run unless --apply is given; the connection string comes from the environment only.
const string ConnectionVariable = "EZOFIS_TENANT_CONNECTION";
const string Usage = "Usage: --tenant-id <guid> --workflow-id <guid> [--line-table <jsonId>] [--apply --backup <new file>]";

Guid tenantId = Guid.Empty, workflowId = Guid.Empty;
string? lineTable = null, backupPath = null;
var apply = false;
for (var i = 0; i < args.Length; i++)
{
    var value = i + 1 < args.Length ? args[i + 1] : null;
    switch (args[i])
    {
        case "--apply":
            apply = true;
            break;
        case "--tenant-id" when Guid.TryParse(value, out tenantId):
        case "--workflow-id" when Guid.TryParse(value, out workflowId):
            i++;
            break;
        case "--line-table" when value != null:
            lineTable = value;
            i++;
            break;
        case "--backup" when value != null:
            backupPath = value;
            i++;
            break;
        default:
            return Fail($"Unknown or incomplete argument '{args[i]}'. {Usage}");
    }
}

if (tenantId == Guid.Empty || workflowId == Guid.Empty)
    return Fail(Usage);
if (apply && backupPath is null)
    return Fail("--apply needs --backup <new file> so the old values can be put back.");

var connectionString = Environment.GetEnvironmentVariable(ConnectionVariable);
if (string.IsNullOrWhiteSpace(connectionString))
    return Fail($"Set {ConnectionVariable} to the tenant database connection string.");

await using var connection = new NpgsqlConnection(connectionString);
await connection.OpenAsync();
if (!apply)
{
    // The database itself refuses any write during a dry run.
    await using var readOnly = new NpgsqlCommand("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;", connection);
    await readOnly.ExecuteNonQueryAsync();
}

string? workflowFormId;
await using (var find = new NpgsqlCommand(
    """SELECT COALESCE("FormId", '') FROM workflow."Workflows" WHERE "Id" = @WorkflowId AND "TenantId" = @TenantId;""",
    connection))
{
    find.Parameters.AddWithValue("@WorkflowId", workflowId);
    find.Parameters.AddWithValue("@TenantId", tenantId);
    workflowFormId = await find.ExecuteScalarAsync() as string;
}

if (workflowFormId is null)
    return Fail("No workflow with that id belongs to that tenant in this database.");
if (string.IsNullOrWhiteSpace(workflowFormId))
    return Fail("The workflow has no form.");

var formId = FormIdNaming.NormalizeFormId(workflowFormId);
var controls = await LoadControlsAsync(connection, formId);
var ezfbName = $"ezfb_{FormIdNaming.GetEzfbTableSuffix(formId)}_items";
var ezfbColumns = await LoadColumnsAsync(connection, "dbo", ezfbName);

// CreateNew: an earlier backup is never overwritten.
await using var backup = apply ? new StreamWriter(new FileStream(backupPath!, FileMode.CreateNew, FileAccess.Write)) : null;

var suffix = workflowId.ToString("N")[..8];
int scanned = 0, affected = 0, written = 0, skipped = 0, forReview = 0;
foreach (var prefix in new[] { "inbox", "sent", "completed" })
{
    var table = $"{prefix}_{suffix}";
    if ((await LoadColumnsAsync(connection, "workflow", table)).Count == 0)
        continue;

    var rows = new List<(int Id, string? Instance, string? FormId, string? EntryId, string FormData)>();
    await using (var select = new NpgsqlCommand(
        $"""
        SELECT id, workflow_instance_id, form_id, form_entry_id, form_data
        FROM workflow.{table}
        WHERE (workflow_id = @Dashed OR workflow_id = @Compact) AND BTRIM(COALESCE(form_data, '')) <> ''
        ORDER BY id;
        """,
        connection))
    {
        select.Parameters.AddWithValue("@Dashed", workflowId.ToString("D"));
        select.Parameters.AddWithValue("@Compact", workflowId.ToString("N"));
        await using var reader = await select.ExecuteReaderAsync();
        while (await reader.ReadAsync())
            rows.Add((reader.GetInt32(0), Read(reader, 1), Read(reader, 2), Read(reader, 3), reader.GetString(4)));
    }

    foreach (var row in rows)
    {
        scanned++;
        var sameForm = !string.IsNullOrWhiteSpace(row.FormId)
            && string.Equals(FormIdNaming.NormalizeFormId(row.FormId), formId, StringComparison.OrdinalIgnoreCase);
        Guid.TryParse(row.EntryId, out var entryId);

        // The planner asks synchronously, so read the entry values it may need first.
        var stored = new Dictionary<int, StoredValue>();
        var probe = LineCopyRepair.Plan(row.FormData, controls, control =>
        {
            stored[control.Id] = StoredValue.Missing;
            return StoredValue.Missing;
        }, lineTable);
        if (probe.Findings.Count == 0)
            continue;

        if (sameForm && entryId != Guid.Empty)
        {
            foreach (var id in stored.Keys.ToList())
                stored[id] = await ReadStoredAsync(connection, ezfbName, ezfbColumns, controls.First(c => c.Id == id), entryId);
        }

        var plan = LineCopyRepair.Plan(row.FormData, controls, c => stored.GetValueOrDefault(c.Id, StoredValue.Missing), lineTable);
        foreach (var finding in plan.Findings)
        {
            // Names and counts only: cell values are tenant data and stay out of the console.
            Console.WriteLine(
                $"{(finding.Repaired ? "REPAIR" : "REVIEW")} {table} id={row.Id} instance={row.Instance} field=\"{finding.Label}\" ({finding.JsonId}): {finding.Detail}");
            if (!finding.Repaired)
                forReview++;
        }

        if (plan.FormDataJson is null)
            continue;
        affected++;
        if (!apply)
            continue;

        await backup!.WriteLineAsync(JsonSerializer.Serialize(new { table = $"workflow.{table}", id = row.Id, formData = row.FormData }));
        await backup.FlushAsync();

        // Only if the row still holds what was read: a ticket actioned in the meantime is left for the next run.
        await using var update = new NpgsqlCommand(
            $"UPDATE workflow.{table} SET form_data = @New WHERE id = @Id AND form_data = @Old;", connection);
        update.Parameters.AddWithValue("@New", plan.FormDataJson);
        update.Parameters.AddWithValue("@Id", row.Id);
        update.Parameters.AddWithValue("@Old", row.FormData);
        if (await update.ExecuteNonQueryAsync() == 1)
            written++;
        else
            skipped++;
    }
}

Console.WriteLine(apply
    ? $"Done: {scanned} row(s) read, {written} repaired, {skipped} changed meanwhile and skipped, {forReview} field(s) to check by hand."
    : $"Dry run: {scanned} row(s) read, {affected} would be repaired, {forReview} field(s) to check by hand. Nothing was written.");
return 0;

static int Fail(string message)
{
    Console.Error.WriteLine(message);
    return 2;
}

static string? Read(NpgsqlDataReader reader, int ordinal) => reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);

static async Task<List<FormControl>> LoadControlsAsync(NpgsqlConnection connection, string formId)
{
    // to_jsonb: "columnName" may not exist yet on an older tenant schema.
    await using var command = new NpgsqlCommand(
        """
        SELECT c.id, c."jsonId", c.name, c.type, COALESCE(c."parentId", 0), to_jsonb(c) ->> 'columnName'
        FROM dbo."wFormControl" c
        WHERE c."wFormId" = @FormId AND c."isDeleted" = false AND c."jsonId" IS NOT NULL AND BTRIM(c."jsonId") <> '';
        """,
        connection);
    command.Parameters.AddWithValue("@FormId", formId);
    var controls = new List<FormControl>();
    await using var reader = await command.ExecuteReaderAsync();
    while (await reader.ReadAsync())
        controls.Add(new FormControl(reader.GetInt32(0), reader.GetString(1).Trim(), Read(reader, 2), Read(reader, 3), reader.GetInt32(4), Read(reader, 5)));
    return controls;
}

static async Task<HashSet<string>> LoadColumnsAsync(NpgsqlConnection connection, string schema, string table)
{
    await using var command = new NpgsqlCommand(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = @Schema AND table_name = @Table;", connection);
    command.Parameters.AddWithValue("@Schema", schema);
    command.Parameters.AddWithValue("@Table", table.ToLowerInvariant());
    var columns = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    await using var reader = await command.ExecuteReaderAsync();
    while (await reader.ReadAsync())
        columns.Add(reader.GetString(0));
    return columns;
}

static async Task<StoredValue> ReadStoredAsync(
    NpgsqlConnection connection, string ezfbName, IReadOnlySet<string> ezfbColumns, FormControl control, Guid entryId)
{
    if (!EzfbColumnNaming.TryResolveEzfbColumn(control.ColumnName, control.Name, control.JsonId, ezfbColumns, out var column))
        return StoredValue.Missing;

    var escaped = column.Replace("\"", "\"\"", StringComparison.Ordinal);
    await using var command = new NpgsqlCommand(
        $"""SELECT "{escaped}"::text FROM dbo."{ezfbName}" WHERE item_id = @Id AND (is_deleted = false OR is_deleted IS NULL);""",
        connection);
    command.Parameters.AddWithValue("@Id", entryId);
    await using var reader = await command.ExecuteReaderAsync();
    return await reader.ReadAsync()
        ? new StoredValue(true, reader.IsDBNull(0) ? null : reader.GetString(0))
        : StoredValue.Missing;
}
