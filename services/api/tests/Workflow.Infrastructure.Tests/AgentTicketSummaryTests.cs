using System.Diagnostics;
using System.Reflection;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Application;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit.Abstractions;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// Agent Builder P2-E: workflow.agent_ticket_summary (store, idempotency) and the dual read in the mailbox lists and the ticket search against a real database.
/// Skipped unless SLA_E2E_POSTGRES is set (same switch as the other end-to-end tests); each test creates and drops its own database.
/// </summary>
public sealed class AgentTicketSummaryTests(ITestOutputHelper output)
{
    private const string Suffix = "e1f2a3b4";
    private const string FormId = "cccccccc-0000-0000-0000-000000000001";
    private const string FieldId = "field-subject";
    private const string Slug = "ftl-qualify";
    private const string LegacyJson1 = "{\"legacy\":1}";
    private const string LegacyJson4 = "{\"legacy\":4}";
    private const string BigJson = "{\"k\":\"v\"}";

    private static readonly Guid WorkflowId = Guid.Parse("e1f2a3b4-0000-0000-0000-000000000001");
    private static readonly Guid TenantId = Guid.Parse("a0000000-0000-0000-0000-000000000009");
    private static readonly Guid Me = Guid.Parse("b0000000-0000-0000-0000-000000000011");

    // ------------------------------------------------------------------ pure (no database)

    [Fact]
    public void Row_maps_to_the_one_UI_dto()
    {
        var run = Guid.NewGuid();
        var at = new DateTimeOffset(2026, 11, 1, 10, 0, 0, TimeSpan.Zero);
        var dto = AgentTicketSummaryStore.ToDto(new AgentTicketSummaryRow(
            Guid.NewGuid(), "node-1", WorkflowId, "Qualify", Slug, 3, run, "review", "NEEDS_REVIEW", "Two lines missing",
            1234.5m, "USD", "RFQ-77", "Harbour", "Acme", 0.62m, at, at));
        Assert.Equal("node-1", dto.ActivityId);
        Assert.Equal("NEEDS_REVIEW", dto.Outcome);
        Assert.Equal(run.ToString("D"), dto.RunId);
        Assert.Equal(DateTimeKind.Utc, dto.UpdatedAtUtc.Kind);
        Assert.Equal(at.UtcDateTime, dto.UpdatedAtUtc);
    }

    [Fact]
    public void A_legacy_row_serialises_without_the_new_property()
    {
        var json = JsonSerializer.Serialize(MinimalRow());
        Assert.DoesNotContain("agentSummary", json, StringComparison.OrdinalIgnoreCase);
        var withSummary = JsonSerializer.Serialize(MinimalRow() with { AgentSummary = AgentTicketSummaryStore.ToDto(Row(Guid.NewGuid(), "n")) });
        Assert.Contains("AgentSummary", withSummary);
    }

    // ------------------------------------------------------------------ store

    [Fact]
    public Task Upsert_is_idempotent_and_a_newer_attempt_replaces_the_row() => Run(async h =>
    {
        var ticket = Guid.NewGuid();
        var t0 = DateTimeOffset.UtcNow.AddMinutes(-10);
        var first = Row(ticket, "node-1", status: "running", outcome: null, insight: null, at: t0);

        await h.Store.UpsertAsync(first);
        await h.Store.UpsertAsync(first); // same write twice
        Assert.Equal(1, await h.Count("workflow.agent_ticket_summary"));

        var done = Row(ticket, "node-1", status: "succeeded", outcome: "QUALIFY", insight: "All lines matched", at: t0.AddMinutes(1), score: 0.91m);
        await h.Store.UpsertAsync(done);
        await h.Store.UpsertAsync(done);
        var got = await h.Store.GetAsync(ticket, "node-1");
        Assert.NotNull(got);
        Assert.Equal("succeeded", got!.Status);
        Assert.Equal("QUALIFY", got.Outcome);
        Assert.Equal(0.91m, got.Score);
        Assert.Equal(1, await h.Count("workflow.agent_ticket_summary"));

        // A late write from an older attempt (retried job finishing after the rerun) must not overwrite the newer row.
        await h.Store.UpsertAsync(first);
        Assert.Equal("succeeded", (await h.Store.GetAsync(ticket, "node-1"))!.Status);

        // created_at is kept from the first insert; a different node on the same ticket is a second row.
        await h.Store.UpsertAsync(Row(ticket, "node-2", at: t0.AddMinutes(2)));
        var all = await h.Store.ListForInstanceAsync(ticket);
        Assert.Equal(["node-1", "node-2"], all.Select(r => r.ActivityId));
        Assert.Equal(t0.UtcDateTime, got.CreatedAt.UtcDateTime, TimeSpan.FromMilliseconds(1));
    });

