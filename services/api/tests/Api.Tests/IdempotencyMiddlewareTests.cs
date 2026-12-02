using System.Security.Claims;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.Api.Middleware;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Api.Services.Playground;
using SaaSApp.Api.Services.Requests;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Tests;

/// <summary>
/// MCP slice S8b, N-04: Idempotency-Key on routes the manifest marks <c>idempotency: required</c>. The pass-through cases run
/// everywhere; the stored-answer cases need Postgres and run only when <c>AB_TEST_PG</c> holds an admin connection string.
/// </summary>
public class IdempotencyMiddlewareTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");
    private const string StartTemplate = "api/Workflows/{id:guid}/start/json";
    private static readonly Guid Tenant = Guid.NewGuid();
    private static readonly Guid User = Guid.NewGuid();

    private static McpRouteCatalog Catalog() => new([
        new McpRoute("POST", "/api/Workflows/{id}/start/json", "request_start", "requests", "live") { Idempotency = "required" },
        new McpRoute("POST", "/api/Workflows/{workflowId}/instances/{instanceId}/comments", "request_comment_add", "requests", "live")
    ]);

    private sealed class Tenancy(string? connection) : ITenantConnectionProvider
    {
        public string? ConnectionString { get; private set; } = connection;
        public void SetConnectionString(string connectionString) => ConnectionString = connectionString;
    }

    private static DefaultHttpContext Context(string template, string path, string? key, string body = "{}", Guid? user = null)
    {
        var context = new DefaultHttpContext();
        context.Request.Method = "POST";
        context.Request.Path = path;
        context.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(body));
        if (key is not null)
            context.Request.Headers[IdempotencyMiddleware.HeaderName] = key;
        context.Response.Body = new MemoryStream();
        context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", (user ?? User).ToString())], "test"));
        context.SetEndpoint(new RouteEndpoint(_ => Task.CompletedTask, RoutePatternFactory.Parse(template), 0, EndpointMetadataCollection.Empty, template));
        return context;
    }

    private static string Read(HttpContext context)
    {
        context.Response.Body.Position = 0;
        return new StreamReader(context.Response.Body).ReadToEnd();
    }

    private static IdempotencyMiddleware Middleware(Func<HttpContext, Task> next) =>
        new(ctx => next(ctx), NullLogger<IdempotencyMiddleware>.Instance);

    [Fact]
    public async Task Calls_without_the_header_or_on_unmarked_routes_pass_through()
    {
        var calls = 0;
        var mw = Middleware(_ => { calls++; return Task.CompletedTask; });

        await mw.InvokeAsync(Context(StartTemplate, "/api/Workflows/1/start/json", key: null), Catalog(), new StaticTenantProvider(Tenant), new Tenancy(null));
        await mw.InvokeAsync(
            Context("api/Workflows/{workflowId:guid}/instances/{instanceId:guid}/comments", "/api/Workflows/1/instances/2/comments", "k1"),
            Catalog(), new StaticTenantProvider(Tenant), new Tenancy(null));

        Assert.Equal(2, calls);
    }

    [Fact]
    public async Task A_bad_key_is_refused_before_the_route_runs()
    {
        var calls = 0;
        var mw = Middleware(_ => { calls++; return Task.CompletedTask; });
        var context = Context(StartTemplate, "/api/Workflows/1/start/json", "has spaces");

        await mw.InvokeAsync(context, Catalog(), new StaticTenantProvider(Tenant), new Tenancy("Host=unused"));

        Assert.Equal(0, calls);
        Assert.Equal(400, context.Response.StatusCode);
        Assert.Contains("\"invalid\"", Read(context));
    }

    [Fact]
    public async Task Without_an_organization_database_the_route_answers_itself()
    {
        var calls = 0;
        var mw = Middleware(_ => { calls++; return Task.CompletedTask; });
        await mw.InvokeAsync(Context(StartTemplate, "/api/Workflows/1/start/json", "k1"), Catalog(), new StaticTenantProvider(Tenant), new Tenancy(null));
        Assert.Equal(1, calls);
    }

    [Fact]
    public async Task Request_hash_covers_query_and_body_and_leaves_the_body_readable()
    {
        var a = Context(StartTemplate, "/x", "k", body: "{\"a\":1}");
        var b = Context(StartTemplate, "/x", "k", body: "{\"a\":2}");
        var hashA = await IdempotencyMiddleware.RequestHashAsync(a.Request, CancellationToken.None);
        Assert.NotEqual(hashA, await IdempotencyMiddleware.RequestHashAsync(b.Request, CancellationToken.None));
        Assert.Equal("{\"a\":1}", await new StreamReader(a.Request.Body).ReadToEndAsync());
    }

    [Fact]
    public void Route_catalogue_reads_the_idempotency_mark()
    {
        var json = """
            { "version": 1, "routes": [
              { "method": "POST", "route": "/api/Workflows/{id}/start/json", "safety": "live", "toolset": "requests", "tools": ["request_start"], "idempotency": "required" },
              { "method": "GET", "route": "/api/Workflows", "safety": "read", "toolset": "requests", "tools": ["workflows_list"] } ] }
            """;
        var catalog = McpRouteCatalog.Parse(new MemoryStream(Encoding.UTF8.GetBytes(json)));
        Assert.True(catalog.Find("POST", "api/Workflows/{id:guid}/start/json")!.IdempotencyRequired);
        Assert.False(catalog.Find("GET", "/api/Workflows")!.IdempotencyRequired);
    }

    [Fact]
    public void Embedded_catalogue_marks_the_request_writes()
    {
        var catalog = McpRouteCatalog.LoadEmbedded();
        Assert.True(catalog.Find("POST", "api/Workflows/{id:guid}/start/json")!.IdempotencyRequired);
        Assert.True(catalog.Find("POST", "api/Workflows/instances/{instanceId:guid}/move-next")!.IdempotencyRequired);
        Assert.True(catalog.Find("POST", "api/Workflows/instances/bulk-move-next")!.IdempotencyRequired);
        // F7: the old step endpoints are not offered to keys.
        Assert.Null(catalog.Find("POST", "api/Workflows/instances/{instanceId:guid}/actions"));
        Assert.Null(catalog.Find("POST", "api/Workflows/instances/bulk-actions"));
    }

    [Fact]
    public void Via_comes_from_the_key_middleware_items()
    {
        var browser = new DefaultHttpContext();
        Assert.Null(RequestVia.From(browser));

        var mcp = new DefaultHttpContext();
        mcp.Items[McpCallContext.ItemKey] = new McpCallContext("claude-code", "…a1b2", "mcp", new McpRoute(), "request_act");
        var via = RequestVia.From(mcp)!;
        Assert.Equal(("mcp", "claude-code", "…a1b2", "request_act"), (via.Via, via.Client, via.KeyHint, via.Tool));
    }

    // ------------------------------------------------------------------------------------------------ with Postgres

    /// <summary>A scratch database and its own organization id (the schema is applied once per organization per process).</summary>
    private static async Task<(string Conn, StaticTenantProvider Org)> ScratchAsync()
    {
        var conn = await ScratchDatabaseAsync();
        return (conn, new StaticTenantProvider(Guid.NewGuid()));
    }

    private static async Task<string> ScratchDatabaseAsync()
    {
        var db = "s8b_idem_" + Guid.NewGuid().ToString("N")[..12];
        await using var admin = new NpgsqlConnection(Admin);
        await admin.OpenAsync();
        await using var cmd = new NpgsqlCommand($"CREATE DATABASE \"{db}\"", admin);
        await cmd.ExecuteNonQueryAsync();
        return new NpgsqlConnectionStringBuilder(Admin!) { Database = db }.ConnectionString;
    }

    [Fact]
    public async Task A_retry_gets_the_first_answer_and_runs_nothing_twice()
    {
        if (Admin is null)
            return;
        var (conn, org) = await ScratchAsync();
        var calls = 0;
        var mw = Middleware(async ctx =>
        {
            calls++;
            ctx.Response.StatusCode = 201;
            ctx.Response.ContentType = "application/json";
            await ctx.Response.WriteAsync($"{{\"instanceId\":\"{calls}\"}}");
        });

        var first = Context(StartTemplate, "/api/Workflows/a/start/json", "key-1", "{\"x\":1}");
        await mw.InvokeAsync(first, Catalog(), org, new Tenancy(conn));
        var retry = Context(StartTemplate, "/api/Workflows/a/start/json", "key-1", "{\"x\":1}");
        await mw.InvokeAsync(retry, Catalog(), org, new Tenancy(conn));

        Assert.Equal(1, calls);
        Assert.Equal(201, retry.Response.StatusCode);
        Assert.Equal(Read(first), Read(retry));
        Assert.Equal("true", retry.Response.Headers[IdempotencyMiddleware.ReplayedHeader].ToString());

        // Another person, another path or another key runs again.
        await mw.InvokeAsync(Context(StartTemplate, "/api/Workflows/a/start/json", "key-1", "{\"x\":1}", user: Guid.NewGuid()), Catalog(), org, new Tenancy(conn));
        await mw.InvokeAsync(Context(StartTemplate, "/api/Workflows/b/start/json", "key-1", "{\"x\":1}"), Catalog(), org, new Tenancy(conn));
        await mw.InvokeAsync(Context(StartTemplate, "/api/Workflows/a/start/json", "key-2", "{\"x\":1}"), Catalog(), org, new Tenancy(conn));
        Assert.Equal(4, calls);
    }

    [Fact]
    public async Task Same_key_with_another_body_is_refused()
    {
        if (Admin is null)
            return;
        var (conn, org) = await ScratchAsync();
        var mw = Middleware(ctx => { ctx.Response.StatusCode = 200; return Task.CompletedTask; });
        await mw.InvokeAsync(Context(StartTemplate, "/api/Workflows/a/start/json", "key-1", "{\"x\":1}"), Catalog(), org, new Tenancy(conn));

        var other = Context(StartTemplate, "/api/Workflows/a/start/json", "key-1", "{\"x\":2}");
        await mw.InvokeAsync(other, Catalog(), org, new Tenancy(conn));
        Assert.Equal(422, other.Response.StatusCode);
        Assert.Contains("idempotency_key_reused", Read(other));
    }

    [Fact]
    public async Task A_failed_call_keeps_nothing_so_it_can_be_tried_again()
    {
        if (Admin is null)
            return;
        var (conn, org) = await ScratchAsync();
        var calls = 0;
        var mw = Middleware(ctx => { calls++; ctx.Response.StatusCode = calls == 1 ? 500 : 201; return Task.CompletedTask; });

        await mw.InvokeAsync(Context(StartTemplate, "/api/Workflows/a/start/json", "key-1"), Catalog(), org, new Tenancy(conn));
        var again = Context(StartTemplate, "/api/Workflows/a/start/json", "key-1");
        await mw.InvokeAsync(again, Catalog(), org, new Tenancy(conn));

        Assert.Equal(2, calls);
        Assert.Equal(201, again.Response.StatusCode);
    }

    [Fact]
    public async Task A_second_call_while_the_first_runs_is_told_to_wait()
    {
        if (Admin is null)
            return;
        var (conn, org) = await ScratchAsync();
        var release = new TaskCompletionSource();
        var entered = new TaskCompletionSource();
        var mw = Middleware(async ctx => { entered.TrySetResult(); await release.Task; ctx.Response.StatusCode = 200; });

        var running = mw.InvokeAsync(Context(StartTemplate, "/api/Workflows/a/start/json", "key-1"), Catalog(), org, new Tenancy(conn));
        await Task.WhenAny(entered.Task, running).WaitAsync(TimeSpan.FromSeconds(30));
        Assert.True(entered.Task.IsCompleted, "the first call did not start");
        var second = Context(StartTemplate, "/api/Workflows/a/start/json", "key-1");
        await mw.InvokeAsync(second, Catalog(), org, new Tenancy(conn));
        release.SetResult();
        await running;

        Assert.Equal(409, second.Response.StatusCode);
        Assert.Contains("idempotency_in_progress", Read(second));
    }

    [Fact]
    public async Task Request_api_tables_script_applies_twice()
    {
        if (Admin is null)
            return;
        var conn = await ScratchDatabaseAsync();
        var sql = TenantScript.Load(TenantScript.RequestApiTables);
        await using var c = new NpgsqlConnection(conn);
        await c.OpenAsync();
        for (var i = 0; i < 2; i++)
        {
            await using var cmd = new NpgsqlCommand(sql, c);
            await cmd.ExecuteNonQueryAsync();
        }
        await using var check = new NpgsqlCommand("SELECT to_regclass('mcp.request_via') IS NOT NULL AND to_regclass('mcp.idempotency') IS NOT NULL", c);
        Assert.True((bool)(await check.ExecuteScalarAsync())!);
    }
}
