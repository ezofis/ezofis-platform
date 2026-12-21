using System.Text;
using System.Text.RegularExpressions;
using Npgsql;
using SaaSApp.ActivityLog.Application.Contracts;
using SaaSApp.ActivityLog.Infrastructure.Services;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Services;
using SaaSApp.Workflow.Infrastructure.Services.Tables;

namespace SaaSApp.Api.Services.Sandbox;

/// <summary>What the setup copy did, for the job result and logs.</summary>
public sealed record PushPreviewItem(string Kind, string Id, string Name, bool IsNew, bool IsMain);

public sealed record SetupCopyResult(int Workflows, int Forms, int Folders, int Rows, int Tables, IReadOnlyList<string> Notes);

/// <summary>
/// Setup copy between an App and its sandbox (Create sandbox: App → Sandbox, all setup; Push to App: Sandbox → App,
/// one item and what it uses). Setup only: definition rows keep their ids (so a later push updates instead of duplicating), the
/// per-item tables (workflow inbox/sent/…, form ezfb_*, folder items_*) are created empty with the sandbox's exact
/// structure, and the workflow and form designs (JSON) are copied blob to blob. Tables (Settings > Tables) an agent step reads go over without rows. Sandbox user ids and the tenant id are rewritten to the
/// App ones (users matched by email; unknown users fall back to the App owner). No documents, requests or history.
/// </summary>
public sealed partial class SandboxSetupCopier(IConfiguration configuration, ILoggerFactory loggerFactory, ILogger<SandboxSetupCopier> logger)
{
    private static readonly Regex GuidRx = new(@"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", RegexOptions.Compiled);

    // Numbered: the columns that tell two rows apart when the id is only a running number of that database.
    private sealed record CopySpec(string Table, string Where, string Kind, string[]? Numbered = null);

    // Kind: w = workflow ids, f = form ids, r = repository ids, c = connector ids. @ids is a text[] of that kind.
    private static readonly CopySpec[] Specs =
    [
        new("workflow.\"Workflows\"", "\"Id\"::text = ANY(@ids)", "w"),
        new("workflow.\"WorkflowSteps\"", "\"WorkflowId\"::text = ANY(@ids)", "w"),
        new("workflow.\"WorkflowUsers\"", "\"WorkflowId\"::text = ANY(@ids) AND NOT \"IsDeleted\"", "w", ["WorkflowId", "UserId", "GroupId", "UserCategory"]),
        new("workflow.\"WorkflowSecurity\"", "\"WorkflowId\"::text = ANY(@ids) AND NOT \"IsDeleted\"", "w", ["WorkflowId", "UserId", "UserCategory"]),
        new("workflow.\"WorkflowSlas\"", "\"WorkflowId\"::text = ANY(@ids)", "w"),
        new("dbo.\"wForm\"", "id::text = ANY(@ids) AND NOT COALESCE(\"isDeleted\", false)", "f"),
        new("dbo.\"wFormControl\"", "\"wFormId\"::text = ANY(@ids) AND NOT COALESCE(\"isDeleted\", false)", "f", ["wFormId", "jsonId", "parentId"]),
        new("dbo.\"wFormSecurity\"", "\"wFormId\"::text = ANY(@ids) AND NOT COALESCE(\"isDeleted\", false)", "f", ["wFormId", "userId", "userCategory"]),
        new("repository.\"Repositories\"", "\"Id\"::text = ANY(@ids) AND NOT \"IsDeleted\"", "r"),
        new("repository.\"RepositoryFields\"", "\"RepositoryId\"::text = ANY(@ids) AND NOT \"IsDeleted\"", "r"),
        new("repository.\"FolderSecurityPolicies\"", "\"RepositoryId\"::text = ANY(@ids) AND \"FolderId\" IS NULL AND NOT \"IsDeleted\"", "r"),
        new("repository.\"FolderSecurityPrincipals\"", "\"PolicyId\" IN (SELECT \"Id\" FROM repository.\"FolderSecurityPolicies\" WHERE \"RepositoryId\"::text = ANY(@ids) AND \"FolderId\" IS NULL AND NOT \"IsDeleted\")", "r"),
        new("dms.\"Repository\"", "\"Id\"::text = ANY(@ids)", "r"),
        new("dms.\"RepositoryFolderConfig\"", "\"RepositoryId\"::text = ANY(@ids)", "r"),
        // Email / ERP connectors the copied workflows point at (e.g. the AP mail-in connector). The mailbox link
        // (dbo.EmailIngestMailbox) is not copied, so the copy never starts reading the same inbox twice.
        new("dbo.\"connector\"", "\"Id\"::text = ANY(@ids) AND NOT \"IsDeleted\"", "c"),
    ];