    [Fact]
    public Task Writer_clips_and_bounds_what_it_stores() => Run(async h =>
    {
        var ticket = Guid.NewGuid();
        await h.Store.UpsertAsync(Row(ticket, "n", insight: new string('x', 400), score: 7m) with { HeadlineAmount = 9e20m });
        var got = (await h.Store.GetAsync(ticket, "n"))!;
        Assert.Equal(AgentTicketSummaryStore.InsightMaxLength, got.Insight!.Length);
        Assert.Equal(1m, got.Score);          // clamped into the CHECK range
        Assert.Null(got.HeadlineAmount);       // does not fit numeric(18,2): dropped, the run is not failed

        await Assert.ThrowsAsync<ArgumentException>(() => h.Store.UpsertAsync(Row(ticket, " ")));
    });

    [Fact]
    public Task Readers_work_before_the_table_exists_and_GetMany_is_one_call() => Run(async h =>
    {
        await h.Exec("DROP TABLE IF EXISTS workflow.agent_ticket_summary;");
        Assert.Null(await h.Store.GetAsync(Guid.NewGuid(), "n"));
        Assert.Empty(await h.Store.ListForInstanceAsync(Guid.NewGuid()));
        Assert.Empty(await h.Store.GetManyAsync([Guid.NewGuid()]));

        var a = Guid.NewGuid();
        var b = Guid.NewGuid();
        await h.Store.UpsertAsync(Row(a, "n1")); // creates the table on first write
        await h.Store.UpsertAsync(Row(a, "n2"));
        await h.Store.UpsertAsync(Row(b, "n1"));
        var many = await h.Store.GetManyAsync([a, b, Guid.NewGuid()]);
        Assert.Equal(2, many.Count);
        Assert.Equal(2, many[a].Count);
    });

    [Fact]
    public Task The_script_in_scripts_postgres_matches_the_ensured_table() => Run(async h =>
    {
        await h.Store.UpsertAsync(Row(Guid.NewGuid(), "n")); // ensured by code
        var ensured = await h.Describe();
        await h.Exec("DROP TABLE workflow.agent_ticket_summary;");

        var script = await File.ReadAllTextAsync(RepoFile("services/api/scripts/postgres/Create_AgentTicketSummary.sql"));
        await h.Exec(script);
        await h.Exec(script); // idempotent
        Assert.Equal(ensured, await h.Describe());
    });

    // ------------------------------------------------------------------ dual read: mailbox list

