using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.Api.Services.Sandbox;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Infrastructure.Services;
using SaaSApp.Workflow.Infrastructure.Services.Tables;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Push to App on two real databases, with the form service on both sides and a small blob server in memory. Runs only when
/// <c>AB_TEST_PG</c> holds an admin connection string. Invented data.
/// </summary>
public sealed class SandboxPushPostgresTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");
    private const string Owner = "owner@example.com";

    [Fact]
    public async Task A_pushed_workflow_has_the_design_of_its_forms_in_the_app()
    {
        if (string.IsNullOrWhiteSpace(Admin)) return;
        await using var pair = await Pair.CreateAsync();
        var table = Guid.NewGuid();
        await pair.Sandbox.ExecAsync(DataTableSchemaSql.Ensure + $"""
            INSERT INTO workflow.data_tables (id, tenant_id, name, columns_json) VALUES
                ('{table}', '{pair.Sandbox.Tenant}', 'PO table', '[{Column}]');
            """);
        var master = await pair.Sandbox.CreateFormAsync("Departments", Field("d1", "Department"));
        var form = await pair.Sandbox.CreateFormAsync("Invoice",
            Field("f1", "Invoice No"), Field("f2", "PO", $"table:{table}", "n"), Field("f3", "Department", master, "d1"));
        var workflow = await pair.Sandbox.AddWorkflowAsync(form);

        var preview = await pair.Copier.PreviewAsync(pair.Sandbox.Conn, pair.Sandbox.Tenant, pair.App.Conn, "workflow", workflow.ToString(), default);
        await pair.PushAsync(workflow);

        Assert.Equal(["form:Departments", "form:Invoice", "table:PO table", "workflow:Invoices"],
            preview.Select(i => $"{i.Kind}:{i.Name}").Order());
        foreach (var id in new[] { form, master })
        {
            var there = await pair.App.Forms.GetByIdAsync(id);
            var here = await pair.Sandbox.Forms.GetByIdAsync(id);
            Assert.NotNull(there?.FormJson); // without it the form opens empty in the App
            // The same design, with the App's user in place of the sandbox's.
            Assert.Equal(here!.FormJson!.Value.GetRawText().Replace(pair.Sandbox.User.ToString(), pair.App.User.ToString()), there!.FormJson!.Value.GetRawText());
            Assert.Contains(pair.App.User.ToString(), there.FormJson.Value.GetRawText());
        }
    }

    [Fact]
    public async Task Pushing_a_changed_form_again_replaces_its_fields_and_leaves_other_forms_alone()
    {
        if (string.IsNullOrWhiteSpace(Admin)) return;
        await using var pair = await Pair.CreateAsync();
        var form = await pair.Sandbox.CreateFormAsync("Invoice", Field("f1", "Invoice No"), Lines);
        var workflow = await pair.Sandbox.AddWorkflowAsync(form);
        await pair.PushAsync(workflow);
        // A form made in the App takes the numbers that the sandbox gives to the fields it saves next.
        var own = await pair.App.CreateFormAsync("Only in App", Field("a1", "App field 1"), Field("a2", "App field 2"), Field("a3", "App field 3"));

        await pair.Sandbox.UpdateFormAsync(form, "Invoice", Field("f1", "Invoice Number"), Lines, Field("f9", "Notes"));
        await pair.PushAsync(workflow);

        Assert.Equal(["Invoice Number", "Item", "Lines", "Notes"], await pair.App.FieldsAsync(form));
        Assert.Equal(["App field 1", "App field 2", "App field 3"], await pair.App.FieldsAsync(own));
        // A column of a table field still belongs to that field.
        Assert.Equal("Lines", await pair.App.ScalarAsync($"""
            SELECT p.name FROM dbo."wFormControl" c JOIN dbo."wFormControl" p ON p.id = c."parentId" AND p."wFormId" = c."wFormId"
            WHERE c."wFormId" = '{form}' AND c.name = 'Item'
            """));
        // The App can still save the form itself.
        await pair.App.UpdateFormAsync(form, "Invoice", Field("f1", "Changed in App"));
        Assert.Equal(["Changed in App"], await pair.App.FieldsAsync(form));
    }

    [Fact]
    public async Task Access_given_in_the_app_stays_and_is_not_doubled()
    {
        if (string.IsNullOrWhiteSpace(Admin)) return;
        await using var pair = await Pair.CreateAsync();
        var workflow = await pair.Sandbox.AddWorkflowAsync(await pair.Sandbox.CreateFormAsync("Invoice", Field("f1", "Invoice No")));
        await pair.Sandbox.ExecAsync(Access(pair.Sandbox, workflow, pair.Sandbox.User));
        Guid appOnly = Guid.NewGuid(), otherWorkflow = Guid.NewGuid();
        await pair.App.ExecAsync(Access(pair.App, otherWorkflow, appOnly)); // row number 1, as in the sandbox
        await pair.PushAsync(workflow);
        await pair.App.ExecAsync(Access(pair.App, workflow, appOnly));
        await pair.PushAsync(workflow);

        foreach (var table in new[] { "WorkflowUsers", "WorkflowSecurity" })
        {
            Assert.Equal(new[] { $"{workflow} {pair.App.User}", $"{workflow} {appOnly}", $"{otherWorkflow} {appOnly}" }.Order(StringComparer.Ordinal),
                (await pair.App.ListAsync($"""SELECT "WorkflowId" || ' ' || "UserId" FROM workflow."{table}" """)).Order(StringComparer.Ordinal));
        }
    }

    [Fact]
    public async Task An_item_is_the_same_after_its_push_until_it_is_changed()
    {
        if (string.IsNullOrWhiteSpace(Admin)) return;
        await using var pair = await Pair.CreateAsync();
        var form = await pair.Sandbox.CreateFormAsync("Invoice", Field("f1", "Invoice No"), Lines);
        var workflow = await pair.Sandbox.AddWorkflowAsync(form);
        await pair.Sandbox.ExecAsync(Access(pair.Sandbox, workflow, pair.Sandbox.User));
        await pair.App.CreateFormAsync("Only in App", Field("a1", "App field")); // the App's numbers differ now
        Assert.Equal(("new", "new"), await pair.StatesAsync(form, workflow));

        await pair.PushAsync(workflow);
        Assert.Equal(("same", "same"), await pair.StatesAsync(form, workflow));
        await pair.App.ExecAsync(Access(pair.App, workflow, Guid.NewGuid()));
        Assert.Equal(("same", "same"), await pair.StatesAsync(form, workflow));

        // As pushed before designs were copied: the App has the rows but not the design, so it can be pushed again.
        pair.Blobs.Forget(pair.App.Tenant, form);
        Assert.Equal(("changed", "same"), await pair.StatesAsync(form, workflow));
        await pair.PushAsync(workflow);
        Assert.Equal(("same", "same"), await pair.StatesAsync(form, workflow));

        await pair.Sandbox.UpdateFormAsync(form, "Invoice", Field("f1", "Invoice Number"));
        Assert.Equal(("changed", "same"), await pair.StatesAsync(form, workflow));
    }

    [Fact]
    public async Task A_folder_name_the_app_already_uses_stops_the_push_with_a_clear_message()
    {
        if (string.IsNullOrWhiteSpace(Admin)) return;
        await using var pair = await Pair.CreateAsync();
        var workflow = await pair.Sandbox.AddWorkflowAsync(await pair.Sandbox.CreateFormAsync("Invoice", Field("f1", "Invoice No")));
        var folder = await pair.Sandbox.AddFolderAsync("AP Documents");
        await pair.Sandbox.ExecAsync($"""UPDATE workflow."Workflows" SET "RepositoryId" = '{folder}'""");
        await pair.App.AddFolderAsync("AP Documents");

        var error = await Assert.ThrowsAsync<SandboxPushConflictException>(() => pair.PushAsync(workflow));

        Assert.Contains("\"AP Documents\"", error.UserMessage);
        Assert.Empty(await pair.App.ListAsync("""SELECT "Name" FROM workflow."Workflows" """));
        await pair.App.ExecAsync("""UPDATE repository."Repositories" SET "Name" = 'Old AP Documents'""");
        await pair.PushAsync(workflow);
        Assert.Equal(["AP Documents", "Old AP Documents"], await pair.App.ListAsync("""SELECT "Name" FROM repository."Repositories" ORDER BY 1"""));
    }

    [Fact]
    public async Task A_new_sandbox_gets_the_forms_of_the_app_with_their_design()
    {
        if (string.IsNullOrWhiteSpace(Admin)) return;
        await using var pair = await Pair.CreateAsync();
        var form = await pair.App.CreateFormAsync("Invoice", Field("f1", "Invoice No"), Lines);
        await pair.App.AddWorkflowAsync(form);

        for (var i = 0; i < 2; i++) // a second run keeps what is there
            await pair.Copier.CopyAllAsync(pair.App.Conn, pair.App.Tenant, pair.Sandbox.Conn, pair.Sandbox.Tenant, Owner, default);

        Assert.NotNull((await pair.Sandbox.Forms.GetByIdAsync(form))?.FormJson);
        Assert.Equal(["Invoice No", "Item", "Lines"], await pair.Sandbox.FieldsAsync(form));
    }

    private static string Access(Side side, Guid workflow, Guid user) => $"""
        INSERT INTO workflow."WorkflowUsers" ("TenantId", "WorkflowId", "UserId") VALUES ('{side.Tenant}', '{workflow}', '{user}');
        INSERT INTO workflow."WorkflowSecurity" ("TenantId", "WorkflowId", "UserId") VALUES ('{side.Tenant}', '{workflow}', '{user}');
        """;

    private const string Column = """{"key":"n","label":"PO Number","type":"TEXT","required":true}""";

    private static object Field(string id, string label, string? masterFormId = null, string? masterFormColumn = null) =>
        new { id, label, type = "SHORT_TEXT", settings = new { specific = new { masterFormId, masterFormColumn } } };

    private static readonly object Lines = new
    {
        id = "t1", label = "Lines", type = "TABLE",
        settings = new { specific = new { tableColumns = new[] { new { id = "c1", label = "Item", type = "SHORT_TEXT" } } } },
    };

    private sealed class Pair(Side sandbox, Side app, FakeBlobs blobs, SandboxSetupCopier copier) : IAsyncDisposable
    {
        public Side Sandbox => sandbox;
        public Side App => app;
        public SandboxSetupCopier Copier => copier;

        public static async Task<Pair> CreateAsync()
        {
            var blobs = new FakeBlobs();
            return new Pair(await Side.CreateAsync(blobs), await Side.CreateAsync(blobs), blobs,
                new SandboxSetupCopier(blobs.Configuration, NullLoggerFactory.Instance, NullLogger<SandboxSetupCopier>.Instance));
        }

        public Task<SetupCopyResult> PushAsync(Guid workflow) =>
            copier.PushAsync(sandbox.Conn, sandbox.Tenant, app.Conn, app.Tenant, Owner, "workflow", workflow.ToString(), default);

        public FakeBlobs Blobs => blobs;

        public async Task<(string Form, string Workflow)> StatesAsync(string form, Guid workflow)
        {
            async Task<string> StateAsync(string kind, string id) =>
                (await copier.ItemStatesAsync(sandbox.Conn, sandbox.Tenant, app.Conn, app.Tenant, Owner, kind, default))[id];
            return (await StateAsync("form", form), await StateAsync("workflow", workflow.ToString()));
        }

        public async ValueTask DisposeAsync()
        {
            await sandbox.DropAsync();
            await app.DropAsync();
            blobs.Dispose();
        }
    }

    /// <summary>One workspace: its database, its user and its form service.</summary>
    private sealed class Side(string database, IConfiguration configuration) : ITenantContext, ICurrentUserProvider
    {
        public Guid Tenant { get; } = Guid.NewGuid();
        public Guid User { get; } = Guid.NewGuid();
        public string Conn { get; } = new NpgsqlConnectionStringBuilder(Admin!) { Database = database }.ConnectionString;
        public FormService Forms => new(this, this, new FormJsonStorageService(this, configuration, NullLogger<FormJsonStorageService>.Instance), NullLogger<FormService>.Instance);

        Guid? ITenantContext.TenantId => Tenant;
        string? ITenantContext.ConnectionString => Conn;
        Guid? ICurrentUserProvider.GetUserId() => User;
        bool ICurrentUserProvider.IsAdmin => true;

        public static async Task<Side> CreateAsync(FakeBlobs blobs)
        {
            var side = new Side("ab_push_" + Guid.NewGuid().ToString("N")[..12], blobs.Configuration);
            await RunAsync(Admin!, $"CREATE DATABASE \"{new NpgsqlConnectionStringBuilder(side.Conn).Database}\"");
            foreach (var script in new[] { "02_CreateTenantDatabase", "CreateWorkflowSchemaComplete", "CreateRepositorySchema" })
                await side.ExecAsync(await File.ReadAllTextAsync(Path.Combine(ScriptsFolder(), script + ".sql")));
            await side.ExecAsync($"""
                CREATE SCHEMA IF NOT EXISTS users;
                CREATE TABLE IF NOT EXISTS users."Users" ("Id" uuid PRIMARY KEY, "Email" text, "IsDeleted" boolean NOT NULL DEFAULT false);
                INSERT INTO users."Users" ("Id", "Email") VALUES ('{side.User}', '{Owner}');
                """);
            return side;
        }

        private static string ScriptsFolder([CallerFilePath] string here = "") =>
            Path.Combine(Path.GetDirectoryName(here)!, "..", "..", "scripts", "postgres");

        private string Design(string name, object[] fields) => JsonSerializer.Serialize(new
        {
            panels = new[] { new { id = "p1", fields } },
            settings = new
            {
                general = new { name, description = "", layout = "CLASSIC", type = "WORKFLOW", superUser = new[] { User.ToString() } },
                publish = new { publishOption = "PUBLISHED" },
            },
        });

        private static FormJsonDto Dto(string json) =>
            JsonSerializer.Deserialize<FormJsonDto>(json, new JsonSerializerOptions(JsonSerializerDefaults.Web))!;

        public async Task<string> CreateFormAsync(string name, params object[] fields)
        {
            var json = Design(name, fields);
            var result = await Forms.CreateFormAsync(Dto(json), json);
            Assert.Equal(FormCreateStatus.Created, result.Status);
            return result.FormId!;
        }

        public async Task UpdateFormAsync(string id, string name, params object[] fields)
        {
            var json = Design(name, fields);
            Assert.Equal(FormUpdateStatus.Updated, (await Forms.UpdateFormAsync(id, Dto(json), json)).Status);
        }

        public async Task<Guid> AddWorkflowAsync(string formId)
        {
            var id = Guid.NewGuid();
            await ExecAsync($"""
                INSERT INTO workflow."Workflows" ("Id", "TenantId", "Name", "FormId", "CreatedBy") VALUES ('{id}', '{Tenant}', 'Invoices', '{formId}', '{User}');
                """);
            await new WorkflowJsonStorageService(this, configuration, NullLogger<WorkflowJsonStorageService>.Instance)
                .SaveWorkflowJsonAsync(id, """{"blocks":[]}""");
            return id;
        }

        public async Task<Guid> AddFolderAsync(string name)
        {
            var id = Guid.NewGuid();
            await ExecAsync($"""
                INSERT INTO repository."StorageProviders" ("TenantId", "Code", "Name") VALUES ('{Tenant}', 'EZOFIS', 'EZOFIS');
                INSERT INTO repository."Repositories" ("Id", "TenantId", "Name", "StorageProviderId", "ItemsTableName", "StageTableName", "CreatedBy")
                    SELECT '{id}', '{Tenant}', '{name}', "Id", 'items_x', 'stage_x', '{User}' FROM repository."StorageProviders" LIMIT 1;
                """);
            return id;
        }

        public Task<List<string>> FieldsAsync(string formId) =>
            ListAsync($"""SELECT name FROM dbo."wFormControl" WHERE "wFormId" = '{formId}' AND NOT "isDeleted" ORDER BY name""");

        public Task ExecAsync(string sql) => RunAsync(Conn, sql);

        public async Task<string?> ScalarAsync(string sql) => (await ListAsync(sql)).FirstOrDefault();

        public async Task<List<string>> ListAsync(string sql)
        {
            await using var c = new NpgsqlConnection(Conn);
            await c.OpenAsync();
            await using var cmd = new NpgsqlCommand(sql, c);
            await using var reader = await cmd.ExecuteReaderAsync();
            var list = new List<string>();
            while (await reader.ReadAsync()) list.Add(reader.GetString(0));
            return list;
        }

        public Task DropAsync()
        {
            NpgsqlConnection.ClearAllPools();
            return RunAsync(Admin!, $"DROP DATABASE IF EXISTS \"{new NpgsqlConnectionStringBuilder(Conn).Database}\" WITH (FORCE)");
        }

        private static async Task RunAsync(string conn, string sql)
        {
            await using var c = new NpgsqlConnection(conn);
            await c.OpenAsync();
            await using var cmd = new NpgsqlCommand(sql, c) { CommandTimeout = 300 };
            await cmd.ExecuteNonQueryAsync();
        }
    }

    /// <summary>Enough of Azure Blob Storage for the design files: each workspace has its own container, as in production.</summary>
    private sealed class FakeBlobs : IDisposable
    {
        private readonly HttpListener _listener = new();
        private readonly ConcurrentDictionary<string, byte[]> _files = new();

        public IConfiguration Configuration { get; }

        public FakeBlobs()
        {
            var free = new TcpListener(IPAddress.Loopback, 0);
            free.Start();
            var port = ((IPEndPoint)free.LocalEndpoint).Port;
            free.Stop();
            _listener.Prefixes.Add($"http://127.0.0.1:{port}/");
            _listener.Start();
            var key = Convert.ToBase64String(Encoding.UTF8.GetBytes("test only"));
            Configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["EzofisBlobStorage:ConnectionString"] =
                    $"DefaultEndpointsProtocol=http;AccountName=test;AccountKey={key};BlobEndpoint=http://127.0.0.1:{port}/test;",
            }).Build();
            _ = ServeAsync();
        }

        public void Forget(Guid tenant, string formId)
        {
            foreach (var path in _files.Keys.Where(x => x.Contains(tenant.ToString("N")) && x.Contains(formId)))
                _files.TryRemove(path, out _);
        }

        private async Task ServeAsync()
        {
            while (_listener.IsListening)
            {
                HttpListenerContext http;
                try { http = await _listener.GetContextAsync(); }
                catch (Exception ex) when (ex is HttpListenerException or ObjectDisposedException) { return; }
                await AnswerAsync(http.Request, http.Response);
                http.Response.Close();
            }
        }

        private async Task AnswerAsync(HttpListenerRequest request, HttpListenerResponse response)
        {
            var path = request.Url!.AbsolutePath;
            response.Headers["ETag"] = "\"1\"";
            response.Headers["Last-Modified"] = DateTime.UtcNow.ToString("R");
            if (request.HttpMethod == "PUT")
            {
                using var body = new MemoryStream();
                await request.InputStream.CopyToAsync(body);
                if (!request.Url.Query.Contains("restype=container")) _files[path] = body.ToArray();
                response.StatusCode = 201;
            }
            else if (_files.TryGetValue(path, out var file))
            {
                response.Headers["x-ms-blob-type"] = "BlockBlob";
                response.ContentLength64 = file.Length;
                if (request.HttpMethod == "GET") await response.OutputStream.WriteAsync(file);
            }
            else
            {
                response.StatusCode = 404;
                response.Headers["x-ms-error-code"] = "BlobNotFound";
            }
        }

        public void Dispose() => _listener.Close();
    }
}