    /// <summary>
    /// Create sandbox: copy ALL setup (every workflow, form and folder, plus what they point at) from the App into its
    /// new sandbox. Same ids, no documents; rows already in the target are kept.
    /// </summary>
    public async Task<SetupCopyResult> CopyAllAsync(
        string fromConn, Guid fromTenantId, string toConn, Guid toTenantId, string ownerEmail, CancellationToken ct)
    {
        var (w, r, f) = await AllIdsAsync(fromConn, ct);
        return await RunAsync(fromConn, fromTenantId, toConn, toTenantId, ownerEmail, w, r, f, false, ct);
    }

    /// <summary>Every workflow, folder and form id in a tenant DB (what CopyAllAsync copies).</summary>
    public async Task<(string[] Workflows, string[] Folders, string[] Forms)> AllIdsAsync(string conn, CancellationToken ct)
    {
        await using var src = new NpgsqlConnection(conn);
        await src.OpenAsync(ct);
        async Task<string[]> Ids(string table, string sql) =>
            await TableExistsAsync(src, table, ct) ? (await QueryAsync(src, sql, ct)).Select(r => r[0]).ToArray() : [];
        var w = await Ids("workflow.\"Workflows\"", "SELECT \"Id\"::text FROM workflow.\"Workflows\" WHERE NOT \"IsDeleted\"");
        var r = await Ids("repository.\"Repositories\"", "SELECT \"Id\"::text FROM repository.\"Repositories\" WHERE NOT \"IsDeleted\"");
        var f = await Ids("dbo.\"wForm\"", "SELECT id::text FROM dbo.\"wForm\" WHERE NOT COALESCE(\"isDeleted\", false)");
        return (w, r, f);
    }

    /// <summary>
    /// Push to App: copy one workflow / folder / form (by id) and what it uses, updating the App's copy of those items
    /// (same ids, upsert; only the field list of a form is replaced). Per-item tables get any new columns; their rows (documents, requests) are untouched.
    /// </summary>
    public Task<SetupCopyResult> PushAsync(
        string sandboxConn, Guid sandboxTenantId, string appConn, Guid appTenantId, string ownerEmail,
        string kind, string id, CancellationToken ct) => kind switch
        {
            "workflow" => RunAsync(sandboxConn, sandboxTenantId, appConn, appTenantId, ownerEmail, [id], [], [], true, ct),
            "folder" => RunAsync(sandboxConn, sandboxTenantId, appConn, appTenantId, ownerEmail, [], [id], [], true, ct),
            "form" => RunAsync(sandboxConn, sandboxTenantId, appConn, appTenantId, ownerEmail, [], [], [id], true, ct),
            _ => throw new ArgumentException("Kind must be workflow, folder or form.")
        };

    /// <summary>
    /// Push everything to App: copy the given workflows, folders and forms (and what they use) in one run, updating the
    /// App's copies (same ids, upsert; nothing deleted).
    /// </summary>
    public Task<SetupCopyResult> PushManyAsync(
        string sandboxConn, Guid sandboxTenantId, string appConn, Guid appTenantId, string ownerEmail,
        IReadOnlyCollection<string> workflowIds, IReadOnlyCollection<string> folderIds, IReadOnlyCollection<string> formIds,
        CancellationToken ct) =>
        RunAsync(sandboxConn, sandboxTenantId, appConn, appTenantId, ownerEmail, workflowIds, folderIds, formIds, true, ct);