    [Fact]
    public Task Legacy_only_generic_only_and_mixed_tickets_list_correctly() => Run(async h =>
    {
        // Tickets 1-2 legacy only, 3 generic only (no legacy agent rows), 4 has both a legacy agent row and a generic summary.
        for (var t = 1; t <= 4; t++)
            await h.AddTicket(t, user: Me);
        await h.Exec($"""
            INSERT INTO workflow.agent_data_validation_{Suffix} (workflow_id, process_id, type, agent_response, created_by)
            VALUES ('{WorkflowId}', '{Ticket(1)}', 'QUALIFY_AGENT', '{LegacyJson1}', '{Me}'),
                   ('{WorkflowId}', '{Ticket(4)}', 'QUALIFY_AGENT', '{LegacyJson4}', '{Me}');
            """);

        // Before the table exists: the baseline for every ticket.
        var before = await h.ListInbox();
        Assert.All(before.Items, i => Assert.Null(i.AgentSummary));

        await h.Store.UpsertAsync(Row(Guid.Parse(Ticket(3)), "node-a", outcome: "QUALIFY", insight: "Matched 12 of 12", project: "Harbour", party: "Acme", score: 0.93m, amount: 5000m, reference: "RFQ-3"));
        await h.Store.UpsertAsync(Row(Guid.Parse(Ticket(4)), "node-a", outcome: "NEEDS_REVIEW", at: DateTimeOffset.UtcNow.AddMinutes(-5)));
        await h.Store.UpsertAsync(Row(Guid.Parse(Ticket(4)), "node-b", outcome: "DISQUALIFY", at: DateTimeOffset.UtcNow)); // latest node wins

        var after = await h.ListInbox();
        Assert.Equal(before.TotalCount, after.TotalCount);
        Assert.Equal(before.Items.Select(i => i.WorkflowInstanceId), after.Items.Select(i => i.WorkflowInstanceId));

        var byTicket = after.Items.ToDictionary(i => i.WorkflowInstanceId!);
        Assert.Null(byTicket[Ticket(1)].AgentSummary);
        Assert.Null(byTicket[Ticket(2)].AgentSummary);

        var generic = byTicket[Ticket(3)].AgentSummary!;
        Assert.Equal("QUALIFY", generic.Outcome);
        Assert.Equal("Matched 12 of 12", generic.Insight);
        Assert.Equal("Harbour", generic.Project);
        Assert.Equal("Acme", generic.Party);
        Assert.Equal(0.93m, generic.Score);
        Assert.Equal(5000m, generic.HeadlineAmount);
        Assert.Equal("RFQ-3", generic.ReferenceNo);

        var mixed = byTicket[Ticket(4)];
        Assert.Equal("DISQUALIFY", mixed.AgentSummary!.Outcome);
        Assert.Contains("legacy", mixed.QualifyAgentResponse); // the legacy field is untouched

        // Identical output for legacy tickets: the rows and their JSON do not change once the table exists.
        foreach (var t in new[] { 1, 2 })
        {
            var was = before.Items.Single(i => i.WorkflowInstanceId == Ticket(t));
            var now = byTicket[Ticket(t)];
            Assert.Equal(was, now);
            Assert.Equal(JsonSerializer.Serialize(was), JsonSerializer.Serialize(now));
        }

        // The mixed ticket's legacy columns equal the baseline too (only AgentSummary was added).
        var wasMixed = before.Items.Single(i => i.WorkflowInstanceId == Ticket(4));
        Assert.Equal(wasMixed, mixed with { AgentSummary = null });
    });

    [Fact]
    public Task SkipTotal_and_by_activity_paths_also_carry_the_summary() => Run(async h =>
    {
        await h.AddTicket(1, user: Me);
        await h.AddTicket(2, user: Me);
        await h.Store.UpsertAsync(Row(Guid.Parse(Ticket(2)), "node-a", outcome: "QUALIFY"));

        var skip = await h.Query.ListAsync(new LegacyMailboxListRequest(LegacyMailboxTableKind.Inbox, WorkflowId, null, null, Me, 1, 20, SkipTotal: true));
        Assert.Null(skip.Items.Single(i => i.WorkflowInstanceId == Ticket(1)).AgentSummary);
        Assert.Equal("QUALIFY", skip.Items.Single(i => i.WorkflowInstanceId == Ticket(2)).AgentSummary!.Outcome);
    });

    // ------------------------------------------------------------------ dual read: ticket search

    [Fact]
    public Task Ticket_search_carries_the_summary_for_generic_tickets_only() => Run(async h =>
    {
        for (var t = 1; t <= 3; t++)
            await h.AddSearchTicket(t);
        await h.Store.UpsertAsync(Row(Guid.Parse(Ticket(2)), "node-a", outcome: "NEEDS_REVIEW", insight: "Check pricing", project: "P-9"));

        var search = h.Search();
        var outcome = await search.SearchAsync(WorkflowId, new WorkflowTicketSearchRequest { CurrentPage = 1, ItemsPerPage = 20 });
        Assert.Equal(WorkflowTicketSearchStatus.Found, outcome.Status);
        var items = outcome.Result!.Data.SelectMany(g => g.Value).ToList();
        Assert.Equal(3, items.Count);
        Assert.Null(items.Single(i => i.WorkflowInstanceId == Ticket(1)).AgentSummary);
        var generic = items.Single(i => i.WorkflowInstanceId == Ticket(2)).AgentSummary!;
        Assert.Equal("NEEDS_REVIEW", generic.Outcome);
        Assert.Equal("P-9", generic.Project);
    });

    // ------------------------------------------------------------------ plan and latency

