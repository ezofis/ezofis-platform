using System.Text.Json.Serialization;

namespace SaaSApp.Workflow.Application.Tables;

/// <summary>
/// Tenant data tables: user-defined tables (columns + rows) that forms use for lookups, in place of
/// master forms. A table is filled by hand or synced from OneDrive (Excel/CSV) or QuickBooks.
/// Access: tenant admins and the table's creator can do everything; other users get only what the
/// table's access list grants (view, add, edit, delete rows).
/// </summary>
public interface IDataTableService
{
    /// <summary>
    /// A connection reported changed records (webhook): syncs this tenant's tables that read the given
    /// record types from that account and add new records automatically. Returns how many tables synced.
    /// </summary>
    Task<int> SyncFromSourceEventAsync(
        Guid tenantId, string sourceType, string accountId, IReadOnlyCollection<string> entities,
        CancellationToken cancellationToken = default);

    Task<IReadOnlyList<DataTableListItemDto>> ListAsync(Guid tenantId, DataTableCaller caller, CancellationToken cancellationToken = default);

    Task<DataTableDto?> GetAsync(Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default);

    Task<DataTableDto> CreateAsync(Guid tenantId, DataTableCaller caller, DataTableUpsertDto request, CancellationToken cancellationToken = default);

    Task<DataTableDto?> UpdateAsync(Guid tenantId, DataTableCaller caller, Guid id, DataTableUpsertDto request, CancellationToken cancellationToken = default);

    /// <summary>Deletes a table. Refused with <see cref="DataTableInUseException"/> while an agent or workflow uses it, unless <paramref name="force"/>.</summary>
    Task<bool> DeleteAsync(Guid tenantId, DataTableCaller caller, Guid id, bool force = false, CancellationToken cancellationToken = default);

    /// <summary>What uses the table: agents that read or write it, and workflows whose SLA rules or agent step masters (a PO master) come from it. Null when there is no such table.</summary>
    Task<DataTableUsageDto?> UsageAsync(Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default);

    /// <summary>Deleted tables the caller manages (all for an admin, the caller's own otherwise), newest first.</summary>
    Task<IReadOnlyList<DataTableDeletedDto>> ListDeletedAsync(Guid tenantId, DataTableCaller caller, CancellationToken cancellationToken = default);

    /// <summary>Brings a deleted table back with its rows. Null when there is no such deleted table.</summary>
    Task<DataTableDto?> RestoreAsync(Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default);

    /// <summary>Removes a deleted table and its rows for good. False when there is no such deleted table the caller manages.</summary>
    Task<bool> PurgeAsync(Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default);

    /// <summary>Changes the name and/or description only. Managers only. Null when the table does not exist.</summary>
    Task<DataTableDto?> RenameAsync(Guid tenantId, DataTableCaller caller, Guid id, DataTableRenameDto request, CancellationToken cancellationToken = default);

    Task<DataTableRowPageDto?> ListRowsAsync(Guid tenantId, DataTableCaller caller, Guid id, DataTableRowQuery query, CancellationToken cancellationToken = default);

    Task<DataTableRowDto?> AddRowAsync(Guid tenantId, DataTableCaller caller, Guid id, IReadOnlyDictionary<string, object?> values, CancellationToken cancellationToken = default);

    Task<DataTableRowDto?> UpdateRowAsync(Guid tenantId, DataTableCaller caller, Guid id, Guid rowId, IReadOnlyDictionary<string, object?> values, CancellationToken cancellationToken = default);

    Task<bool> DeleteRowsAsync(Guid tenantId, DataTableCaller caller, Guid id, IReadOnlyList<Guid> rowIds, CancellationToken cancellationToken = default);

    /// <summary>The table's change log, newest first; with <paramref name="rowId"/>, the history of one row (also after it was deleted). Null when the table does not exist.</summary>
    Task<DataTableChangePageDto?> ListChangesAsync(Guid tenantId, DataTableCaller caller, Guid id, Guid? rowId, int page, int pageSize, CancellationToken cancellationToken = default);

    /// <summary>Agents (slugs) allowed to add and update rows. Null when the table does not exist; managers only.</summary>
    Task<IReadOnlyList<string>?> ListAgentWritersAsync(Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default);