    private async Task<SetupCopyResult> RunAsync(
        string sandboxConn, Guid sandboxTenantId, string appConn, Guid appTenantId, string ownerEmail,
        IReadOnlyCollection<string> workflowNames, IReadOnlyCollection<string> folderNames, IReadOnlyCollection<string> formIds,
        bool replace, CancellationToken ct)
    {
        var notes = new List<string>();
        await using var src = new NpgsqlConnection(sandboxConn);
        await using var dst = new NpgsqlConnection(appConn);
        await src.OpenAsync(ct);
        await dst.OpenAsync(ct);

        // Audit & Logs: a bulk copy is one event, not a row-change record per copied row.
        await AuditSessionSql.AuditOffAsync(dst, ct);

        var (w, f, r, c, wfJson, formJson) = await ResolveAsync(src, sandboxConn, sandboxTenantId, workflowNames, folderNames, formIds, notes, ct);
        if (replace) await RequireFreeFolderNamesAsync(src, dst, r, ct);

        var Rewrite = await BuildRewriteAsync(src, dst, sandboxTenantId, appTenantId, ownerEmail, notes, ct);

        // 3. Per-item tables first (empty, same structure as the sandbox).
        var suffixes = w.Concat(f).Concat(r).Select(id => id.Replace("-", "")[..8]).Distinct().ToArray();
        var tables = await ClonePerItemTablesAsync(src, dst, suffixes, ct);

        // 4. Definition rows. Push replaces the App's rows of these items (children first), in one transaction.
        var rows = 0;
        var active = new List<CopySpec>();
        foreach (var spec in Specs)
        {
            var specIds = spec.Kind switch { "w" => w, "f" => f, "c" => c, _ => r };
            if (specIds.Count == 0 || !await TableExistsAsync(src, spec.Table, ct)) continue;
            if (!await TableExistsAsync(dst, spec.Table, ct))
            {
                // New App DBs create some setup tables lazily (forms on first use): take the sandbox's structure.
                var parts = spec.Table.Split('.', 2);
                if (await CloneTableAsync(src, dst, parts[0], parts[1].Trim('"'), [], ct)) tables++;
            }
            active.Add(spec);
        }
        string[] IdsOf(CopySpec spec) => (spec.Kind switch { "w" => w, "f" => f, "c" => c, _ => r }).ToArray();
        var sourceRows = new Dictionary<CopySpec, List<string[]>>();
        foreach (var spec in active)
            sourceRows[spec] = await QueryAsync(src, $"SELECT row_to_json(t)::text FROM {spec.Table} t WHERE {spec.Where}", ct, IdsOf(spec));
        // Push updates rows in place (upsert on the primary key) and adds new ones. Nothing is deleted: App documents
        // point at these rows (e.g. a folder's items table), and removals are never automatic. Rows with a running
        // number as id are the exception: see CopyNumberedRowsAsync.
        var onConflict = new Dictionary<CopySpec, string>();
        foreach (var spec in active.Where(x => x.Numbered is null))
            onConflict[spec] = replace ? await UpsertClauseAsync(dst, spec.Table, ct) : "ON CONFLICT DO NOTHING";
        await using (var tx = await dst.BeginTransactionAsync(ct))
        {
            foreach (var spec in active)
            {
                if (spec.Numbered is not null)
                {
                    rows += await CopyNumberedRowsAsync(dst, tx, spec, sourceRows[spec].Select(x => Rewrite(x[0])), replace, ct);
                    continue;
                }
                foreach (var json in sourceRows[spec])
                {
                    await using var ins = new NpgsqlCommand(
                        $"INSERT INTO {spec.Table} OVERRIDING SYSTEM VALUE SELECT * FROM json_populate_record(NULL::{spec.Table}, @j::json) {onConflict[spec]}", dst, tx);
                    ins.Parameters.AddWithValue("j", Rewrite(json[0]));
                    rows += await ins.ExecuteNonQueryAsync(ct);
                }
            }
            await tx.CommitAsync(ct);
        }
        foreach (var spec in active)
            await FixSequencesAsync(dst, spec.Table, ct);

        // Before the designs that point at them.
        tables += await DataTableSetupCopy.CopyAsync(src, dst, await TableIdsAsync(src, wfJson, f, ct), Rewrite, notes, ct);
        await FormTableLinkStore.CopyAsync(src, dst, f, ct);

        // 5. Form and workflow designs (blob / file), ids rewritten.
        var dstForms = FormStorage(appTenantId, appConn);
        foreach (var (id, json) in formJson)
            await dstForms.SaveFormJsonAsync(id, Rewrite(json), ct);
        var dstJson = Storage(appTenantId, appConn);
        foreach (var (id, json) in wfJson)
            await dstJson.SaveWorkflowJsonAsync(id, Rewrite(json), ct);

        logger.LogInformation("Setup copy {Sandbox} → {App}: {W} workflows, {F} forms, {R} folders, {Rows} rows, {Tables} tables.",
            sandboxTenantId, appTenantId, w.Count, f.Count, r.Count, rows, tables);
        await RecordCopyEventAsync(dst, replace, ownerEmail, w.Count, f.Count, r.Count, ct);
        return new SetupCopyResult(w.Count, f.Count, r.Count, rows, tables, notes);
    }

    /// <summary>"Sandbox copied from App" / "Pushed from Sandbox": the one event that stands for the whole copy.</summary>
    private async Task RecordCopyEventAsync(
        NpgsqlConnection dst, bool push, string ownerEmail, int workflows, int forms, int folders, CancellationToken ct)
    {
        if (!configuration.GetValue<bool>("AuditLogDatabase:Enabled"))
            return;

        try
        {
            await using (var check = new NpgsqlCommand("SELECT to_regclass('activitylog.\"AuditOutbox\"') IS NOT NULL", dst))
            {
                if (await check.ExecuteScalarAsync(ct) is not true)
                    return;
            }

            var record = new AuditRecord(
                Category: "settings",
                Action: push ? "sandbox.pushed_to_app" : "sandbox.copied_from_app",
                Title: push
                    ? $"Pushed from Sandbox: {workflows} workflows, {forms} forms, {folders} folders"
                    : $"Sandbox copied from App: {workflows} workflows, {forms} forms, {folders} folders",
                TargetType: "sandbox",
                Context: new { workflows, forms, folders });
            var actor = new AuditActor("user", Name: ownerEmail, Email: ownerEmail);
            await AuditOutbox.AddAsync(dst, null, AuditOutbox.FromRecord(record, actor), ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "Could not record the sandbox copy in Audit & Logs");
        }
    }

