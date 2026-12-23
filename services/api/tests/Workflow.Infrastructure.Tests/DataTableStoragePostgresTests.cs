using System.Diagnostics;
using System.Reflection;
using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.SharedKernel.Audit;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Services.Tables;
using Xunit.Abstractions;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// Data table rows in a real database: each table's own storage, moving the old shared table, and big imports.
/// Runs when AB_TEST_PG names a PostgreSQL server (admin connection); TABLE_TEST_ROWS sets the size of the big import.
/// </summary>
public sealed class DataTableStoragePostgresTests(ITestOutputHelper output)
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");
    private static readonly int BigRows = int.TryParse(Environment.GetEnvironmentVariable("TABLE_TEST_ROWS"), out var n) ? n : 12_000;
    private static readonly Guid Tenant = Guid.NewGuid();
    private static readonly DataTableCaller User = new(Guid.NewGuid(), true);

    private const string OldSchema = """
        CREATE SCHEMA workflow;
        CREATE TABLE workflow.data_tables (
            id uuid NOT NULL CONSTRAINT pk_data_tables PRIMARY KEY, tenant_id uuid NOT NULL, name varchar(200) NOT NULL,
            description text NULL, columns_json jsonb NOT NULL DEFAULT '[]'::jsonb, source_type varchar(32) NOT NULL DEFAULT 'MANUAL',
            source_config_json jsonb NULL, sync_interval_minutes integer NOT NULL DEFAULT 0, last_synced_at_utc timestamptz NULL,
            last_sync_error text NULL, row_count integer NOT NULL DEFAULT 0, created_by uuid NULL,
            created_at_utc timestamptz NOT NULL DEFAULT now(), modified_by uuid NULL, modified_at_utc timestamptz NOT NULL DEFAULT now(),
            is_deleted boolean NOT NULL DEFAULT false);
        CREATE TABLE workflow.data_table_rows (
            id uuid NOT NULL CONSTRAINT pk_data_table_rows PRIMARY KEY,
            table_id uuid NOT NULL REFERENCES workflow.data_tables(id) ON DELETE CASCADE,
            external_id varchar(200) NULL, data jsonb NOT NULL DEFAULT '{}'::jsonb, created_by uuid NULL,
            created_at_utc timestamptz NOT NULL DEFAULT now(), modified_by uuid NULL, modified_at_utc timestamptz NOT NULL DEFAULT now());
        CREATE INDEX ix_data_table_rows_table ON workflow.data_table_rows (table_id, created_at_utc DESC);
        """;

    [Fact]
    public async Task Old_rows_move_to_their_own_tables()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (conn, drop) = await ScratchAsync();
        try
        {
            var ids = Enumerable.Range(0, 3).Select(_ => Guid.NewGuid()).ToArray();
            await ExecAsync(conn, OldSchema);
            for (var t = 0; t < 3; t++)
                await ExecAsync(conn, $$"""
                    INSERT INTO workflow.data_tables (id, tenant_id, name, columns_json, source_type, row_count, is_deleted)
                    VALUES ('{{ids[t]}}', '{{Tenant}}', 'T{{t}}', '[{"key":"n","label":"N","type":"NUMBER","required":false}]', '{{(t == 1 ? "QUICKBOOKS" : "MANUAL")}}', {{(t + 1) * 100}}, {{(t == 2 ? "true" : "false")}});
                    INSERT INTO workflow.data_table_rows (id, table_id, external_id, data, created_at_utc)
                    SELECT gen_random_uuid(), '{{ids[t]}}', 'x' || i, jsonb_build_object('n', i), timestamptz '2026-01-01' + i * interval '1 minute'
                    FROM generate_series(1, {{(t + 1) * 100}}) i;
                    """);
            const string fingerprint = "SELECT md5(string_agg(concat_ws('|', id, table_id, external_id, data, created_at_utc, modified_at_utc), ',' ORDER BY id)) FROM workflow.";
            var before = await ScalarAsync<string>(conn, fingerprint + "data_table_rows");

            var service = Service(conn);
            var page = await service.ListRowsAsync(Tenant, User, ids[0], new DataTableRowQuery(1, 100, null, "__created", false));

            Assert.Equal(100, page!.Total);
            Assert.Equal(Enumerable.Range(1, 100).Select(i => (decimal)i), page.Items.Select(r => Convert.ToDecimal(r.Values["n"]!.ToString())));
            Assert.Equal(before, await ScalarAsync<string>(conn, fingerprint + "data_table_rows"));
            Assert.Equal(before, await ScalarAsync<string>(conn, fingerprint + "data_table_rows_old"));
            for (var t = 0; t < 3; t++)
                Assert.Equal((t + 1) * 100L, await ScalarAsync<long>(conn, $"SELECT COUNT(*) FROM ONLY workflow.data_table_rows_{ids[t]:N}"));
            Assert.Equal(0L, await ScalarAsync<long>(conn, "SELECT COUNT(*) FROM workflow.data_table_rows_default"));
            // Rows of a connected table count as the source's; rows of a table filled by hand do not.
            Assert.Equal(200L, await ScalarAsync<long>(conn, "SELECT COUNT(*) FROM workflow.data_table_rows WHERE source_data IS NOT NULL"));

            // Safe to run again, as is the script an older API still runs on the same database.
            await ExecAsync(conn, DataTableSchemaSql.Ensure);
            await ExecAsync(conn, "CREATE INDEX IF NOT EXISTS ix_data_table_rows_table ON workflow.data_table_rows (table_id, created_at_utc DESC);");
            Assert.Equal(before, await ScalarAsync<string>(conn, fingerprint + "data_table_rows"));

            // A table that API makes has no storage of its own: its rows wait in the default part and move out later.
            var late = Guid.NewGuid();
            await ExecAsync(conn, $$"""
                INSERT INTO workflow.data_tables (id, tenant_id, name, columns_json, row_count)
                VALUES ('{{late}}', '{{Tenant}}', 'Late', '[{"key":"n","label":"N","type":"NUMBER","required":false}]', 1);
                INSERT INTO workflow.data_table_rows (id, table_id, data) VALUES (gen_random_uuid(), '{{late}}', '{"n": 1}');
                """);
            Assert.Equal(1L, await ScalarAsync<long>(conn, "SELECT COUNT(*) FROM workflow.data_table_rows_default"));
            await service.AddRowAsync(Tenant, User, late, new Dictionary<string, object?> { ["n"] = 2 });
            Assert.Equal(0L, await ScalarAsync<long>(conn, "SELECT COUNT(*) FROM workflow.data_table_rows_default"));
            Assert.Equal(2L, await ScalarAsync<long>(conn, $"SELECT COUNT(*) FROM ONLY workflow.data_table_rows_{late:N}"));
            Assert.Equal(2, (await service.GetAsync(Tenant, User, late))!.RowCount);
        }
        finally
        {
            await drop();
        }
    }

    [Fact]
    public async Task First_visits_at_the_same_moment_all_succeed()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (conn, drop) = await ScratchAsync();
        try
        {
            var id = Guid.NewGuid();
            await ExecAsync(conn, OldSchema);
            await ExecAsync(conn, $$"""
                CREATE INDEX ix_data_tables_tenant ON workflow.data_tables (tenant_id, is_deleted);
                CREATE TABLE workflow.data_table_access (
                    table_id uuid NOT NULL REFERENCES workflow.data_tables(id) ON DELETE CASCADE,
                    principal_type varchar(16) NOT NULL, principal_id uuid NOT NULL, can_view boolean NOT NULL DEFAULT true,
                    can_add boolean NOT NULL DEFAULT false, can_edit boolean NOT NULL DEFAULT false, can_delete boolean NOT NULL DEFAULT false,
                    CONSTRAINT pk_data_table_access PRIMARY KEY (table_id, principal_type, principal_id));
                INSERT INTO workflow.data_tables (id, tenant_id, name, row_count) VALUES ('{{id}}', '{{Tenant}}', 'T', 500);
                INSERT INTO workflow.data_table_rows (id, table_id, data)
                SELECT gen_random_uuid(), '{{id}}', jsonb_build_object('n', i) FROM generate_series(1, 500) i;
                """);

            // Hold the script's lock until every run waits for it, then let them all go. A run that had locked data_tables
            // before waiting would now block the first one: PostgreSQL then failed it with "deadlock detected".
            Task[] runs;
            await using (var gate = new NpgsqlConnection(conn))
            {
                await gate.OpenAsync();
                await using var tx = await gate.BeginTransactionAsync();
                await using (var hold = new NpgsqlCommand("SELECT pg_advisory_xact_lock(hashtext('workflow.data_table_rows'));", gate, tx))
                    await hold.ExecuteNonQueryAsync();
                runs = Enumerable.Range(0, 4).Select(_ => Task.Run(() => ExecAsync(conn, DataTableSchemaSql.Ensure))).ToArray();
                var clock = Stopwatch.StartNew();
                while (await ScalarAsync<long>(conn, """
                    SELECT COUNT(*) FROM pg_locks
                    WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
                    """) < runs.Length)
                {
                    Assert.True(clock.Elapsed < TimeSpan.FromSeconds(60), "The runs never waited for the lock.");
                    await Task.Delay(50);
                }
                await tx.CommitAsync();
            }

            await Task.WhenAll(runs);
            Assert.Equal(500L, await ScalarAsync<long>(conn, $"SELECT COUNT(*) FROM ONLY workflow.data_table_rows_{id:N}"));
        }
        finally
        {
            await drop();
        }
    }

    [Fact]
    public async Task A_big_file_is_imported_whole_and_in_order()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (conn, drop) = await ScratchAsync();
        try
        {
            var service = Service(conn);
            var table = await service.CreateAsync(Tenant, User, Upsert("Big"));
            await service.CreateAsync(Tenant, User, Upsert("Other"));
            var (code, amount) = (table.Columns[0].Key, table.Columns[1].Key);
            DataTableFieldMapDto[] map = [new(code, "Code"), new(amount, "Amount")];

            var csv = new StringBuilder("Code,Amount,Note\n");
            for (var i = 1; i <= BigRows; i++)
                csv.Append("V").Append(i).Append(',').Append(i).Append(",\"Some text, number ").Append(i).Append("\"\n");
            var bytes = Encoding.UTF8.GetBytes(csv.ToString());

            var clock = Stopwatch.StartNew();
            var preview = await service.PreviewFileAsync(new MemoryStream(bytes), "big.csv", null);
            output.WriteLine($"{BigRows} rows, {bytes.Length / 1_000_000.0:0.0} MB. Preview: {clock.ElapsedMilliseconds} ms");
            Assert.Equal(BigRows, preview.RowCount);

            clock.Restart();
            var first = await service.ImportFileAsync(Tenant, User, table.Id, new MemoryStream(bytes), "big.csv", null, map, "APPEND");
            var job = await WaitAsync(service, table.Id);
            output.WriteLine($"Import: {clock.ElapsedMilliseconds} ms (answered as running: {first!.Running})");
            Assert.Equal(("IMPORT", "DONE", BigRows), (job!.Kind, job.Status, job.Rows));

            async Task<DataTableRowPageDto> Timed(string what, DataTableRowQuery query)
            {
                clock.Restart();
                var result = await service.ListRowsAsync(Tenant, User, table.Id, query);
                output.WriteLine($"{what}: {clock.ElapsedMilliseconds} ms");
                return result!;
            }

            var page = await Timed("First page", new(1, 25, null, "__created", false));
            Assert.Equal(BigRows, page.Total);
            Assert.Equal(Enumerable.Range(1, 25).Select(i => "V" + i), page.Items.Select(r => r.Values[code]!.ToString()));
            var last = await Timed("Last page", new((BigRows + 24) / 25, 25, null, "__created", false));
            Assert.Equal("V" + BigRows, last.Items[^1].Values[code]!.ToString());
            var sorted = await Timed("Sorted by number", new(1, 25, null, amount, true));
            Assert.Equal("V" + BigRows, sorted.Items[0].Values[code]!.ToString());
            var found = await Timed("Search, one match", new(1, 25, "V" + (BigRows - 1), "__created", false));
            Assert.Equal(1, found.Total);
            var many = await Timed("Search, all match", new(1, 25, "V", "__created", false));
            Assert.Equal(BigRows, many.Total);

            clock.Restart();
            await service.AddRowAsync(Tenant, User, table.Id, new Dictionary<string, object?> { [code] = "Mine" });
            output.WriteLine($"Add a row: {clock.ElapsedMilliseconds} ms");
            clock.Restart();
            await service.DeleteRowsAsync(Tenant, User, table.Id, [page.Items[0].Id, page.Items[1].Id]);
            output.WriteLine($"Delete two rows: {clock.ElapsedMilliseconds} ms");
            Assert.Equal(BigRows - 1, (await service.GetAsync(Tenant, User, table.Id))!.RowCount);
            Assert.Equal((long)BigRows - 1, await ScalarAsync<long>(conn, $"SELECT COUNT(*) FROM ONLY workflow.data_table_rows_{table.Id:N}"));

            // A file that breaks off part way changes nothing.
            var broken = Xlsx(3000, breakOff: true);
            await Assert.ThrowsAsync<ArgumentException>(() =>
                service.ImportFileAsync(Tenant, User, table.Id, broken, "broken.xlsx", null, map, "REPLACE"));
            Assert.Equal("FAILED", (await service.GetJobAsync(Tenant, User, table.Id))!.Status);
            Assert.Equal((long)BigRows - 1, await ScalarAsync<long>(conn, $"SELECT COUNT(*) FROM workflow.data_table_rows WHERE table_id = '{table.Id}'"));

            clock.Restart();
            await service.ImportFileAsync(Tenant, User, table.Id, Xlsx(BigRows), "big.xlsx", null, map, "REPLACE");
            Assert.Equal("DONE", (await WaitAsync(service, table.Id))!.Status);
            output.WriteLine($"Replace all from Excel: {clock.ElapsedMilliseconds} ms");
            Assert.Equal(BigRows, (await service.GetAsync(Tenant, User, table.Id))!.RowCount);
            output.WriteLine($"Memory: {GC.GetTotalMemory(true) / 1_000_000} MB; most used {Process.GetCurrentProcess().PeakWorkingSet64 / 1_000_000} MB");
        }
        finally
        {
            await drop();
        }
    }

    [Fact]
    public async Task A_connection_is_read_to_its_last_page_and_only_changes_are_merged()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (conn, drop) = await ScratchAsync();
        try
        {
            var connectors = DispatchProxy.Create<IConnectorOAuthService, FakeConnectors>();
            var fake = (FakeConnectors)(object)connectors;
            fake.Customers = Enumerable.Range(1, 2500).Select(i => $"Customer {i}").ToList();
            var service = Service(conn, connectors);

            var upsert = Upsert("Customers") with
            {
                Columns = [new("name", "Name", "TEXT", false, "DisplayName")],
                Source = new DataTableSourceDto(DataTableSourceTypes.QuickBooks, Guid.NewGuid(), null, null, "Customer", 0, DataTableSyncModes.New),
            };
            var table = await service.CreateAsync(Tenant, User, upsert);
            Assert.Null(table.LastSyncError);
            Assert.Equal(2500, table.RowCount);

            await service.AddRowAsync(Tenant, User, table.Id, new Dictionary<string, object?> { [table.Columns[0].Key] = "Typed by hand" });
            fake.Customers[9] = "Renamed";
            fake.Customers.Add("New customer");
            var synced = await service.SyncAsync(Tenant, User, table.Id);
            Assert.Equal(2502, synced!.RowCount);
            Assert.Equal(1, (await service.ListRowsAsync(Tenant, User, table.Id, new(1, 25, "Renamed", null, false)))!.Total);
            Assert.Equal(1, (await service.ListRowsAsync(Tenant, User, table.Id, new(1, 25, "Typed by hand", null, false)))!.Total);

            var preview = await service.PreviewSourceAsync(upsert.Source);
            Assert.Equal((1000, true), (preview.RowCount, preview.MoreRows));

            fake.Fails = true;
            await Assert.ThrowsAsync<ArgumentException>(() => service.SyncAsync(Tenant, User, table.Id));
            var after = await service.GetAsync(Tenant, User, table.Id);
            Assert.Equal(2502, after!.RowCount);
            Assert.Equal("QuickBooks is down.", after.LastSyncError);
        }
        finally
        {
            await drop();
        }
    }

    [Fact]
    public async Task Imported_and_synced_rows_say_how_they_were_written()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (conn, drop) = await ScratchAsync();
        try
        {
            await ExecAsync(conn, $"INSERT INTO users.\"Users\" (\"Id\", \"DisplayName\", \"Email\") VALUES ('{User.UserId}', 'Ana Lopez', 'ana@example.test')");
            var connectors = DispatchProxy.Create<IConnectorOAuthService, FakeConnectors>();
            var fake = (FakeConnectors)(object)connectors;
            fake.Customers = ["One", "Two"];
            var app = Service(conn, connectors);
            var mcp = Service(conn, connectors, new FixedVia(new RequestVia("mcp", "Claude", "…6515")));
            const string viaMcp = "Ana Lopez via MCP (Claude, key …6515)";
            async Task<List<string?>> ChangedBy(Guid id) =>
                (await app.ListRowsAsync(Tenant, User, id, new DataTableRowQuery(1, 50, null, "__created", false)))!
                    .Items.Select(r => r.ChangedBy).ToList();

            var manual = await app.CreateAsync(Tenant, User, Upsert("Prices"));
            DataTableFieldMapDto[] map = [new("code", "Code"), new("amount", "Amount")];
            await mcp.ImportFileAsync(Tenant, User, manual.Id, new MemoryStream(Encoding.UTF8.GetBytes("Code,Amount\nA,1\nB,2\n")), "p.csv", null, map, "APPEND");
            await WaitAsync(app, manual.Id);
            Assert.Equal([viaMcp, viaMcp], await ChangedBy(manual.Id));

            var synced = await app.CreateAsync(Tenant, User, Upsert("Customers") with
            {
                Columns = [new("name", "Name", "TEXT", false, "DisplayName")],
                Source = new DataTableSourceDto(DataTableSourceTypes.QuickBooks, Guid.NewGuid(), null, null, "Customer", 0, DataTableSyncModes.New),
            });
            Assert.Equal(["Ana Lopez", "Ana Lopez"], await ChangedBy(synced.Id));

            // A sync through MCP marks the rows it changes and adds, and only those.
            fake.Customers = ["One", "Two renamed", "Three"];
            await mcp.SyncAsync(Tenant, User, synced.Id);
            await WaitAsync(app, synced.Id);
            Assert.Equal(["Ana Lopez", viaMcp, viaMcp], await ChangedBy(synced.Id));

            // A later sync from the app does not leave the earlier mark on a row it changes.
            fake.Customers = ["One", "Two again", "Three"];
            await app.SyncAsync(Tenant, User, synced.Id);
            await WaitAsync(app, synced.Id);
            Assert.Equal(["Ana Lopez", "Ana Lopez", viaMcp], await ChangedBy(synced.Id));
        }
        finally
        {
            await drop();
        }
    }

    public class FakeConnectors : DispatchProxy
    {
        public List<string> Customers = [];
        public bool Fails;

        protected override object? Invoke(MethodInfo? method, object?[]? args)
        {
            if (Fails)
                throw new InvalidOperationException("QuickBooks is down.");
            if (method!.Name == nameof(IConnectorOAuthService.GetExternalAccountIdAsync))
                return Task.FromResult<string?>(null);
            var (max, start) = ((int)args![2]!, (int)args[4]!);
            return Task.FromResult(new ConnectorQuickBooksMasterListResponse("Customer", Customers
                .Select((name, i) => new ConnectorQuickBooksMasterDto((i + 1).ToString(), "Customer", name, null, true, $$"""{"Id":"{{i + 1}}","DisplayName":"{{name}}"}"""))
                .Skip(start - 1).Take(max).ToList()));
        }
    }

    [Fact]
    public async Task Agents_add_and_update_only_where_allowed_and_never_twice()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (conn, drop) = await ScratchAsync();
        try
        {
            var service = Service(conn);
            var table = await service.CreateAsync(Tenant, User, Upsert("Stock"));
            await service.AddRowAsync(Tenant, User, table.Id, new Dictionary<string, object?> { ["code"] = "A1", ["amount"] = 5 });

            DataTableAgentChange Change(string action, string code, string amount) => new()
            {
                TableId = table.Id.ToString(), Table = "stock", Action = action, Key = "code", KeyValue = code,
                Values = new() { ["code"] = code, ["amount"] = amount },
            };
            Task<IReadOnlyList<DataTableAgentResult>> Apply(string run, params DataTableAgentChange[] changes) =>
                service.ApplyAgentChangesAsync(Tenant, "toy", run, changes);
            async Task<List<string>> Rows() =>
                (await service.ListRowsAsync(Tenant, User, table.Id, new DataTableRowQuery(1, 50, null, "__created", false)))!
                    .Items.Select(r => $"{r.Values["code"]}={r.Values["amount"]}").ToList();

            Assert.False((await Apply("run1", Change("update", "a1", "9")))[0].Applied);
            Assert.Equal(["A1=5"], await Rows());

            // A table the run may add to without being a writer (a sandbox step's master): rows are added, never changed.
            var master = new HashSet<Guid> { table.Id };
            Assert.False((await service.ApplyAgentChangesAsync(Tenant, "toy", "run0", [Change("add", "S1", "1")], new HashSet<Guid> { Guid.NewGuid() }))[0].Applied);
            Assert.Equal([true, false], (await service.ApplyAgentChangesAsync(Tenant, "toy", "run1b", [Change("add", "S1", "1"), Change("update", "A1", "7")], master))
                .Select(r => r.Applied));
            Assert.Equal(["A1=5", "S1=1"], await Rows());
            var added = (await service.ListRowsAsync(Tenant, User, table.Id, new DataTableRowQuery(1, 50, null, "__created", false)))!.Items[1];
            await service.DeleteRowsAsync(Tenant, User, table.Id, [added.Id]);

            await service.SetAgentWriterAsync(Tenant, User, table.Id, "toy", true);
            Assert.Equal(["toy"], await service.ListAgentWritersAsync(Tenant, User, table.Id));
            var results = await Apply("run2", Change("update", "a1", "9"), Change("add", "B2", "3"), Change("add", "A1", "1"),
                Change("update", "Z9", "1"), Change("add", "C3", "lots"));
            Assert.Equal([true, true, false, false, false], results.Select(r => r.Applied));
            // The key keeps the spelling of the row.
            Assert.Equal(["A1=9", "B2=3"], await Rows());

            // The same run again saves nothing.
            Assert.Empty(await Apply("run2", Change("update", "a1", "100"), Change("add", "D4", "1")));
            Assert.Equal(["A1=9", "B2=3"], await Rows());
            Assert.Equal(9L, await ScalarAsync<long>(conn, "SELECT COUNT(*) FROM workflow.data_table_agent_changes"));
            Assert.Equal("5", await ScalarAsync<string>(conn,
                "SELECT old_data ->> 'amount' FROM workflow.data_table_agent_changes WHERE run_id = 'run2' AND seq = 0"));

            await Assert.ThrowsAsync<DataTableForbiddenException>(() =>
                service.SetAgentWriterAsync(Tenant, new DataTableCaller(Guid.NewGuid(), false), table.Id, "toy", true));
        }
        finally
        {
            await drop();
        }
    }

    private sealed class FixedVia(RequestVia? current) : IRequestVia
    {
        public RequestVia? Current => current;
    }

    [Fact]
    public async Task Row_changes_are_logged_with_who_and_how()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (conn, drop) = await ScratchAsync();
        try
        {
            await ExecAsync(conn, $"INSERT INTO users.\"Users\" (\"Id\", \"DisplayName\", \"Email\") VALUES ('{User.UserId}', 'Ana Lopez', 'ana@example.test')");
            var app = Service(conn);
            var mcp = Service(conn, via: new FixedVia(new RequestVia("mcp", "Claude", "…6515")));
            var table = await app.CreateAsync(Tenant, User, Upsert("Prices"));
            var query = new DataTableRowQuery(1, 50, null, "__created", false);

            // A person in the app adds a row; the same person changes it through MCP.
            var row = (await app.AddRowAsync(Tenant, User, table.Id, new Dictionary<string, object?> { ["code"] = "A1", ["amount"] = 5 }))!;
            Assert.Equal("Ana Lopez", (await app.ListRowsAsync(Tenant, User, table.Id, query))!.Items[0].ChangedBy);
            await mcp.UpdateRowAsync(Tenant, User, table.Id, row.Id, new Dictionary<string, object?> { ["code"] = "A1", ["amount"] = 7 });
            Assert.Equal("Ana Lopez via MCP (Claude, key …6515)", (await app.ListRowsAsync(Tenant, User, table.Id, query))!.Items[0].ChangedBy);

            // An agent changes it: nobody is the row's user, the agent is named.
            await app.SetAgentWriterAsync(Tenant, User, table.Id, "toy", true);
            var applied = await app.ApplyAgentChangesAsync(Tenant, "toy", "run1",
            [
                new DataTableAgentChange
                {
                    TableId = table.Id.ToString(), Table = "prices", Action = "update", Key = "code", KeyValue = "A1",
                    Values = new() { ["code"] = "A1", ["amount"] = "9" },
                },
            ]);
            Assert.True(applied[0].Applied);
            Assert.Equal("Agent toy", (await app.ListRowsAsync(Tenant, User, table.Id, query))!.Items[0].ChangedBy);

            // Deleting keeps the history of the row.
            await mcp.DeleteRowsAsync(Tenant, User, table.Id, [row.Id]);
            var history = (await app.ListChangesAsync(Tenant, User, table.Id, row.Id, 1, 50))!;
            Assert.Equal(["delete", "update", "update", "add"], history.Items.Select(i => i.Action));
            Assert.Equal(
                ["Ana Lopez via MCP (Claude, key …6515)", "Agent toy", "Ana Lopez via MCP (Claude, key …6515)", "Ana Lopez"],
                history.Items.Select(i => i.ChangedBy));
            Assert.Equal("9", history.Items[0].OldValues!["amount"]!.ToString());
            Assert.Equal("7", history.Items[1].OldValues!["amount"]!.ToString());
            Assert.Equal("9", history.Items[1].NewValues!["amount"]!.ToString());
            Assert.Equal("run1", history.Items[1].RunId);

            // An import is one entry with its row count; the table's log shows it with the row's changes.
            DataTableFieldMapDto[] map = [new("code", "Code"), new("amount", "Amount")];
            await app.ImportFileAsync(Tenant, User, table.Id, Xlsx(3), "three.xlsx", null, map, "APPEND");
            Assert.Equal("DONE", (await WaitAsync(app, table.Id))!.Status);
            var log = (await mcp.ListChangesAsync(Tenant, User, table.Id, null, 1, 50))!;
            Assert.Equal("import", log.Items[0].Action);
            Assert.Equal(3, log.Items[0].RowCount);
            Assert.Equal(6, log.Total); // created, added, changed twice, deleted, imported

            // Someone without access to the table cannot read its history.
            await Assert.ThrowsAsync<DataTableForbiddenException>(() =>
                app.ListChangesAsync(Tenant, new DataTableCaller(Guid.NewGuid(), false), table.Id, null, 1, 50));
        }
        finally
        {
            await drop();
        }
    }

    [Fact]
    public async Task Tables_are_created_renamed_and_deleted_in_the_log_and_mcp_makes_only_manual_ones()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (conn, drop) = await ScratchAsync();
        try
        {
            await ExecAsync(conn, $"INSERT INTO users.\"Users\" (\"Id\", \"DisplayName\", \"Email\") VALUES ('{User.UserId}', 'Ana Lopez', 'ana@example.test')");
            var mcp = Service(conn, via: new FixedVia(new RequestVia("mcp", "Claude", "…6515")));

            // Through MCP only tables filled by hand; an outside source is set up in the app.
            var fromSource = Upsert("Customers") with
            {
                Source = new DataTableSourceDto(DataTableSourceTypes.QuickBooks, Guid.NewGuid(), null, null, "Customer", 60),
            };
            await Assert.ThrowsAsync<ArgumentException>(() => mcp.CreateAsync(Tenant, User, fromSource));

            var table = await mcp.CreateAsync(Tenant, User, Upsert("Prices"));
            await Assert.ThrowsAsync<ArgumentException>(() => mcp.RenameAsync(Tenant, User, table.Id, new(null, null)));
            await Assert.ThrowsAsync<ArgumentException>(() => mcp.RenameAsync(Tenant, User, table.Id, new("  ", null)));
            var renamed = (await mcp.RenameAsync(Tenant, User, table.Id, new("Price list", "Current prices")))!;
            Assert.Equal(("Price list", "Current prices"), (renamed.Name, renamed.Description));
            Assert.Equal(table.Columns.Select(c => c.Key), renamed.Columns.Select(c => c.Key));
            Assert.Null(await mcp.RenameAsync(Tenant, User, Guid.NewGuid(), new("X", null)));
            await Assert.ThrowsAsync<DataTableForbiddenException>(() =>
                mcp.RenameAsync(Tenant, new DataTableCaller(Guid.NewGuid(), false), table.Id, new("Other", null)));

            var log = (await mcp.ListChangesAsync(Tenant, User, table.Id, null, 1, 50))!;
            Assert.Equal(["rename", "create"], log.Items.Select(i => i.Action));
            Assert.Equal("Ana Lopez via MCP (Claude, key …6515)", log.Items[0].ChangedBy);
            Assert.Contains("Prices", log.Items[0].Note);
            Assert.Contains("Price list", log.Items[0].Note);

            // The answer to an added row already says who added it and how.
            var added = (await mcp.AddRowAsync(Tenant, User, table.Id, new Dictionary<string, object?> { ["code"] = "A", ["amount"] = 1 }))!;
            Assert.Equal("Ana Lopez", added.ModifiedByName);
            Assert.Equal("Ana Lopez via MCP (Claude, key …6515)", added.ChangedBy);

            Assert.True(await mcp.DeleteAsync(Tenant, User, table.Id));
            Assert.Null(await mcp.GetAsync(Tenant, User, table.Id));
            Assert.Equal("drop", await ScalarAsync<string>(conn,
                $"SELECT action FROM workflow.data_table_changes WHERE table_id = '{table.Id}' ORDER BY at_utc DESC LIMIT 1"));
        }
        finally
        {
            await drop();
        }
    }

    /// <summary>Answers only the SLA form usage: one workflow whose stage reads the table.</summary>
    public class FakeSlaUsage : DispatchProxy
    {
        public static string? TableRef;

        protected override object? Invoke(MethodInfo? method, object?[]? args)
        {
            if (method!.Name != nameof(IWorkflowSlaInsightService.GetFormUsageAsync))
                throw new NotSupportedException(method.Name);
            IReadOnlyList<WorkflowSlaFormUsageRow> rows = TableRef is null
                ? []
                : [new(TableRef, Guid.NewGuid(), "Order approval", true, "stage", "s1", "Review", [], true)];
            return Task.FromResult(rows);
        }
    }

    [Fact]
    public async Task A_table_in_use_is_not_deleted_until_forced_and_a_deleted_table_comes_back()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (conn, drop) = await ScratchAsync();
        try
        {
            await ExecAsync(conn, """
                CREATE SCHEMA agents;
                CREATE TABLE agents.agent (id uuid PRIMARY KEY, tenant_id text, name text, slug text, status text);
                CREATE TABLE agents.agent_version (id uuid PRIMARY KEY, agent_id uuid, state text, definition jsonb);
                """);
            var sla = DispatchProxy.Create<IWorkflowSlaInsightService, FakeSlaUsage>();
            var service = Service(conn, sla: sla);
            var table = await service.CreateAsync(Tenant, User, Upsert("Prices"));
            var other = await service.CreateAsync(Tenant, User, Upsert("Other"));
            await service.AddRowAsync(Tenant, User, table.Id, new Dictionary<string, object?> { ["code"] = "A", ["amount"] = 1 });

            // Nothing uses it yet.
            Assert.False((await service.UsageAsync(Tenant, User, table.Id))!.InUse);

            // An agent (a live version reads it, the draft also writes), an archived agent (ignored) and an agent using another table.
            var agentId = Guid.NewGuid();
            var archivedId = Guid.NewGuid();
            string Links(string id, bool writes) =>
                "{\"data_tables\":[{\"name\":\"p\",\"table_id\":\"" + id + "\"" + (writes ? ",\"write\":{\"key\":\"code\"}" : "") + "}]}";
            await ExecAsync(conn, $"""
                INSERT INTO agents.agent VALUES ('{agentId}', '{Tenant}', 'Price checker', 'price-checker', 'active');
                INSERT INTO agents.agent VALUES ('{archivedId}', '{Tenant}', 'Old agent', 'old', 'archived');
                INSERT INTO agents.agent_version VALUES (gen_random_uuid(), '{agentId}', 'published', '{Links(table.Id.ToString().ToUpperInvariant(), false)}');
                INSERT INTO agents.agent_version VALUES (gen_random_uuid(), '{agentId}', 'draft', '{Links(table.Id.ToString(), true)}');
                INSERT INTO agents.agent_version VALUES (gen_random_uuid(), '{archivedId}', 'published', '{Links(table.Id.ToString(), false)}');
                """);
            FakeSlaUsage.TableRef = $"{SlaDataTable.IdPrefix}{table.Id}";

            var usage = (await service.UsageAsync(Tenant, User, table.Id))!;
            Assert.True(usage.InUse);
            var agent = Assert.Single(usage.Agents);
            Assert.Equal(("Price checker", true, true), (agent.Name, agent.Live, agent.Writes));
            var flow = Assert.Single(usage.Workflows);
            Assert.Equal(("Order approval", "Review"), (flow.WorkflowName, flow.StageName));
            Assert.Contains("1 agent (Price checker) and 1 workflow (Order approval)", usage.Summary);

            // Deleting is refused, says what uses it, and removes nothing.
            var refused = await Assert.ThrowsAsync<DataTableInUseException>(() => service.DeleteAsync(Tenant, User, table.Id));
            Assert.Contains("Price checker", refused.Message);
            Assert.NotNull(await service.GetAsync(Tenant, User, table.Id));
            Assert.True(await service.DeleteAsync(Tenant, User, other.Id)); // unused: no force needed

            // A person who does not manage the table can neither see its usage nor delete it.
            var stranger = new DataTableCaller(Guid.NewGuid(), false);
            await Assert.ThrowsAsync<DataTableForbiddenException>(() => service.UsageAsync(Tenant, stranger, table.Id));

            Assert.True(await service.DeleteAsync(Tenant, User, table.Id, force: true));
            Assert.Null(await service.GetAsync(Tenant, User, table.Id));

            var deleted = await service.ListDeletedAsync(Tenant, User);
            Assert.Equal(["Prices", "Other"], deleted.Select(d => d.Name));
            Assert.Equal(1, deleted[0].RowCount);
            Assert.Empty(await service.ListDeletedAsync(Tenant, stranger));
            Assert.Null(await service.RestoreAsync(Tenant, stranger, table.Id));

            var restored = (await service.RestoreAsync(Tenant, User, table.Id))!;
            Assert.Equal("Prices", restored.Name);
            Assert.Equal(1, (await service.ListRowsAsync(Tenant, User, table.Id, new DataTableRowQuery(1, 50, null, null, false)))!.Total);
            Assert.Null(await service.RestoreAsync(Tenant, User, table.Id)); // not deleted any more

            // Permanent delete: only a deleted table, only for its manager, and then there is nothing to restore.
            Assert.False(await service.PurgeAsync(Tenant, User, table.Id));
            Assert.True(await service.DeleteAsync(Tenant, User, table.Id, force: true));
            Assert.False(await service.PurgeAsync(Tenant, stranger, table.Id));
            Assert.True(await service.PurgeAsync(Tenant, User, table.Id));
            Assert.Null(await service.RestoreAsync(Tenant, User, table.Id));
            Assert.Equal(["Other"], (await service.ListDeletedAsync(Tenant, User)).Select(d => d.Name));

            var log = (await service.ListChangesAsync(Tenant, User, table.Id, null, 1, 50))!;
            Assert.Equal(["restore", "drop"], log.Items.Take(2).Select(i => i.Action));
        }
        finally
        {
            FakeSlaUsage.TableRef = null;
            await drop();
        }
    }

    private static DataTableUpsertDto Upsert(string name) => new(
        name, null,
        [new("code", "Code", "TEXT", true), new("amount", "Amount", "NUMBER", false)],
        new DataTableSourceDto(DataTableSourceTypes.Manual, null, null, null, null, 0), []);

    private static async Task<DataTableJobDto?> WaitAsync(IDataTableService service, Guid id)
    {
        while (true)
        {
            var job = await service.GetJobAsync(Tenant, User, id);
            if (job?.Status != "RUNNING")
                return job;
            await Task.Delay(200);
        }
    }

    private static IDataTableService Service(
        string conn, IConnectorOAuthService? connectors = null, IRequestVia? via = null, IWorkflowSlaInsightService? sla = null)
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddHttpClient();
        services.AddSingleton<IConfiguration>(new ConfigurationBuilder().Build());
        services.AddSingleton(connectors ?? DispatchProxy.Create<IConnectorOAuthService, FakeConnectors>());
        services.AddScoped<ITenantConnectionProvider, TenantConnectionProvider>();
        services.AddScoped<JobExecutionContext>();
        services.AddScoped<ITenantContext, FakeTenant>();
        services.AddSingleton<DataTableWebhookRegistry>();
        services.AddSingleton<DataTableJobRunner>();
        if (via is not null)
            services.AddSingleton(via);
        if (sla is not null)
            services.AddSingleton(sla);
        services.AddScoped<IDataTableService, DataTableService>();
        var scope = services.BuildServiceProvider().CreateScope();
        scope.ServiceProvider.GetRequiredService<ITenantConnectionProvider>().SetConnectionString(conn);
        return scope.ServiceProvider.GetRequiredService<IDataTableService>();
    }

    private sealed class FakeTenant(ITenantConnectionProvider connections) : ITenantContext
    {
        public Guid? TenantId => Tenant;
        public string? ConnectionString => connections.ConnectionString;
    }

    private static MemoryStream Xlsx(int rows, bool breakOff = false)
    {
        var file = new MemoryStream();
        using (var zip = new System.IO.Compression.ZipArchive(file, System.IO.Compression.ZipArchiveMode.Create, leaveOpen: true))
        {
            void Part(string path, Action<StreamWriter> write)
            {
                using var writer = new StreamWriter(zip.CreateEntry(path).Open());
                write(writer);
            }

            Part("xl/workbook.xml", w => w.Write("""<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>"""));
            Part("xl/sharedStrings.xml", w => w.Write("""<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Code</t></si><si><t>Amount</t></si></sst>"""));
            Part("xl/worksheets/sheet1.xml", w =>
            {
                w.Write("""<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>""");
                for (var i = 1; i <= rows; i++)
                    w.Write($"<row r=\"{i + 1}\"><c r=\"A{i + 1}\" t=\"inlineStr\"><is><t>V{i}</t></is></c><c r=\"B{i + 1}\"><v>{i}</v></c></row>");
                if (!breakOff)
                    w.Write("</sheetData></worksheet>");
            });
        }

        file.Position = 0;
        return file;
    }

    /// <summary>The AP setup sends a PO file as a CSV whose order lines cell is a JSON list (poMasterTable.ts).</summary>
    [Fact]
    public async Task A_po_file_fills_the_order_lines_column()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (conn, drop) = await ScratchAsync();
        try
        {
            await ExecAsync(conn, "CREATE SCHEMA workflow;");
            var service = Service(conn);
            var table = await service.CreateAsync(Tenant, User, new DataTableUpsertDto(
                "PO Master", null,
                [
                    new DataTableColumnDto("", "PO Number", "TEXT", true, null),
                    new DataTableColumnDto("", "PO Line Item", "TABLE", false, null,
                    [
                        new DataTableColumnDto("", "Part Number", "TEXT", false, "Part Number"),
                        new DataTableColumnDto("", "Quantity", "NUMBER", false, "Quantity"),
                    ]),
                ],
                new DataTableSourceDto("MANUAL", null, null, null, null, 0), []));
            var csv = "PO Number,PO Line Item\r\nPO-1001,\"[{\"\"Part Number\"\":\"\"BR-1, A\"\",\"\"Quantity\"\":\"\"8\"\"}]\"\r\nPO-1002,[]";
            using var file = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(csv));
            var result = await service.ImportFileAsync(Tenant, User, table.Id, file, "purchase-orders.csv", null,
                table.Columns.Select(c => new DataTableFieldMapDto(c.Key, c.Label)).ToList(), "APPEND");

            Assert.Equal(2, result!.Imported);
            var (po, lines) = (table.Columns[0].Key, table.Columns[1]);
            var line = $"data->'{lines.Key}'->0";
            Assert.Equal(1L, await ScalarAsync<long>(conn, $"""
                SELECT COUNT(*) FROM workflow.data_table_rows WHERE data->>'{po}' = 'PO-1001'
                    AND {line}->>'{lines.Columns![0].Key}' = 'BR-1, A' AND ({line}->>'{lines.Columns[1].Key}')::numeric = 8
                """));
        }
        finally
        {
            await drop();
        }
    }

    [Fact]
    public async Task A_pushed_workflow_takes_its_tables_along_without_rows()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (sandbox, dropSandbox) = await ScratchAsync();
        var (app, dropApp) = await ScratchAsync();
        try
        {
            Guid po = Guid.NewGuid(), other = Guid.NewGuid(), deleted = Guid.NewGuid(), appTenant = Guid.NewGuid();
            await ExecAsync(sandbox, "CREATE SCHEMA workflow;" + DataTableSchemaSql.Ensure);
            await ExecAsync(sandbox, $$"""
                INSERT INTO workflow.data_tables (id, tenant_id, name, columns_json, row_count, last_synced_at_utc, is_deleted) VALUES
                    ('{{po}}', '{{Tenant}}', 'PO table', '[{"key":"n","label":"PO Number","type":"TEXT","required":true}]', 1, now(), false),
                    ('{{other}}', '{{Tenant}}', 'Not used', '[]', 0, null, false),
                    ('{{deleted}}', '{{Tenant}}', 'Deleted', '[]', 0, null, true);
                INSERT INTO workflow.data_table_rows (id, table_id, data) VALUES (gen_random_uuid(), '{{po}}', '{"n":"PO-1001"}');
                """);
            string Rewrite(string json) => json.Replace(Tenant.ToString(), appTenant.ToString());
            async Task<(int Created, List<string> Notes)> PushAsync()
            {
                var notes = new List<string>();
                await using var src = new NpgsqlConnection(sandbox);
                await using var dst = new NpgsqlConnection(app);
                await src.OpenAsync();
                await dst.OpenAsync();
                return (await DataTableSetupCopy.CopyAsync(src, dst, [po, deleted], Rewrite, notes, default), notes);
            }

            await ExecAsync(app, "CREATE SCHEMA workflow;"); // an App that never used tables
            var first = await PushAsync();
            Assert.Equal(1, first.Created);
            Assert.Contains("without rows", Assert.Single(first.Notes));
            Assert.Equal(1L, await ScalarAsync<long>(app, $"""
                SELECT COUNT(*) FROM workflow.data_tables WHERE id = '{po}' AND tenant_id = '{appTenant}' AND name = 'PO table'
                    AND columns_json->0->>'label' = 'PO Number' AND row_count = 0 AND last_synced_at_utc IS NULL
                """));
            Assert.Equal(1L, await ScalarAsync<long>(app, "SELECT COUNT(*) FROM workflow.data_tables"));
            Assert.Equal(0L, await ScalarAsync<long>(app, "SELECT COUNT(*) FROM workflow.data_table_rows"));

            // The App's own rows and changes stay on the next push.
            await ExecAsync(app, $$"""
                INSERT INTO workflow.data_table_rows (id, table_id, data) VALUES (gen_random_uuid(), '{{po}}', '{"n":"PO-LIVE"}');
                UPDATE workflow.data_tables SET name = 'Live POs', row_count = 1;
                """);
            var second = await PushAsync();
            Assert.Equal(0, second.Created);
            Assert.Empty(second.Notes);
            Assert.Equal("Live POs", await ScalarAsync<string>(app, "SELECT name FROM workflow.data_tables"));
            Assert.Equal("PO-LIVE", await ScalarAsync<string>(app, "SELECT data->>'n' FROM workflow.data_table_rows"));

            await ExecAsync(app, "UPDATE workflow.data_tables SET is_deleted = true");
            Assert.Contains("restore it", Assert.Single((await PushAsync()).Notes));
        }
        finally
        {
            await dropSandbox();
            await dropApp();
        }
    }

    private static async Task<(string Conn, Func<Task> Drop)> ScratchAsync()
    {
        var name = "ab_tables_" + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync(Admin!, $"CREATE DATABASE \"{name}\"");
        var conn = new NpgsqlConnectionStringBuilder(Admin!) { Database = name }.ConnectionString;
        await ExecAsync(conn, """
            CREATE SCHEMA users;
            CREATE TABLE users."Users" ("Id" uuid PRIMARY KEY, "DisplayName" text, "FirstName" text, "LastName" text, "Email" text);
            CREATE TABLE users."Groups" ("Id" uuid PRIMARY KEY, "Name" text);
            CREATE TABLE users."UserGroups" ("UserId" uuid, "GroupId" uuid);
            """);
        return (conn, async () =>
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAsync(Admin!, $"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
        });
    }

    private static async Task ExecAsync(string conn, string sql)
    {
        await using var c = new NpgsqlConnection(conn);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c) { CommandTimeout = 300 };
        await cmd.ExecuteNonQueryAsync();
    }

    private static async Task<T> ScalarAsync<T>(string conn, string sql)
    {
        await using var c = new NpgsqlConnection(conn);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c) { CommandTimeout = 300 };
        return (T)(await cmd.ExecuteScalarAsync())!;
    }
}