    /// <summary>Allows or stops an agent writing to the table; managers only. False when the table does not exist.</summary>
    Task<bool> SetAgentWriterAsync(Guid tenantId, DataTableCaller caller, Guid id, string agent, bool allowed, CancellationToken cancellationToken = default);

    /// <summary>
    /// Saves the changes a finished agent run asked for, those it is allowed to make. Safe to call again for the same run.
    /// </summary>
    /// <param name="mayAddTo">Tables the run may add rows to without being allowed as a writer: in a sandbox, the masters its step reads.</param>
    Task<IReadOnlyList<DataTableAgentResult>> ApplyAgentChangesAsync(
        Guid tenantId, string agent, string runId, IReadOnlyList<DataTableAgentChange> changes,
        IReadOnlySet<Guid>? mayAddTo = null, CancellationToken cancellationToken = default);

    /// <summary>Reads the source's fields (file header or record fields) with sample values, without saving anything.</summary>
    Task<DataTableSourcePreviewDto> PreviewSourceAsync(DataTableSourceDto source, CancellationToken cancellationToken = default);

    /// <summary>Reads the field names and sample values of an uploaded .xlsx or .csv file.</summary>
    Task<DataTableSourcePreviewDto> PreviewFileAsync(Stream content, string fileName, string? sheetName, CancellationToken cancellationToken = default);

    /// <summary>Imports rows from an uploaded .xlsx or .csv file into a manual table, using a field → column mapping.</summary>
    Task<DataTableImportResultDto?> ImportFileAsync(
        Guid tenantId, DataTableCaller caller, Guid id, Stream content, string fileName, string? sheetName,
        IReadOnlyList<DataTableFieldMapDto> mapping, string? mode, CancellationToken cancellationToken = default);

    /// <summary>One-off import of rows from an external connection into a manual table, using a field → column mapping.</summary>
    Task<DataTableImportResultDto?> ImportAsync(Guid tenantId, DataTableCaller caller, Guid id, DataTableImportRequestDto request, CancellationToken cancellationToken = default);

    /// <summary>Replaces a synced table's rows with the source's current data. A long sync goes on after this returns (see <see cref="GetJobAsync"/>).</summary>
    Task<DataTableDto?> SyncAsync(Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default);

    /// <summary>The table's last import or sync: how far it got and whether it finished. Null when it had none.</summary>
    Task<DataTableJobDto?> GetJobAsync(Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default);
}

/// <summary>A row an agent run asked to add or update (<c>table_changes</c> of the run result).</summary>
public sealed record DataTableAgentChange
{
    [JsonPropertyName("table_id")] public string TableId { get; init; } = string.Empty;
    /// <summary>The name the agent knows the table by.</summary>
    [JsonPropertyName("table")] public string Table { get; init; } = string.Empty;
    /// <summary><c>add</c> or <c>update</c>.</summary>
    [JsonPropertyName("action")] public string Action { get; init; } = string.Empty;
    /// <summary>The column that says which row is meant.</summary>
    [JsonPropertyName("key")] public string Key { get; init; } = string.Empty;
    [JsonPropertyName("key_value")] public string KeyValue { get; init; } = string.Empty;
    [JsonPropertyName("values")] public Dictionary<string, string> Values { get; init; } = new();
}

/// <summary>What became of one change; <c>Reason</c> says why it was not saved.</summary>
public sealed record DataTableAgentResult(string TableName, string Action, string KeyValue, bool Applied, string? Reason);

/// <summary>The signed-in user calling the API.</summary>
public sealed record DataTableCaller(Guid UserId, bool IsAdmin);

/// <summary>Thrown when a table is deleted while something uses it; controllers map it to 409 and say what.</summary>
public sealed class DataTableInUseException : InvalidOperationException
{
    public DataTableInUseException(DataTableUsageDto usage)
        : base($"This table is used by {usage.Summary}. Deleting it makes them stop finding it; delete it anyway only when that is intended.")
    {
        Usage = usage;
    }

    public DataTableUsageDto Usage { get; }
}