    private async Task<(HashSet<string> W, HashSet<string> F, HashSet<string> R, HashSet<string> C, Dictionary<Guid, string> WfJson, Dictionary<string, string> FormJson)> ResolveAsync(
        NpgsqlConnection src, string sandboxConn, Guid sandboxTenantId,
        IReadOnlyCollection<string> workflowNames, IReadOnlyCollection<string> folderNames, IReadOnlyCollection<string> formIds,
        List<string> notes, CancellationToken ct)
    {
        // 1. What to copy: chosen workflows → their form / folder, plus chosen folders, then anything their JSON points at.
        // A new tenant creates some setup tables lazily (e.g. forms on first use): a missing table means "none yet".
        async Task<List<string[]>> Rows(string table, string sql) =>
            await TableExistsAsync(src, table, ct) ? await QueryAsync(src, sql, ct) : [];
        var workflows = await Rows("workflow.\"Workflows\"", "SELECT \"Id\"::text, \"Name\", COALESCE(\"FormId\", ''), COALESCE(\"RepositoryId\", '') FROM workflow.\"Workflows\" WHERE NOT \"IsDeleted\"");
        var forms = (await Rows("dbo.\"wForm\"", "SELECT id::text FROM dbo.\"wForm\" WHERE NOT COALESCE(\"isDeleted\", false)")).Select(r => r[0].ToLowerInvariant()).ToHashSet();
        var repos = await Rows("repository.\"Repositories\"", "SELECT \"Id\"::text, \"Name\" FROM repository.\"Repositories\" WHERE NOT \"IsDeleted\"");
        var repoIds = repos.Select(r => r[0].ToLowerInvariant()).ToHashSet();
        var connectorIds = (await Rows("dbo.\"connector\"", "SELECT \"Id\"::text FROM dbo.\"connector\" WHERE NOT \"IsDeleted\""))
            .Select(x => x[0].ToLowerInvariant()).ToHashSet();
        var c = new HashSet<string>();

        var wanted = workflowNames.Select(n => n.Trim()).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var w = workflows.Where(r => wanted.Contains(r[1]) || wanted.Contains(r[0])).Select(r => r[0].ToLowerInvariant()).ToHashSet();
        var f = workflows.Where(r => w.Contains(r[0].ToLowerInvariant())).Select(r => r[2].ToLowerInvariant())
            .Concat(formIds.Select(x => x.Trim().ToLowerInvariant())).Where(forms.Contains).ToHashSet();
        var wantedFolders = folderNames.Select(n => n.Trim()).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var r = repos.Where(x => wantedFolders.Contains(x[1]) || wantedFolders.Contains(x[0])).Select(x => x[0].ToLowerInvariant())
            .Concat(workflows.Where(x => w.Contains(x[0].ToLowerInvariant())).Select(x => x[3].ToLowerInvariant()).Where(repoIds.Contains))
            .ToHashSet();

        var wfJson = new Dictionary<Guid, string>();
        var srcJson = Storage(sandboxTenantId, sandboxConn);
        foreach (var id in w)
            if (await srcJson.GetWorkflowJsonAsync(Guid.Parse(id), ct) is { } json) wfJson[Guid.Parse(id)] = json;
            else notes.Add($"Workflow {id} has no saved design (JSON); copied without it.");

        // The connectors of synced tables that agent steps read go over too.
        var tableSources = (await DataTableSetupCopy.FindAsync(src, AgentTableIds(wfJson), ct)).Select(x => x.Source).ToList();

        // Lookups and links inside the workflow and form designs (e.g. a PO Master form used by Accounts Payable).
        var formJson = new Dictionary<string, string>();
        var read = new HashSet<string>();
        var srcForms = FormStorage(sandboxTenantId, sandboxConn);
        for (var pass = 0; pass < 5; pass++)
        {
            await ReadFormDesignsAsync(srcForms, f.Where(read.Add).ToList(), formJson, notes, ct);
            var found = GuidRx.Matches(string.Join('\n', wfJson.Values.Concat(tableSources).Concat(formJson.Values))).Select(m => m.Value.ToLowerInvariant()).ToHashSet();
            var before = f.Count + r.Count;
            f.UnionWith(found.Where(forms.Contains));
            r.UnionWith(found.Where(repoIds.Contains));
            c.UnionWith(found.Where(connectorIds.Contains));
            if (f.Count + r.Count == before) break;
        }
        await ReadFormDesignsAsync(srcForms, f.Where(read.Add).ToList(), formJson, notes, ct);

        // Tables that fields of those forms read may be synced through a connector of their own.
        foreach (var (_, _, source) in await DataTableSetupCopy.FindAsync(src, await TableIdsAsync(src, wfJson, f, ct), ct))
            c.UnionWith(GuidRx.Matches(source).Select(m => m.Value.ToLowerInvariant()).Where(connectorIds.Contains));

        return (w, f, r, c, wfJson, formJson);
    }