    [Fact]
    public Task The_page_lookup_uses_the_primary_key_index_and_the_list_stays_fast_at_10k_tickets() => Run(async h =>
    {
        const int tickets = 10_000;
        await h.SeedBulk(tickets, withLegacyAgentRows: true);
        await h.Exec("ANALYZE;");

        // Baseline: the legacy list with no summary table at all (the state of every tenant before the first generic run).
        var baseline = await Time(() => h.ListInbox(pageSize: 20));
        Assert.Equal(tickets, baseline.Result.TotalCount);

        // Table present but empty (first generic run happened and was removed, or another workflow only).
        await h.Store.UpsertAsync(Row(Guid.NewGuid(), "seed"));
        var empty = await Time(() => h.ListInbox(pageSize: 20));

        // 10k generic summary rows, 2 nodes on half the tickets.
        await h.Exec($"""
            INSERT INTO workflow.agent_ticket_summary (instance_id, activity_id, workflow_id, agent_slug, agent_version, run_id, status, outcome, insight, project, party, score, updated_at)
            SELECT ('f0000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'node-' || n, '{WorkflowId}', '{Slug}', 1, gen_random_uuid(), 'succeeded',
                   CASE WHEN g % 3 = 0 THEN 'NEEDS_REVIEW' ELSE 'QUALIFY' END, 'Insight ' || g, 'Project ' || (g % 50), 'Party ' || (g % 200), (g % 100) / 100.0,
                   now() - (g || ' seconds')::interval - (n || ' minutes')::interval
            FROM generate_series(1, {tickets}) g, generate_series(1, CASE WHEN g % 2 = 0 THEN 2 ELSE 1 END) n;
            ANALYZE workflow.agent_ticket_summary;
            """);
        var withRows = await Time(() => h.ListInbox(pageSize: 20));
        var withRows100 = await Time(() => h.ListInbox(pageSize: 100));
        Assert.All(withRows.Result.Items, i => Assert.NotNull(i.AgentSummary));
        Assert.Equal(20, withRows.Result.Items.Count);

        var plan = await h.Plan($"""
            SELECT DISTINCT ON (instance_id) instance_id, activity_id, updated_at
            FROM workflow.agent_ticket_summary
            WHERE instance_id = ANY (ARRAY(SELECT instance_id FROM workflow.agent_ticket_summary LIMIT 100))
            ORDER BY instance_id, updated_at DESC, activity_id
            """);
        output.WriteLine(plan);
        Assert.Contains("agent_ticket_summary_pkey", plan);
        // (the Seq Scan in the plan is only the test query's own id generator, aliased agent_ticket_summary_1)
        Assert.Contains("Index Scan using agent_ticket_summary_pkey on agent_ticket_summary ", plan);

        output.WriteLine($"10k tickets, page of 20 (ms): no table {baseline.Ms}, empty table {empty.Ms}, 10k summary rows {withRows.Ms}; page of 100: {withRows100.Ms}");
        // Bound: the lookup adds one indexed query per page; both pages must stay far below an interactive limit even on a shared CI box.
        Assert.True(withRows.Ms < 3000, $"page of 20 took {withRows.Ms} ms");
        Assert.True(withRows100.Ms < 5000, $"page of 100 took {withRows100.Ms} ms");
    });

    private static async Task<(T Result, long Ms)> Time<T>(Func<Task<T>> run)
    {
        await run(); // warm-up: plan cache, connection
        var best = long.MaxValue;
        T last = default!;
        for (var i = 0; i < 3; i++)
        {
            var sw = Stopwatch.StartNew();
            last = await run();
            best = Math.Min(best, sw.ElapsedMilliseconds);
        }

        return (last, best);
    }

    // ------------------------------------------------------------------ helpers

    private static string Ticket(int n) => $"f0000000-0000-0000-0000-{n:D12}";