/// <summary>Thrown when the caller may not do the action; controllers map it to 403.</summary>
public sealed class DataTableForbiddenException : InvalidOperationException
{
    public DataTableForbiddenException(string message) : base(message) { }
}

public static class DataTableSourceTypes
{
    public const string Manual = "MANUAL";
    public const string OneDrive = "ONEDRIVE";
    public const string Dropbox = "DROPBOX";
    public const string QuickBooks = "QUICKBOOKS";
    public const string SapXsuaa = "SAP_XSUAA";

    /// <summary>
    /// SLA rules: filled by hand with the SLA form's columns; a workflow's SLA can read its rows
    /// (see <see cref="SlaDataTable"/>).
    /// </summary>
    public const string Sla = "SLA";

    /// <summary>A Google Sheet, read through its link; handled like an Excel/CSV file (first tab).</summary>
    public const string GoogleSheets = "GOOGLE_SHEETS";

    /// <summary>Connections that hold Excel/CSV files.</summary>
    public static readonly string[] FileSources = [OneDrive, Dropbox, GoogleSheets];

    /// <summary>Every source a table can sync or import from today.</summary>
    public static readonly string[] Supported = [Manual, Sla, OneDrive, Dropbox, GoogleSheets, QuickBooks, SapXsuaa];

    public static bool IsFile(string? sourceType) =>
        FileSources.Contains(sourceType?.ToUpperInvariant());

    public static bool IsSynced(string? sourceType) =>
        !string.IsNullOrWhiteSpace(sourceType)
        && !IsByHand(sourceType);

    /// <summary>Rows are typed in or imported; there is no source to read.</summary>
    public static bool IsByHand(string? sourceType) =>
        string.Equals(sourceType, Manual, StringComparison.OrdinalIgnoreCase)
        || string.Equals(sourceType, Sla, StringComparison.OrdinalIgnoreCase);
}

/// <summary>
/// An SLA table as a workflow's SLA rules. Workflows save the table as <c>table:{id}</c> in slaMasterId,
/// where an SLA form's id would be; each row is a rule, as each form entry is.
/// </summary>
public static class SlaDataTable
{
    public const string IdPrefix = "table:";

    /// <summary>The table id when a saved slaMasterId names a table; false for a form id.</summary>
    public static bool TryParse(string? slaMasterId, out Guid tableId)
    {
        tableId = Guid.Empty;
        var text = slaMasterId?.Trim();
        return text != null
            && text.StartsWith(IdPrefix, StringComparison.OrdinalIgnoreCase)
            && Guid.TryParse(text[IdPrefix.Length..], out tableId);
    }

    /// <summary>The columns an SLA needs (found by name when it runs) that the table does not have.</summary>
    public static IReadOnlyList<string> MissingColumns(IReadOnlyList<DataTableColumnDto> columns)
    {
        bool Has(IEnumerable<DataTableColumnDto> list, string label) => list.Any(c =>
            Workflows.WorkflowSlaMasterEntry.NormalizeLabel(c.Label) == Workflows.WorkflowSlaMasterEntry.NormalizeLabel(label));

        var missing = new List<string>();
        if (!Has(columns, "Policy Name"))
            missing.Add("Policy Name");
        var steps = columns.Where(c => c.Type == "TABLE"
            && Has([c], Workflows.WorkflowSlaMasterEntry.SlaSteps)).SelectMany(c => c.Columns ?? []).ToList();
        if (steps.Count == 0)
            missing.Add(Workflows.WorkflowSlaMasterEntry.SlaSteps);
        else
            missing.AddRange(new[] { "After", "Time unit" }.Where(label => !Has(steps, label)));
        return missing;
    }
}

/// <summary>
/// Every connection type the tenant can add, and whether tables can read from it yet.
/// Kind: FILE (Excel/CSV in cloud storage) or RECORDS (business records such as QuickBooks vendors).
/// </summary>
public static class DataTableProviders
{
    private static readonly DataTableEntityDto[] QuickBooksEntities =
    [
        new("Customer", "Customers"),
        new("Vendor", "Vendors"),
        new("Item", "Items"),
        new("PurchaseOrder", "Purchase orders"),
        new("Invoice", "Invoices"),
        new("Bill", "Bills"),
        new("Estimate", "Estimates"),
        new("SalesReceipt", "Sales receipts"),
    ];