    /// <summary>Push to App popup: what will be sent (the item first, then what it uses) and whether App already has each.</summary>
    public async Task<IReadOnlyList<PushPreviewItem>> PreviewAsync(
        string sandboxConn, Guid sandboxTenantId, string appConn, string kind, string id, CancellationToken ct)
    {
        await using var src = new NpgsqlConnection(sandboxConn);
        await using var dst = new NpgsqlConnection(appConn);
        await src.OpenAsync(ct);
        await dst.OpenAsync(ct);
        var (w, f, r, _, wfJson, _) = await ResolveAsync(src, sandboxConn, sandboxTenantId,
            kind == "workflow" ? new[] { id } : Array.Empty<string>(), kind == "folder" ? new[] { id } : Array.Empty<string>(), kind == "form" ? new[] { id } : Array.Empty<string>(), new List<string>(), ct);

        var items = new List<PushPreviewItem>();
        async Task AddAsync(string itemKind, HashSet<string> ids, string table, string idCol, string nameCol)
        {
            if (ids.Count == 0 || !await TableExistsAsync(src, table, ct)) return;
            var names = await QueryAsync(src, $"SELECT {idCol}::text, COALESCE({nameCol}, '') FROM {table} WHERE {idCol}::text = ANY(@ids)", ct, ids.ToArray());
            var existing = await TableExistsAsync(dst, table, ct)
                ? (await QueryAsync(dst, $"SELECT {idCol}::text FROM {table} WHERE {idCol}::text = ANY(@ids)", ct, ids.ToArray())).Select(x => x[0].ToLowerInvariant()).ToHashSet()
                : [];
            foreach (var n in names)
            {
                var itemId = n[0].ToLowerInvariant();
                var main = itemKind == kind && string.Equals(itemId, id.Trim(), StringComparison.OrdinalIgnoreCase);
                items.Add(new PushPreviewItem(itemKind, itemId, n[1], !existing.Contains(itemId), main));
            }
        }
        await AddAsync("workflow", w, "workflow.\"Workflows\"", "\"Id\"", "\"Name\"");
        await AddAsync("form", f, "dbo.\"wForm\"", "id", "name");
        await AddAsync("folder", r, "repository.\"Repositories\"", "\"Id\"", "\"Name\"");
        await AddAsync("table", (await DataTableSetupCopy.FindAsync(src, await TableIdsAsync(src, wfJson, f, ct), ct)).Select(x => x.Id.ToString()).ToHashSet(),
            "workflow.data_tables", "id", "name");
        return items.OrderByDescending(x => x.IsMain).ToList();
    }

    private static HashSet<Guid> AgentTableIds(Dictionary<Guid, string> wfJson) =>
        wfJson.Values.SelectMany(WorkflowAgentTables.TablesRead).ToHashSet();

    /// <summary>The tables that agent steps or form fields read.</summary>
    private static async Task<HashSet<Guid>> TableIdsAsync(
        NpgsqlConnection src, Dictionary<Guid, string> wfJson, HashSet<string> formIds, CancellationToken ct)
    {
        var ids = AgentTableIds(wfJson);
        ids.UnionWith((await FormTableLinkStore.LinksOfAsync(src, formIds, ct)).Select(l => l.TableId));
        return ids;
    }