    private static string RepoFile(string relative)
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null && !File.Exists(Path.Combine(dir.FullName, relative)))
            dir = dir.Parent;
        return dir == null ? throw new FileNotFoundException(relative) : Path.Combine(dir.FullName, relative);
    }

    private static AgentTicketSummaryRow Row(
        Guid ticket,
        string activity,
        string status = "succeeded",
        string? outcome = "QUALIFY",
        string? insight = "Looks fine",
        string? project = null,
        string? party = null,
        decimal? score = null,
        decimal? amount = null,
        string? reference = null,
        DateTimeOffset? at = null)
    {
        var when = at ?? DateTimeOffset.UtcNow;
        return new AgentTicketSummaryRow(ticket, activity, WorkflowId, "Qualify", Slug, 1, Guid.NewGuid(), status, outcome, insight,
            amount, amount is null ? null : "USD", reference, project, party, score, when, when);
    }

    private static LegacyMailboxRowDto MinimalRow() =>
        new(1, null, null, null, "n", Ticket(1), null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null,
            null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null);

    private static async Task Run(Func<Harness, Task> test)
    {
        var server = Environment.GetEnvironmentVariable("SLA_E2E_POSTGRES");
        if (string.IsNullOrWhiteSpace(server))
            return;

        var name = $"agent_summary_e2e_{Guid.NewGuid():N}";
        await using (var admin = new NpgsqlConnection(server))
        {
            await admin.OpenAsync();
            await using var create = new NpgsqlCommand($"CREATE DATABASE {name};", admin);
            await create.ExecuteNonQueryAsync();
        }

        var connectionString = new NpgsqlConnectionStringBuilder(server) { Database = name, Pooling = false }.ConnectionString;
        try
        {
            await test(await Harness.CreateAsync(connectionString));
        }
        finally
        {
            await using var admin = new NpgsqlConnection(server);
            await admin.OpenAsync();
            await using var drop = new NpgsqlCommand($"DROP DATABASE IF EXISTS {name} WITH (FORCE);", admin);
            await drop.ExecuteNonQueryAsync();
        }
    }

    private sealed class Harness
    {
        private readonly string _connectionString;
        private readonly DateTime _start = new(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        private FakeTenant _tenant = null!;

        private Harness(string connectionString) => _connectionString = connectionString;

        public WorkflowLegacyMailboxQueryService Query { get; private set; } = null!;
        public AgentTicketSummaryStore Store { get; private set; } = null!;

        public static async Task<Harness> CreateAsync(string connectionString)
        {
            var h = new Harness(connectionString);
            await h.Exec($"""
                CREATE SCHEMA workflow;
                CREATE SCHEMA users;
                CREATE SCHEMA IF NOT EXISTS dbo;
                CREATE TABLE users."Users" ("Id" uuid PRIMARY KEY, "Email" text, "IsDeleted" boolean NOT NULL DEFAULT false);
                CREATE TABLE workflow."groupUser" ("GroupId" integer, "UserId" uuid, "IsDeleted" boolean NOT NULL DEFAULT false);
                CREATE TABLE workflow."WorkflowSteps" ("Id" uuid PRIMARY KEY, "WorkflowId" uuid, "ActivityId" text, "ApproversJson" text, "AssignedToUserId" uuid, "IsDeleted" boolean NOT NULL DEFAULT false);
                CREATE TABLE workflow."Workflows" ("Id" uuid PRIMARY KEY, "FormId" text, "Name" text, "IsDeleted" boolean NOT NULL DEFAULT false);
                INSERT INTO workflow."Workflows" ("Id", "FormId", "Name") VALUES ('{WorkflowId}', '{FormId}', 'RFQ');
                CREATE TABLE dbo."wFormControl" (id serial PRIMARY KEY, "parentId" integer, "wFormId" text, "jsonId" text, name text, type text, "isDeleted" boolean NOT NULL DEFAULT false);
                INSERT INTO dbo."wFormControl" ("wFormId", "jsonId", name, type) VALUES ('{FormId}', '{FieldId}', 'Subject', 'SHORT_TEXT');
                CREATE TABLE dbo.ezfb_cccccccc_items (item_id uuid PRIMARY KEY, "{FieldId}" text, is_deleted boolean NOT NULL DEFAULT false);
                INSERT INTO users."Users" ("Id", "Email") VALUES ('{Me}', 'me@example.com');
                """);

            foreach (var field in typeof(WorkflowTableCreator).GetFields(BindingFlags.NonPublic | BindingFlags.Static))
            {
                if (field.GetValue(null) is System.Collections.Concurrent.ConcurrentDictionary<string, byte> ensured)
                    ensured.TryRemove(Suffix, out _);
            }

            h._tenant = new FakeTenant(connectionString);
            var creator = new WorkflowTableCreator();
            await creator.EnsureWorkflowTablesForStartAsync(WorkflowId, connectionString);
            var sync = new WorkflowLegacyMailboxSyncService(h._tenant, creator, NullLogger<WorkflowLegacyMailboxSyncService>.Instance);
            h.Query = new WorkflowLegacyMailboxQueryService(
                h._tenant,
                new WorkflowEzfbFormDataLoader(h._tenant),
                DispatchProxy.Create<IRepositoryItemQueryService, WorkflowMailboxListEndToEndTests.EmptyProxy>(),
                sync,
                DispatchProxy.Create<IWorkflowInsightService, WorkflowMailboxListEndToEndTests.EmptyProxy>());
            h.Store = new AgentTicketSummaryStore(h._tenant);
            return h;
        }

        public WorkflowTicketSearchService Search() =>
            new(_tenant, new NoEmails(),
                DispatchProxy.Create<IFormEntryService, WorkflowMailboxListEndToEndTests.EmptyProxy>(),
                DispatchProxy.Create<IFormJsonStorageService, WorkflowMailboxListEndToEndTests.EmptyProxy>(),
                NullLogger<WorkflowTicketSearchService>.Instance);

        public Task<LegacyMailboxListResult> ListInbox(int pageSize = 20) =>
            Query.ListAsync(new LegacyMailboxListRequest(LegacyMailboxTableKind.Inbox, WorkflowId, null, null, Me, 1, pageSize));

        /// <summary>A ticket with one open step and one inbox row, created in ticket order.</summary>
        public async Task AddTicket(int ticket, Guid user)
        {
            await Exec($"""
                INSERT INTO workflow.transaction_{Suffix} (workflow_instance_id, stage_name, stage_type, action_status, activity_user_id, created_by)
                VALUES ('{Ticket(ticket)}', 'Review', 'NORMAL', 0, '{user}', '{user}');
                INSERT INTO dbo.ezfb_cccccccc_items (item_id, "{FieldId}") VALUES ('{FormEntry(ticket)}', 'Subject {ticket}');
                INSERT INTO workflow.inbox_{Suffix}
                    (user_id, workflow_id, name, workflow_instance_id, transaction_created_at, transaction_created_by, form_id, form_entry_id, stage, stage_type)
                VALUES ('{user}', '{WorkflowId}', 'Ticket {ticket}', '{Ticket(ticket)}',
                    '{_start.AddHours(ticket):O}', '{user}', '{FormId}', '{FormEntry(ticket)}', 'Review', 'NORMAL');
                """);
        }

        /// <summary>The rows the ticket search reads: instance, process_form (form entry), ezfb item and a transaction.</summary>
        public Task AddSearchTicket(int ticket) => Exec($"""
            INSERT INTO workflow.workflow_instances_{Suffix} (id, tenant_id, workflow_id, workflow_name, workflow_version, status, started_by, started_at_utc, reference_number)
            VALUES ('{Ticket(ticket)}', '{TenantId}', '{WorkflowId}', 'RFQ', 1, 1, '{Me}', '{_start.AddHours(ticket):O}', 'REF-{ticket}');
            INSERT INTO dbo.ezfb_cccccccc_items (item_id, "{FieldId}") VALUES ('{FormEntry(ticket)}', 'Subject {ticket}');
            INSERT INTO workflow.process_form_{Suffix} (workflow_instance_id, w_form_id, form_entry_id, created_by)
            VALUES ('{Ticket(ticket)}', '{FormId}', '{FormEntry(ticket)}', '{Me}');
            INSERT INTO workflow.transaction_{Suffix} (workflow_instance_id, stage_name, stage_type, action_status, activity_user_id, created_by, created_at)
            VALUES ('{Ticket(ticket)}', 'Review', 'NORMAL', 0, '{Me}', '{Me}', '{_start.AddHours(ticket):O}');
            """);

        public Task SeedBulk(int tickets, bool withLegacyAgentRows) => Exec($"""
            INSERT INTO workflow.transaction_{Suffix} (workflow_instance_id, stage_name, stage_type, action_status, activity_user_id, created_by, created_at)
            SELECT ('f0000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'Review', 'NORMAL', 0, '{Me}', '{Me}', '{_start:O}'::timestamptz + (g || ' minutes')::interval
            FROM generate_series(1, {tickets}) g;
            INSERT INTO dbo.ezfb_cccccccc_items (item_id, "{FieldId}")
            SELECT ('d0000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'Subject ' || g FROM generate_series(1, {tickets}) g;
            INSERT INTO workflow.inbox_{Suffix}
                (user_id, workflow_id, name, workflow_instance_id, transaction_created_at, transaction_created_by, form_id, form_entry_id, stage, stage_type)
            SELECT '{Me}', '{WorkflowId}', 'Ticket ' || g, 'f0000000-0000-0000-0000-' || lpad(g::text, 12, '0'),
                   '{_start:O}'::timestamptz + (g || ' minutes')::interval, '{Me}', '{FormId}', 'd0000000-0000-0000-0000-' || lpad(g::text, 12, '0'), 'Review', 'NORMAL'
            FROM generate_series(1, {tickets}) g;
            {(withLegacyAgentRows ? $"""
            INSERT INTO workflow.agent_data_validation_{Suffix} (workflow_id, process_id, type, agent_response, agent_html_response, created_by)
            SELECT '{WorkflowId}', ('f0000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'QUALIFY_AGENT', repeat('{BigJson}', 400), repeat('<p>x</p>', 200), '{Me}'
            FROM generate_series(1, {tickets}) g;
            """ : "")}
            """);

        public async Task<int> Count(string table)
        {
            await using var connection = await OpenAsync();
            await using var cmd = new NpgsqlCommand($"SELECT COUNT(*) FROM {table};", connection);
            return Convert.ToInt32(await cmd.ExecuteScalarAsync());
        }

        public async Task<string> Describe()
        {
            await using var connection = await OpenAsync();
            await using var cmd = new NpgsqlCommand("""
                SELECT string_agg(x, E'\n' ORDER BY x) FROM (
                    SELECT 'col ' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(numeric_precision::text, '') || ',' || COALESCE(numeric_scale::text, '') AS x
                    FROM information_schema.columns WHERE table_schema = 'workflow' AND table_name = 'agent_ticket_summary'
                    UNION ALL SELECT 'idx ' || indexdef FROM pg_indexes WHERE schemaname = 'workflow' AND tablename = 'agent_ticket_summary'
                    UNION ALL SELECT 'con ' || pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = 'workflow.agent_ticket_summary'::regclass
                ) t;
                """, connection);
            return (string)(await cmd.ExecuteScalarAsync())!;
        }

        public async Task<string> Plan(string sql)
        {
            await using var connection = await OpenAsync();
            await using var cmd = new NpgsqlCommand("EXPLAIN " + sql, connection);
            var lines = new List<string>();
            await using var reader = await cmd.ExecuteReaderAsync();
            while (await reader.ReadAsync())
                lines.Add(reader.GetString(0));
            return string.Join('\n', lines);
        }

        private static string FormEntry(int ticket) => $"d0000000-0000-0000-0000-{ticket:D12}";

        public async Task Exec(string sql)
        {
            await using var connection = await OpenAsync();
            await using var cmd = new NpgsqlCommand(sql, connection) { CommandTimeout = 300 };
            await cmd.ExecuteNonQueryAsync();
        }

        private async Task<NpgsqlConnection> OpenAsync()
        {
            var connection = new NpgsqlConnection(_connectionString);
            await connection.OpenAsync();
            return connection;
        }
    }

    private sealed class FakeTenant(string connectionString) : ITenantContext, SaaSApp.MultiTenancy.ITenantConnectionProvider
    {
        public Guid? TenantId => AgentTicketSummaryTests.TenantId;
        public string? ConnectionString => connectionString;
        public void SetConnectionString(string connectionString) { }
    }

    private sealed class NoEmails : IUserEmailLookup
    {
        public Task<IReadOnlyDictionary<Guid, string>> GetEmailsAsync(IEnumerable<Guid> userIds, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyDictionary<Guid, string>>(new Dictionary<Guid, string>());

        public Task<IReadOnlyDictionary<Guid, UserProfileLookupDto>> GetProfilesAsync(IEnumerable<Guid> userIds, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyDictionary<Guid, UserProfileLookupDto>>(new Dictionary<Guid, UserProfileLookupDto>());
    }
}