    public static readonly IReadOnlyList<DataTableProviderDto> All =
    [
        new(DataTableSourceTypes.OneDrive, "Microsoft OneDrive", "FILE", true, []),
        new(DataTableSourceTypes.Dropbox, "Dropbox", "FILE", true, []),
        new(DataTableSourceTypes.GoogleSheets, "Google Sheets", "FILE", true, []),
        new(DataTableSourceTypes.QuickBooks, "QuickBooks", "RECORDS", true, QuickBooksEntities),
        new(DataTableSourceTypes.SapXsuaa, "SAP BTP XSUAA", "RECORDS", true, [new("PurchaseOrder", "Purchase orders")]),
        new("SAP", "SAP S/4HANA Cloud", "RECORDS", false, []),
        new("GOOGLE_DRIVE", "Google Drive", "FILE", false, []),
        new("TEAMS", "Microsoft Teams", "FILE", false, []),
        new("GCP", "Google Cloud Storage", "FILE", false, []),
        new("OUTLOOK", "Office 365 Outlook", "RECORDS", false, []),
        new("GMAIL", "Gmail", "RECORDS", false, []),
    ];

    public static IReadOnlyList<DataTableEntityDto> EntitiesOf(string type) =>
        All.FirstOrDefault(p => p.Code == type)?.Entities ?? [];
}

public sealed record DataTableEntityDto(string Id, string Label);

public sealed record DataTableProviderDto(
    string Code,
    string Name,
    string Kind,
    bool Available,
    IReadOnlyList<DataTableEntityDto> Entities);

public static class DataTableColumnTypes
{
    public static readonly string[] All =
        ["TEXT", "LONG_TEXT", "NUMBER", "CURRENCY", "DATE", "DATETIME", "BOOLEAN", "EMAIL", "PHONE", "URL", "TABLE"];

    /// <summary>Types whose values sort as numbers.</summary>
    public static bool IsNumeric(string type) => type is "NUMBER" or "CURRENCY";
}

public static class DataTablePrincipalTypes
{
    public const string User = "USER";
    public const string Group = "GROUP";
}

/// <param name="SourceField">For synced tables: the source field (file header or record field) this column reads from.</param>
/// <param name="Columns">TABLE columns only: the inner columns of each nested row; their SourceField is a field of the nested record.</param>
/// <param name="IsKey">Key column: a row is told apart by its key columns together (a key is always required). Adding or editing a row
/// that repeats another row's key is refused; an import updates the row with the same key instead of adding one.</param>
public sealed record DataTableColumnDto(
    string Key,
    string Label,
    string Type,
    bool Required,
    string? SourceField = null,
    IReadOnlyList<DataTableColumnDto>? Columns = null,
    bool IsKey = false);

/// <param name="ConnectorId">OneDrive or QuickBooks connector.</param>
/// <param name="FilePath">OneDrive: path of the .xlsx or .csv file.</param>
/// <param name="SheetName">OneDrive Excel: worksheet name; first sheet when empty.</param>
/// <param name="Entity">QuickBooks / SAP: which records (Customer, Vendor, PurchaseOrder, …).</param>
/// <param name="SyncIntervalMinutes">0 = sync only by hand; otherwise the table re-syncs when opened after this long.</param>
public sealed record DataTableSourceDto(
    string Type,
    Guid? ConnectorId,
    string? FilePath,
    string? SheetName,
    string? Entity,
    int SyncIntervalMinutes,
    // REPLACE (default): each sync replaces every row with the source's records.
    // NEW: each sync adds the source's new records and updates changed ones; other rows stay.
    string? SyncMode = null);

public static class DataTableSyncModes
{
    public const string Replace = "REPLACE";
    public const string New = "NEW";

    /// <summary>How often a NEW-mode table checks its source for new records.</summary>
    public const int NewRecordsCheckMinutes = 5;
}

public sealed record DataTableAccessDto(
    string PrincipalType,
    Guid PrincipalId,
    string? PrincipalName,
    bool CanView,
    bool CanAdd,
    bool CanEdit,
    bool CanDelete);