    /// <summary>Id rewrite: sandbox tenant id → App, users by email (unknown → owner), storage providers by code.</summary>
    private static async Task<Func<string, string>> BuildRewriteAsync(
        NpgsqlConnection src, NpgsqlConnection dst, Guid sandboxTenantId, Guid appTenantId, string ownerEmail, List<string> notes, CancellationToken ct)
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            [sandboxTenantId.ToString("D")] = appTenantId.ToString("D"),
            [sandboxTenantId.ToString("N")] = appTenantId.ToString("N"),
        };
        var dstUsers = (await QueryAsync(dst, "SELECT lower(\"Email\"), \"Id\"::text FROM users.\"Users\" WHERE NOT \"IsDeleted\"", ct)).ToDictionary(x => x[0], x => x[1]);
        dstUsers.TryGetValue(ownerEmail.Trim().ToLowerInvariant(), out var ownerId);
        var unmapped = 0;
        foreach (var u in await QueryAsync(src, "SELECT \"Id\"::text, lower(\"Email\") FROM users.\"Users\"", ct))
        {
            if (dstUsers.TryGetValue(u[1], out var appId)) map[u[0]] = appId;
            else if (ownerId != null) { map[u[0]] = ownerId; unmapped++; }
        }
        if (unmapped > 0) notes.Add($"{unmapped} sandbox user(s) not added to App; their places in the setup now point to the owner.");
        var dstProviders = (await QueryAsync(dst, "SELECT \"Code\", \"Id\"::text FROM repository.\"StorageProviders\" WHERE NOT \"IsDeleted\"", ct)).ToDictionary(x => x[0], x => x[1], StringComparer.OrdinalIgnoreCase);
        foreach (var p in await QueryAsync(src, "SELECT \"Code\", \"Id\"::text FROM repository.\"StorageProviders\"", ct))
            if (dstProviders.TryGetValue(p[0], out var appProvider)) map[p[1]] = appProvider;

        return s => GuidRx.Replace(s, m => map.TryGetValue(m.Value, out var v) ? (char.IsUpper(m.Value.FirstOrDefault(char.IsLetter)) ? v.ToUpperInvariant() : v) : m.Value)
            .Replace(sandboxTenantId.ToString("N"), appTenantId.ToString("N"), StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// For the ⋯ menus: each sandbox workflow / folder / form of <paramref name="kind"/> is "new" (not in App),
    /// "changed" (its setup rows differ from App's) or "same" (already moved, nothing to push).
    /// Rows are compared as jsonb after the id rewrite, so key order and user / tenant ids do not matter. Access that only
    /// App has is no change, as a push leaves it there. The design of a form counts too.
    /// </summary>
    public async Task<IReadOnlyDictionary<string, string>> ItemStatesAsync(
        string sandboxConn, Guid sandboxTenantId, string appConn, Guid appTenantId, string ownerEmail, string kind, CancellationToken ct)
    {
        await using var src = new NpgsqlConnection(sandboxConn);
        await using var dst = new NpgsqlConnection(appConn);
        await src.OpenAsync(ct);
        await dst.OpenAsync(ct);
        var rewrite = await BuildRewriteAsync(src, dst, sandboxTenantId, appTenantId, ownerEmail, [], ct);
        var specKind = kind switch { "workflow" => "w", "form" => "f", _ => "r" };
        var specs = Specs.Where(x => x.Kind == specKind).ToList();
        var main = specs[0];
        var states = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (!await TableExistsAsync(src, main.Table, ct)) return states;

        var idCol = kind == "form" ? "id" : "\"Id\"";
        var ids = (await QueryAsync(src, $"SELECT {idCol}::text FROM {main.Table} t", ct)).Select(x => x[0].ToLowerInvariant()).ToArray();
        if (ids.Length == 0) return states;

        // One signature per item: its rows in every setup table of this kind, as normalized jsonb text.
        async Task<Dictionary<string, List<string>>> SignaturesAsync(NpgsqlConnection conn, bool fromSandbox)
        {
            var sig = ids.ToDictionary(i => i, _ => new List<string>());
            foreach (var spec in specs)
            {
                if (!await TableExistsAsync(conn, spec.Table, ct)) continue;
                var key = spec == main ? idCol : spec.Where.Split("::text")[0].Trim();
                if (key.StartsWith("\"PolicyId\"")) continue; // principals: compared through their policy row
                foreach (var id in ids)
                {
                    var rows = await QueryAsync(conn, $"SELECT (row_to_json(t)::jsonb)::text FROM {spec.Table} t WHERE {spec.Where.Replace("ANY(@ids)", "ANY(@ids)")}", ct, [id]);
                    var texts = rows.Select(row => fromSandbox ? rewrite(row[0]) : row[0]).ToList();
                    sig[id].AddRange(spec.Numbered is null ? texts.Select(Normalize) : NumberedSignatures(spec, texts));
                }
            }
            foreach (var list in sig.Values) list.Sort(StringComparer.Ordinal);
            return sig;
        }

        var inApp = (await TableExistsAsync(dst, main.Table, ct))
            ? (await QueryAsync(dst, $"SELECT {idCol}::text FROM {main.Table} WHERE {idCol}::text = ANY(@ids)", ct, ids)).Select(x => x[0].ToLowerInvariant()).ToHashSet()
            : [];
        var srcSig = await SignaturesAsync(src, true);
        var dstSig = await SignaturesAsync(dst, false);
        foreach (var id in ids)
            states[id] = !inApp.Contains(id) ? "new" : SameSetup(srcSig[id], dstSig[id]) ? "same" : "changed";
        if (kind == "form")
            foreach (var id in await OtherDesignsAsync(FormStorage(sandboxTenantId, sandboxConn), FormStorage(appTenantId, appConn),
                         states.Where(x => x.Value == "same").Select(x => x.Key).ToList(), rewrite, ct))
                states[id] = "changed";
        return states;
    }

    /// <summary>jsonb text with keys sorted, so a rewritten sandbox row and an App row compare equal when they hold the same values.</summary>
    private static string Normalize(string json)
    {
        using var doc = System.Text.Json.JsonDocument.Parse(json);
        return Canon(doc.RootElement);
        static string Canon(System.Text.Json.JsonElement e) => e.ValueKind switch
        {
            System.Text.Json.JsonValueKind.Object => "{" + string.Join(",", e.EnumerateObject().OrderBy(p => p.Name, StringComparer.Ordinal).Select(p => System.Text.Json.JsonSerializer.Serialize(p.Name) + ":" + Canon(p.Value))) + "}",
            System.Text.Json.JsonValueKind.Array => "[" + string.Join(",", e.EnumerateArray().Select(Canon)) + "]",
            _ => e.GetRawText(),
        };
    }

    private WorkflowJsonStorageService Storage(Guid tenantId, string conn) =>
        new(new FixedTenantContext(tenantId, conn), configuration, loggerFactory.CreateLogger<WorkflowJsonStorageService>());

    private sealed class FixedTenantContext(Guid tenantId, string conn) : ITenantContext
    {
        public Guid? TenantId => tenantId;
        public string? ConnectionString => conn;
    }

    /// <summary>Creates, in the App DB, empty copies of the sandbox tables whose name carries one of the suffixes.</summary>
    private static async Task<int> ClonePerItemTablesAsync(NpgsqlConnection src, NpgsqlConnection dst, string[] suffixes, CancellationToken ct)
    {
        if (suffixes.Length == 0) return 0;
        var pattern = "(^|_)(" + string.Join('|', suffixes) + ")($|_)";
        var list = await QueryAsync(src, """
            SELECT table_schema, table_name FROM information_schema.tables
            WHERE table_type = 'BASE TABLE' AND table_schema IN ('workflow', 'dbo', 'repository', 'dms') AND table_name ~ @p
            ORDER BY table_name
            """, ct, null, ("p", pattern));
        var created = 0;
        var foreignKeys = new List<string>();
        foreach (var t in list)
            if (await CloneTableAsync(src, dst, t[0], t[1], foreignKeys, ct)) created++;
            else await AddMissingColumnsAsync(src, dst, t[0], t[1], ct);
        foreach (var fk in foreignKeys)
        {
            try { await using var cmd = new NpgsqlCommand(fk, dst); await cmd.ExecuteNonQueryAsync(ct); }
            catch (PostgresException) { /* referenced table not copied (e.g. shared lookup); the table still works */ }
        }
        return created;
    }

    /// <summary>Push: a table that already exists in App gets the sandbox's new columns (e.g. a new form field). Nullable, no data.</summary>
    private static async Task AddMissingColumnsAsync(NpgsqlConnection src, NpgsqlConnection dst, string schema, string name, CancellationToken ct)
    {
        const string colsSql = "SELECT a.attname, format_type(a.atttypid, a.atttypmod) FROM pg_attribute a WHERE a.attrelid = @t::regclass AND a.attnum > 0 AND NOT a.attisdropped";
        var full = $"\"{schema}\".\"{name}\"";
        var have = (await QueryAsync(dst, colsSql, ct, null, ("t", full))).Select(c => c[0]).ToHashSet();
        foreach (var c in await QueryAsync(src, colsSql, ct, null, ("t", full)))
            if (!have.Contains(c[0]))
            {
                await using var cmd = new NpgsqlCommand($"ALTER TABLE {full} ADD COLUMN IF NOT EXISTS \"{c[0]}\" {c[1]}", dst);
                await cmd.ExecuteNonQueryAsync(ct);
            }
    }

    /// <summary>Creates one table in the App DB with the sandbox's structure (columns, keys, indexes), no rows.</summary>
    private static async Task<bool> CloneTableAsync(NpgsqlConnection src, NpgsqlConnection dst, string schema, string name, List<string> foreignKeys, CancellationToken ct)
    {
        {
            var full = $"\"{schema}\".\"{name}\"";
            if (await TableExistsAsync(dst, full, ct)) return false;

            var cols = await QueryAsync(src, """
                SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull::text,
                       COALESCE(pg_get_expr(d.adbin, d.adrelid), ''), a.attidentity::text
                FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                WHERE a.attrelid = @t::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum
                """, ct, null, ("t", full));
            var ddl = new StringBuilder($"CREATE SCHEMA IF NOT EXISTS \"{schema}\";\n");
            var defs = new List<string>();
            foreach (var c in cols)
            {
                var def = $"\"{c[0]}\" {c[1]}";
                if (c[4] is "a" or "d") def += c[4] == "a" ? " GENERATED ALWAYS AS IDENTITY" : " GENERATED BY DEFAULT AS IDENTITY";
                else if (c[3].Length > 0)
                {
                    var seq = Regex.Match(c[3], @"nextval\('([^']+)'");
                    if (seq.Success) ddl.Append($"CREATE SEQUENCE IF NOT EXISTS {seq.Groups[1].Value};\n");
                    def += " DEFAULT " + c[3];
                }
                if (c[2] == "true") def += " NOT NULL";
                defs.Add(def);
            }
            var cons = await QueryAsync(src, "SELECT conname, pg_get_constraintdef(oid), contype::text FROM pg_constraint WHERE conrelid = @t::regclass", ct, null, ("t", full));
            foreach (var c in cons)
                if (c[2] == "f") foreignKeys.Add($"ALTER TABLE {full} ADD CONSTRAINT \"{c[0]}\" {c[1]};");
                else defs.Add($"CONSTRAINT \"{c[0]}\" {c[1]}");
            ddl.Append($"CREATE TABLE IF NOT EXISTS {full} (\n  {string.Join(",\n  ", defs)}\n);\n");
            var consNames = cons.Select(c => c[0]).ToHashSet();
            foreach (var ix in await QueryAsync(src, "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = @s AND tablename = @n", ct, null, ("s", schema), ("n", name)))
                if (!consNames.Contains(ix[0])) ddl.Append(Regex.Replace(ix[1], "^CREATE (UNIQUE )?INDEX ", "CREATE $1INDEX IF NOT EXISTS ")).Append(";\n");

            await using var cmd = new NpgsqlCommand(ddl.ToString(), dst);
            await cmd.ExecuteNonQueryAsync(ct);
            return true;
        }
    }

    /// <summary>ON CONFLICT (primary key) DO UPDATE SET every other column; DO NOTHING when the table has no primary key.</summary>
    private static async Task<string> UpsertClauseAsync(NpgsqlConnection dst, string table, CancellationToken ct)
    {
        var pk = (await QueryAsync(dst, """
            SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
            WHERE i.indrelid = @t::regclass AND i.indisprimary
            """, ct, null, ("t", table))).Select(c => c[0]).ToList();
        if (pk.Count == 0) return "ON CONFLICT DO NOTHING";
        var cols = (await QueryAsync(dst, """
            SELECT attname FROM pg_attribute WHERE attrelid = @t::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''
            """, ct, null, ("t", table))).Select(c => c[0]).Where(c => !pk.Contains(c)).ToList();
        if (cols.Count == 0) return "ON CONFLICT DO NOTHING";
        return $"ON CONFLICT ({string.Join(", ", pk.Select(c => $"\"{c}\""))}) DO UPDATE SET "
            + string.Join(", ", cols.Select(c => $"\"{c}\" = EXCLUDED.\"{c}\""));
    }

    private static async Task FixSequencesAsync(NpgsqlConnection dst, string table, CancellationToken ct)
    {
        var cols = await QueryAsync(dst, """
            SELECT a.attname FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
            WHERE a.attrelid = @t::regclass AND a.attnum > 0 AND NOT a.attisdropped
              AND (a.attidentity <> '' OR pg_get_expr(d.adbin, d.adrelid) LIKE 'nextval(%')
            """, ct, null, ("t", table));
        foreach (var c in cols)
        {
            await using var cmd = new NpgsqlCommand(
                $"SELECT setval(pg_get_serial_sequence(@t, @c), GREATEST(COALESCE((SELECT max(\"{c[0]}\") FROM {table}), 0), 1))", dst);
            cmd.Parameters.AddWithValue("t", table);
            cmd.Parameters.AddWithValue("c", c[0]);
            await cmd.ExecuteScalarAsync(ct);
        }
    }

    private static async Task<bool> TableExistsAsync(NpgsqlConnection conn, string table, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand("SELECT to_regclass(@t) IS NOT NULL", conn);
        cmd.Parameters.AddWithValue("t", table);
        return (bool)(await cmd.ExecuteScalarAsync(ct))!;
    }

    private static async Task<List<string[]>> QueryAsync(NpgsqlConnection conn, string sql, CancellationToken ct, string[]? ids = null, params (string Name, string Value)[] args)
    {
        await using var cmd = new NpgsqlCommand(sql, conn);
        if (ids != null) cmd.Parameters.AddWithValue("ids", ids);
        foreach (var (n, v) in args) cmd.Parameters.AddWithValue(n, v);
        var list = new List<string[]>();
        await using var rd = await cmd.ExecuteReaderAsync(ct);
        while (await rd.ReadAsync(ct))
        {
            var row = new string[rd.FieldCount];
            for (var i = 0; i < rd.FieldCount; i++) row[i] = rd.IsDBNull(i) ? "" : Convert.ToString(rd.GetValue(i))!;
            list.Add(row);
        }
        return list;
    }
}
