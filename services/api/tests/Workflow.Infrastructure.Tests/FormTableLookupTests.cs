using System.Reflection;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;
using SaaSApp.Workflow.Infrastructure.Services;
using SaaSApp.Workflow.Infrastructure.Services.Tables;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Form fields that take their values from a table of Settings > Tables. The database tests run when AB_TEST_PG is set.</summary>
public sealed class FormTableLookupTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");
    private static readonly Guid Tenant = Guid.NewGuid();
    private static readonly Guid Table = Guid.NewGuid();
    private static string Source => "table:" + Table;

    private static string FormJson(string source, string extra = "") => """
        {"panels":[{"id":"p1","fields":[
          {"id":"f1","label":"PO Number","settings":{"specific":{"optionsType":"MASTER","masterFormId":"SOURCE","masterFormColumn":"po_number"}}},
          {"id":"f2","label":"Vendor","settings":{"specific":{"fillValueType":"MASTER","masterFormId":"SOURCE","masterFormColumn":"vendor",
            "masterFormParentColumn":"f1","masterUpdateOpenRequests":true,"masterFormConditionColumn":[{"formField":"f3","masterColumn":"site"}]}}},
          {"id":"f3","label":"Site","settings":{"specific":{}}}EXTRA
        ]}]}
        """.Replace("EXTRA", extra).Replace("SOURCE", source);

    [Fact]
    public void Reads_the_tables_and_columns_a_form_uses()
    {
        var extra = """
            ,{"id":"f4","label":"Total","settings":{"specific":{"masterFormId":"SOURCE","masterFormColumn":"total","masterFormParentColumn":"f3"}}},
            {"id":"f5","label":"Tags","settings":{"specific":{"masterPreselectSourceFieldId":"f1","masterPreselectColumn":"tags"}}},
            {"id":"f6","label":"Lines","settings":{"specific":{"tableColumns":[
              {"id":"c1","settings":{"specific":{"masterFormId":"SOURCE","masterFormColumn":"item"}}}]}}}
            """;

        var links = FormTableLinks.Read(FormJson(Source, extra));

        // "Site": f3 reads no master, so the row is matched to the column with its label.
        Assert.Equal(["item", "po_number", "site", "tags", "total", "vendor"], links[Table].Select(c => c.ToLowerInvariant()).Order());
        Assert.Equal(links[Table], FormTableLinks.Read(JsonSerializer.Serialize(FormJson(Source, extra)))[Table]);
        Assert.Empty(FormTableLinks.Read(FormJson(Guid.NewGuid().ToString())));
        Assert.Empty(FormTableLinks.Read(null));
    }

    [Fact]
    public async Task A_table_answers_like_a_master_form() => await WithTableAsync(async (conn, _) =>
    {
        var entries = Entries(conn);

        var fields = await entries.GetFieldLabelsAsync(Source);
        Assert.Equal(["po_number", "vendor", "total"], fields.Select(f => f.JsonId)); // the lines column is left out
        Assert.Equal("NUMBER", fields[2].Type);

        var values = await entries.GetEntriesByColumnAsync(Source, "PO Number");
        Assert.Equal(["PO-1", "PO-2", "PO-3"], values.Values);
        var filtered = await entries.GetEntriesByColumnAsync(Source, "po_number", null, [new FormEntryColumnFilter(ColumnName: "Vendor", ColumnValue: " acme ")]);
        Assert.Equal(["PO-1", "PO-3"], filtered.Values);

        var rows = await entries.GetEntriesByColumnAsync(Source, "PO Number", "po-2");
        var row = Assert.Single(rows.Entries!);
        Assert.Equal("Globex", row["vendor"]);
        Assert.Equal(20.5m, row["total"]);
        Assert.True(row.ContainsKey("item_id"));
        Assert.False(row.ContainsKey("lines"));

        Assert.Equal(FormEntryByColumnStatus.NotFound, (await entries.GetEntriesByColumnAsync(Source, "PO Number", "PO-9")).Status);
        Assert.Equal(FormEntryByColumnStatus.InvalidRequest, (await entries.GetEntriesByColumnAsync(Source, "Nope")).Status);
        Assert.Equal(FormEntryByColumnStatus.InvalidRequest, (await entries.GetEntriesByColumnAsync(Source, "PO Number", null,
            [new FormEntryColumnFilter(ColumnName: "Nope", ColumnValue: "x")])).Status);

        var page = await entries.ListEntriesAsync(Source, new FormEntryAllRequest(CurrentPage: 2, ItemsPerPage: 2));
        Assert.Equal(3, page.Meta!.TotalItems);
        Assert.Equal("PO-3", Assert.Single(page.Entries!)["po_number"]);
        Assert.Equal(3, (await entries.ListEntriesAsync(Source, new FormEntryAllRequest(ItemsPerPage: 0))).Entries!.Count);

        // Another tenant's table, and one that does not exist.
        Assert.Equal(FormEntryGetStatus.NotFound, (await Entries(conn, Guid.NewGuid()).ListEntriesAsync(Source, new FormEntryAllRequest())).Status);
        Assert.Empty(await entries.GetFieldLabelsAsync("table:" + Guid.NewGuid()));
    });

    [Fact]
    public async Task Rights_on_the_table_decide_who_links_it_and_what_a_form_shows() => await WithTableAsync(async (conn, owner) =>
    {
        await using var db = new NpgsqlConnection(conn);
        await db.OpenAsync();
        var links = FormTableLinks.Read(FormJson(Source));
        var form = Guid.NewGuid().ToString();
        var stranger = new FakeUser(Guid.NewGuid());
        var member = new FakeUser(Guid.NewGuid());
        var group = Guid.NewGuid();
        await ExecAsync(conn, $"""
            INSERT INTO users."UserGroups" VALUES ('{member.Id}', '{group}');
            INSERT INTO workflow.data_table_access (table_id, principal_type, principal_id, can_view, can_add, can_edit, can_delete)
            VALUES ('{Table}', 'GROUP', '{group}', true, false, false, false);
            INSERT INTO dbo."wForm" VALUES ('{form}', 'Invoice request', false);
            """);

        Task Require(FakeUser user, string? formId = null) =>
            FormTableLinkStore.RequireViewAsync(db, Tenant, user, formId, links, default);
        await Assert.ThrowsAsync<InvalidOperationException>(() => Require(stranger));
        await Require(member);
        await Require(new FakeUser(owner));
        await Require(new FakeUser(Guid.NewGuid(), IsAdmin: true));

        await FormTableLinkStore.ReplaceAsync(db, form, links, default);
        await Require(stranger, form); // the form had these links already
        var more = FormTableLinks.Read(FormJson(Source).Replace("\"vendor\"", "\"total\""));
        await Assert.ThrowsAsync<InvalidOperationException>(() => FormTableLinkStore.RequireViewAsync(db, Tenant, stranger, form, more, default));

        Assert.Null(await new FormTableLinkStore(new FakeTenant(conn), member).LimitAsync(Table));
        var limit = await new FormTableLinkStore(new FakeTenant(conn), stranger).LimitAsync(Table);
        Assert.Equal(["po_number", "site", "vendor"], limit!.Order());

        Assert.Equal("Invoice request", Assert.Single(await FormTableLinkStore.FormsReadingAsync(db, Table, default)).FormName);
        await ExecAsync(conn, "UPDATE dbo.\"wForm\" SET \"isDeleted\" = true;");
        Assert.Empty((await new FormTableLinkStore(new FakeTenant(conn), stranger).LimitAsync(Table))!);
        Assert.Empty(await FormTableLinkStore.FormsReadingAsync(db, Table, default));

        await FormTableLinkStore.ReplaceAsync(db, form, FormTableLinks.Read("{}"), default);
        Assert.Empty(await FormTableLinkStore.LinksOfAsync(db, [form], default));
    });

    [Fact]
    public async Task A_push_takes_the_links_of_its_forms_along() => await WithTableAsync((src, _) => WithTableAsync(async (dst, _) =>
    {
        await using var from = new NpgsqlConnection(src);
        await using var to = new NpgsqlConnection(dst);
        await from.OpenAsync();
        await to.OpenAsync();
        var (pushed, unlinked, other) = (Guid.NewGuid().ToString(), Guid.NewGuid().ToString(), Guid.NewGuid().ToString());
        var links = FormTableLinks.Read(FormJson(Source));
        await FormTableLinkStore.ReplaceAsync(from, pushed, links, default);
        await FormTableLinkStore.ReplaceAsync(to, unlinked, links, default);
        await FormTableLinkStore.ReplaceAsync(to, other, links, default);

        await FormTableLinkStore.CopyAsync(from, to, [pushed.ToUpperInvariant(), unlinked], default);

        var after = await FormTableLinkStore.LinksOfAsync(to, [pushed, unlinked, other], default);
        Assert.Equal(new[] { pushed, other }.Order(), after.Select(l => l.FormId).Order());
        Assert.Equal(["po_number", "site", "vendor"], after.Single(l => l.FormId == pushed).Columns.Order());
    }));

    [Theory]
    [InlineData(1, "Globex")]
    [InlineData(2, null)] // two rows match: the request is left alone
    public async Task Open_requests_take_the_tables_new_value(int matches, string? expected)
    {
        var (form, entry) = (Guid.NewGuid().ToString(), Guid.NewGuid());
        var asked = new List<string>();
        JsonElement? saved = null;
        var workflow = Workflow.Domain.Entities.Workflow.Create(Tenant, "AP", null, default, Guid.NewGuid());
        Set(workflow, "FormId", form);
        var instance = (WorkflowInstance)Activator.CreateInstance(typeof(WorkflowInstance), nonPublic: true)!;
        Set(instance, "Status", WorkflowInstanceStatus.Running);

        var entries = Fake<IFormEntryService>((method, args) =>
        {
            if (method == nameof(IFormEntryService.GetEntriesByColumnAsync))
            {
                var filter = Assert.Single((IReadOnlyList<FormEntryColumnFilter>)args[3]!);
                asked.Add($"{args[0]}|{args[1]}={args[2]}|{filter.ColumnName}={filter.ColumnValue}");
                var row = new Dictionary<string, object?> { ["vendor"] = "Globex" };
                return Task.FromResult(new FormEntryByColumnResult(
                    FormEntryByColumnStatus.Found, null, Source, null, null, Enumerable.Repeat(row, matches).ToList()));
            }

            Assert.Equal(nameof(IFormEntryService.UpsertEntryAsync), method);
            saved = ((FormEntryUpsertRequest)args[2]!).Fields!["f2"];
            return Task.FromResult(new FormEntryResult(2, "ok", null));
        });
        var service = new MasterOpenRequestRefreshService(
            Fake<IWorkflowRepository>((method, _) => method == "ListAsync"
                ? Task.FromResult<IReadOnlyList<Workflow.Domain.Entities.Workflow>>([workflow])
                : Task.FromResult<IReadOnlyList<WorkflowInstance>>([instance])),
            Fake<IFormJsonStorageService>((_, _) => Task.FromResult<string?>(FormJson(Source))),
            entries,
            Fake<IWorkflowLegacyMailboxSyncService>((_, _) => Task.FromResult<(string?, Guid?)?>((form, entry))),
            Fake<IWorkflowEzfbFormDataLoader>((_, _) => Task.FromResult<string?>("""{"f1":"PO-2","f2":"Old","f3":"Pune"}""")),
            NullLogger<MasterOpenRequestRefreshService>.Instance);

        var result = await service.RefreshAsync(Source);

        Assert.Equal([$"{Source}|po_number=PO-2|site=Pune"], asked);
        Assert.Equal(expected, saved?.GetString());
        Assert.Equal(expected is null ? 0 : 1, result.UpdatedRequests);
    }

    private static async Task WithTableAsync(Func<string, Guid, Task> test)
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var name = "ab_formtables_" + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync(Admin, $"CREATE DATABASE \"{name}\"");
        var conn = new NpgsqlConnectionStringBuilder(Admin) { Database = name }.ConnectionString;
        try
        {
            var owner = Guid.NewGuid();
            await ExecAsync(conn, """
                CREATE SCHEMA users; CREATE SCHEMA workflow; CREATE SCHEMA dbo;
                CREATE TABLE users."UserGroups" ("UserId" uuid, "GroupId" uuid);
                CREATE TABLE dbo."wForm" (id varchar(64), name text, "isDeleted" boolean);
                """);
            await ExecAsync(conn, DataTableSchemaSql.Ensure);
            await ExecAsync(conn, $$"""
                INSERT INTO workflow.data_tables (id, tenant_id, name, created_by, columns_json) VALUES ('{{Table}}', '{{Tenant}}', 'PO Master', '{{owner}}',
                  '[{"key":"po_number","label":"PO Number","type":"TEXT","required":true},{"key":"vendor","label":"Vendor","type":"TEXT","required":false},
                    {"key":"total","label":"Total","type":"CURRENCY","required":false},{"key":"lines","label":"Lines","type":"TABLE","required":false}]');
                """);
            await ExecAsync(conn, DataTableSchemaSql.EnsureStorage(Table));
            await ExecAsync(conn, $$"""
                INSERT INTO workflow.data_table_rows (id, table_id, data) VALUES
                  (gen_random_uuid(), '{{Table}}', '{"po_number":"PO-1","vendor":"Acme","total":10,"lines":[]}'),
                  (gen_random_uuid(), '{{Table}}', '{"po_number":"PO-2","vendor":"Globex","total":20.5,"lines":[]}'),
                  (gen_random_uuid(), '{{Table}}', '{"po_number":"PO-3","vendor":"ACME","total":null,"lines":[]}');
                """);
            await test(conn, owner);
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAsync(Admin, $"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
        }
    }

    private static FormEntryService Entries(string conn, Guid? tenant = null) => new(
        new FakeTenant(conn, tenant), new FakeUser(Guid.NewGuid()),
        Fake<IWorkflowEzfbFormDataLoader>((_, _) => throw new NotSupportedException()), NullLogger<FormEntryService>.Instance);

    private static async Task ExecAsync(string conn, string sql)
    {
        await using var c = new NpgsqlConnection(conn);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c) { CommandTimeout = 120 };
        await cmd.ExecuteNonQueryAsync();
    }

    private static void Set(object target, string property, object value) =>
        target.GetType().GetProperty(property)!.SetValue(target, value);

    private static T Fake<T>(Func<string, object?[], object?> answer) where T : class
    {
        var proxy = DispatchProxy.Create<T, Proxy>();
        ((Proxy)(object)proxy).Answer = answer;
        return proxy;
    }

    public class Proxy : DispatchProxy
    {
        public Func<string, object?[], object?> Answer = null!;
        protected override object? Invoke(MethodInfo? method, object?[]? args) => Answer(method!.Name, args ?? []);
    }

    private sealed record FakeUser(Guid Id, bool IsAdmin = false) : ICurrentUserProvider
    {
        public Guid? GetUserId() => Id;
    }

    private sealed class FakeTenant(string conn, Guid? tenant = null) : ITenantContext
    {
        public Guid? TenantId => tenant ?? Tenant;
        public string? ConnectionString => conn;
    }
}