/// <summary>What the caller may do with this table.</summary>
public sealed record DataTablePermissionsDto(bool CanView, bool CanAdd, bool CanEdit, bool CanDelete, bool CanManage);

public sealed record DataTableListItemDto(
    Guid Id,
    string Name,
    string? Description,
    string SourceType,
    int ColumnCount,
    int RowCount,
    DateTime? LastSyncedAtUtc,
    DateTime ModifiedAtUtc,
    string? ModifiedByName,
    string? CreatedByName,
    DataTablePermissionsDto Permissions);

public sealed record DataTableDto(
    Guid Id,
    string Name,
    string? Description,
    IReadOnlyList<DataTableColumnDto> Columns,
    DataTableSourceDto Source,
    IReadOnlyList<DataTableAccessDto> Access,
    int RowCount,
    DateTime? LastSyncedAtUtc,
    string? LastSyncError,
    DateTime CreatedAtUtc,
    Guid? CreatedBy,
    string? CreatedByName,
    DateTime ModifiedAtUtc,
    string? ModifiedByName,
    DataTablePermissionsDto Permissions);

public sealed record DataTableUpsertDto(
    string Name,
    string? Description,
    IReadOnlyList<DataTableColumnDto> Columns,
    DataTableSourceDto Source,
    IReadOnlyList<DataTableAccessDto> Access);

/// <summary>Changes a table's name and/or description only; columns, source and access stay as they are.</summary>
public sealed record DataTableRenameDto(string? Name, string? Description);

/// <param name="Filters">Per-column filters; a row must match all of them (and the search).</param>
public sealed record DataTableRowQuery(
    int Page, int PageSize, string? Search, string? SortBy, bool SortDesc,
    IReadOnlyList<DataTableColumnFilter>? Filters = null);

/// <summary>
/// One column's filter. Text columns use <c>Contains</c>, a yes/no column uses <c>Exact</c> ("true"/"false"),
/// number columns use <c>From</c>/<c>To</c> as the lowest/highest value, and date columns use them as the first/last
/// day (yyyy-MM-dd). Either end of a range can be left out.
/// </summary>
public sealed record DataTableColumnFilter(string Key, string? Contains = null, string? Exact = null, string? From = null, string? To = null);

public sealed record DataTableRowDto(
    Guid Id,
    IReadOnlyDictionary<string, object?> Values,
    DateTime ModifiedAtUtc,
    string? ModifiedByName,
    string? ChangedBy = null);

/// <summary>One entry of a table's change log. ChangedBy reads like "Ana Lopez via MCP (Claude, key …a1b2)" or "Agent price-updater".</summary>
public sealed record DataTableChangeDto(
    Guid Id,
    DateTime AtUtc,
    string Action,
    Guid? RowId,
    string ChangedBy,
    string? Agent,
    string? RunId,
    string? Via,
    IReadOnlyDictionary<string, object?>? OldValues,
    IReadOnlyDictionary<string, object?>? NewValues,
    int? RowCount,
    string? Note);

public sealed record DataTableChangePageDto(IReadOnlyList<DataTableChangeDto> Items, int Total, int Page, int PageSize);

public sealed record DataTableRowPageDto(IReadOnlyList<DataTableRowDto> Items, int Total, int Page, int PageSize);

/// <param name="SubFields">For a list field (Type TABLE): the fields found in its nested records.</param>
public sealed record DataTableSourceFieldDto(string Name, string Type, string? Sample, IReadOnlyList<string>? SubFields = null);

/// <summary>Fields of a source, how many records it has, and its first few records (field name → value).</summary>
/// <param name="MoreRows">True when only the first RowCount records were read and the source may have more.</param>
/// <param name="Sheets">An uploaded .xlsx file's sheet names, in order (the first is the main sheet); null for other sources.</param>
public sealed record DataTableSourcePreviewDto(
    IReadOnlyList<DataTableSourceFieldDto> Fields,
    int RowCount,
    IReadOnlyList<IReadOnlyDictionary<string, string?>>? SampleRows = null,
    bool MoreRows = false,
    IReadOnlyList<string>? Sheets = null);

public sealed record DataTableFieldMapDto(string ColumnKey, string SourceField);

public static class DataTableImportModes
{
    public const string Append = "APPEND";
    public const string Replace = "REPLACE";
}

/// <param name="Mode">APPEND adds rows; REPLACE deletes the table's rows first.</param>
public sealed record DataTableImportRequestDto(
    DataTableSourceDto Source,
    IReadOnlyList<DataTableFieldMapDto> Mapping,
    string? Mode);

/// <param name="Running">True when the import is still going: follow it with GET {id}/job. Imported and Skipped are the counts so far.</param>
public sealed record DataTableImportResultDto(int Imported, int Skipped, string Mode, bool Running = false);

/// <summary>The last import or sync of a table.</summary>
/// <param name="Kind">IMPORT or SYNC.</param>
/// <param name="Status">RUNNING, DONE or FAILED.</param>
/// <param name="Rows">Rows read so far.</param>
/// <param name="Error">Why it failed. A failed import or sync changes nothing.</param>
public sealed record DataTableJobDto(string Kind, string Status, int Rows, int Skipped, string? Error, DateTime StartedAtUtc);

/// <summary>Receives webhooks from connections and syncs the tables they feed.</summary>
public interface IDataTableWebhookService
{
    /// <summary>
    /// Checks a QuickBooks webhook call (signature over the raw body) and syncs the affected tables.
    /// Throws <see cref="UnauthorizedAccessException"/> for a bad signature.
    /// </summary>
    Task HandleQuickBooksAsync(string body, string? signature, CancellationToken cancellationToken = default);

    /// <summary>True when the QuickBooks verifier token is configured.</summary>
    bool QuickBooksEnabled { get; }

    /// <summary>True when <paramref name="signature"/> is Intuit's signature of <paramref name="body"/>.</summary>
    bool VerifyQuickBooks(string body, string? signature);
}


/// <summary>An agent that reads (and maybe changes) a table.</summary>
public sealed record DataTableUsedByAgentDto(string Name, string Slug, bool Live, bool Writes);

/// <summary>A workflow, or one of its stages, whose SLA rules, or an agent step's PO or vendor master, come from the table.</summary>
public sealed record DataTableUsedByWorkflowDto(Guid WorkflowId, string WorkflowName, string? StageName, bool Published);

/// <summary>A form with a field that takes its values from the table.</summary>
public sealed record DataTableUsedByFormDto(string FormId, string FormName);

public sealed record DataTableUsageDto(
    IReadOnlyList<DataTableUsedByAgentDto> Agents,
    IReadOnlyList<DataTableUsedByWorkflowDto> Workflows,
    /// <summary>Agents allowed to change rows (Settings > Tables > Agents).</summary>
    IReadOnlyList<string> AgentWriters,
    IReadOnlyList<DataTableUsedByFormDto>? Forms = null)
{
    public bool InUse => Agents.Count > 0 || Workflows.Count > 0 || Forms is { Count: > 0 };

    /// <summary>"2 agents (A, B) and 1 workflow (C)", or "nothing".</summary>
    public string Summary
    {
        get
        {
            var parts = new List<string>();
            if (Agents.Count > 0)
                parts.Add($"{Agents.Count} agent{(Agents.Count == 1 ? "" : "s")} ({string.Join(", ", Agents.Take(5).Select(a => a.Name))}{(Agents.Count > 5 ? ", …" : "")})");
            var flows = Workflows.Select(w => w.WorkflowName).Distinct().ToList();
            if (flows.Count > 0)
                parts.Add($"{flows.Count} workflow{(flows.Count == 1 ? "" : "s")} ({string.Join(", ", flows.Take(5))}{(flows.Count > 5 ? ", …" : "")})");
            if (Forms is { Count: > 0 } forms)
                parts.Add($"{forms.Count} form{(forms.Count == 1 ? "" : "s")} ({string.Join(", ", forms.Take(5).Select(f => f.FormName))}{(forms.Count > 5 ? ", …" : "")})");
            return parts.Count == 0 ? "nothing" : string.Join(" and ", parts);
        }
    }
}

public sealed record DataTableDeletedDto(
    Guid Id, string Name, string? Description, int RowCount, DateTime DeletedAtUtc, string? DeletedByName);
