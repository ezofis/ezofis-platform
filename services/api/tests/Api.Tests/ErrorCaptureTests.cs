using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SaaSApp.Api.ErrorCapture;
using SaaSApp.Api.Middleware;
using SaaSApp.Logging;

namespace SaaSApp.Api.Tests;

public sealed class ErrorCaptureTests
{
    private const string Secret = "Jane Doe jane@example.com invoice 4711";

    private static ErrorCaptureOptions Options(string? env = "nonprod") => new() { Key = "phc_test", Env = env, Release = "abc1234" };

    private sealed class FakeReporter : IErrorReporter
    {
        public bool Enabled { get; init; } = true;
        public List<IReadOnlyDictionary<string, object?>> Events { get; } = new();
        public void Report(IReadOnlyDictionary<string, object?> properties) => Events.Add(properties);
    }

    private sealed class FakeEnv : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Production";
        public string ApplicationName { get; set; } = "test";
        public string ContentRootPath { get; set; } = "/";
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }

    private static ExceptionCaptureMiddleware Make(RequestDelegate next, FakeReporter reporter, bool detailed = false, string env = "Production")
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Diagnostics:ShowDetailedErrors"] = detailed.ToString() })
            .Build();
        return new ExceptionCaptureMiddleware(next, reporter, Microsoft.Extensions.Options.Options.Create(Options()), config,
            new FakeEnv { EnvironmentName = env }, NullLogger<ExceptionCaptureMiddleware>.Instance);
    }

    private static DefaultHttpContext Ctx(string path = "/api/forms/12345/submit")
    {
        var ctx = new DefaultHttpContext();
        ctx.Request.Path = path;
        ctx.Request.Method = "POST";
        ctx.Items[CorrelationIdMiddleware.CorrelationIdItemKey] = "corr-1";
        ctx.Response.Body = new MemoryStream();
        return ctx;
    }

    private static string Body(HttpContext ctx)
    {
        ctx.Response.Body.Position = 0;
        return new StreamReader(ctx.Response.Body, Encoding.UTF8).ReadToEnd();
    }

    [Fact]
    public void Event_never_contains_the_message_or_ids()
    {
        Exception ex;
        try { throw new InvalidOperationException(Secret); } catch (Exception e) { ex = e; }

        var props = ErrorEventBuilder.Build(ex, "api/forms/{id}/submit", "/api/forms/12345/submit", "POST", 500, "corr-1",
            "tenant-acme", "user@example.com", Options());
        var json = JsonSerializer.Serialize(props);

        Assert.DoesNotContain("Jane", json);
        Assert.DoesNotContain("jane@example.com", json);
        Assert.DoesNotContain("4711", json);
        Assert.DoesNotContain("user@example.com", json);
        Assert.DoesNotContain("tenant-acme", json);
        Assert.Equal("api", props["source"]);
        Assert.Equal("nonprod", props["env"]);
        Assert.Equal("InvalidOperationException", props["error_type"]);
        Assert.Equal("/api/forms/{id}/submit", props["error_route"]);
        Assert.Equal("corr-1", props["correlation_id"]);
        Assert.Contains("Event_never_contains_the_message_or_ids", (string)props["error_frame"]!);
    }

    [Fact]
    public void Event_names_the_database_code_of_a_wrapped_error_but_not_its_message()
    {
        var db = new Npgsql.PostgresException("column does not exist " + Secret, "ERROR", "ERROR", "42703");
        var props = ErrorEventBuilder.Build(new InvalidOperationException("outer " + Secret, db), "api/x", null, "GET", 500,
            "corr-1", null, null, Options());

        Assert.Equal("42703", props["error_db_code"]);
        Assert.DoesNotContain("Jane", JsonSerializer.Serialize(props));
    }

    [Fact]
    public void Event_names_where_it_was_thrown_even_in_framework_code()
    {
        Exception ex;
        try { _ = new List<int>().First(); throw new Xunit.Sdk.XunitException("expected a throw"); } catch (InvalidOperationException e) { ex = e; }

        var props = ErrorEventBuilder.Build(ex, "api/x", null, "GET", 500, "corr-1", null, null, Options());

        Assert.StartsWith("System.Linq.", (string)props["error_origin"]!);
        Assert.Contains(nameof(Event_names_where_it_was_thrown_even_in_framework_code), (string)props["error_frame"]!);
        Assert.Null(props["error_db_code"]);
    }

    [Fact]
    public void Route_without_a_template_replaces_ids_and_drops_the_query()
    {
        Assert.Equal("/api/forms/:id/x", ErrorEventBuilder.RouteOf(null, "/api/forms/12345/x?name=Jane#top"));
        Assert.Equal("/api/f/:id", ErrorEventBuilder.RouteOf(null, "/api/f/3b1f0c52-91d0-4c7a-8e9a-0a1b2c3d4e5f"));
        Assert.Equal("/unmatched", ErrorEventBuilder.RouteOf(null, null));
        Assert.Equal("/api/users/{id}", ErrorEventBuilder.RouteOf("api/users/{id}", "/ignored"));
    }

    [Fact]
    public void Opaque_keeps_guids_and_hashes_everything_else()
    {
        var guid = Guid.NewGuid().ToString();
        Assert.Equal(guid, ErrorEventBuilder.Opaque(guid));
        var hashed = ErrorEventBuilder.Opaque("jane@example.com");
        Assert.Equal(12, hashed!.Length);
        Assert.Equal(hashed, ErrorEventBuilder.Opaque("jane@example.com"));
        Assert.Null(ErrorEventBuilder.Opaque(null));
        Assert.Null(ErrorEventBuilder.Opaque(" "));
    }

    [Fact]
    public async Task Unhandled_error_returns_a_generic_body_and_reports_once()
    {
        var reporter = new FakeReporter();
        var ctx = Ctx();
        await Make(_ => throw new InvalidOperationException(Secret), reporter).InvokeAsync(ctx);

        Assert.Equal(500, ctx.Response.StatusCode);
        var body = Body(ctx);
        Assert.DoesNotContain("Jane", body);
        using var doc = JsonDocument.Parse(body);
        Assert.Equal("Something went wrong", doc.RootElement.GetProperty("error").GetString());
        Assert.Equal("API-002", doc.RootElement.GetProperty("code").GetString());
        Assert.Equal("corr-1", doc.RootElement.GetProperty("correlationId").GetString());
        Assert.Single(reporter.Events);
        Assert.Equal("/api/forms/:id/submit", reporter.Events[0]["error_route"]);
    }

    [Theory]
    [InlineData("53300")]
    [InlineData("57P03")]
    public async Task Full_database_returns_503_with_retry_after_and_db001(string sqlState)
    {
        var reporter = new FakeReporter();
        var ctx = Ctx("/api/notifications");
        var full = new Npgsql.PostgresException("remaining connection slots are reserved " + Secret, "FATAL", "FATAL", sqlState);
        await Make(_ => throw full, reporter).InvokeAsync(ctx);

        Assert.Equal(503, ctx.Response.StatusCode);
        Assert.Equal("5", ctx.Response.Headers.RetryAfter.ToString());
        var body = Body(ctx);
        Assert.DoesNotContain("Jane", body);
        Assert.DoesNotContain("connection slots", body);
        using var doc = JsonDocument.Parse(body);
        Assert.Equal("DB-001", doc.RootElement.GetProperty("code").GetString());
        Assert.Equal("corr-1", doc.RootElement.GetProperty("correlationId").GetString());
        var ev = Assert.Single(reporter.Events);
        Assert.Equal("DatabaseConnectionsFull", ev["error_type"]);
        Assert.Equal(503, ev["error_status"]);
    }

    [Fact]
    public async Task Exhausted_pool_inside_another_exception_is_also_503()
    {
        var reporter = new FakeReporter();
        var ctx = Ctx();
        var inner = new InvalidOperationException("The connection pool has been exhausted, either raise 'Max Pool Size'");
        await Make(_ => throw new Exception("outer", inner), reporter).InvokeAsync(ctx);

        Assert.Equal(503, ctx.Response.StatusCode);
        Assert.Equal("DatabaseConnectionsFull", reporter.Events[0]["error_type"]);
    }

    [Fact]
    public async Task Other_database_errors_stay_500_and_api002()
    {
        var reporter = new FakeReporter();
        var ctx = Ctx();
        var bug = new Npgsql.PostgresException("column does not exist", "ERROR", "ERROR", "42703");
        await Make(_ => throw bug, reporter).InvokeAsync(ctx);

        Assert.Equal(500, ctx.Response.StatusCode);
        Assert.False(ctx.Response.Headers.ContainsKey("Retry-After"));
        using var doc = JsonDocument.Parse(Body(ctx));
        Assert.Equal("API-002", doc.RootElement.GetProperty("code").GetString());
        Assert.Equal("PostgresException", reporter.Events[0]["error_type"]);
        Assert.Equal(500, reporter.Events[0]["error_status"]);
    }

    [Fact]
    public async Task Still_answers_when_error_reporting_is_off()
    {
        var reporter = new FakeReporter { Enabled = false };
        var ctx = Ctx();
        await Make(_ => throw new InvalidOperationException(Secret), reporter).InvokeAsync(ctx);
        Assert.Equal(500, ctx.Response.StatusCode);
        Assert.Empty(reporter.Events);
    }

    [Fact]
    public async Task A_cancelled_request_is_not_an_error()
    {
        var reporter = new FakeReporter();
        var ctx = Ctx();
        using var cts = new CancellationTokenSource();
        ctx.RequestAborted = cts.Token;
        cts.Cancel();
        await Assert.ThrowsAsync<OperationCanceledException>(() =>
            Make(_ => throw new OperationCanceledException(cts.Token), reporter).InvokeAsync(ctx));
        Assert.Empty(reporter.Events);
    }

    [Fact]
    public async Task Framework_bad_requests_pass_through_untouched()
    {
        var reporter = new FakeReporter();
        await Assert.ThrowsAsync<BadHttpRequestException>(() =>
            Make(_ => throw new BadHttpRequestException("bad"), reporter).InvokeAsync(Ctx()));
        Assert.Empty(reporter.Events);
    }

    [Fact]
    public async Task Normal_requests_are_not_touched()
    {
        var reporter = new FakeReporter();
        var ctx = Ctx();
        await Make(c => { c.Response.StatusCode = 400; return Task.CompletedTask; }, reporter).InvokeAsync(ctx);
        Assert.Equal(400, ctx.Response.StatusCode);
        Assert.Empty(reporter.Events);
    }

    [Fact]
    public async Task Developer_error_pages_still_get_the_exception()
    {
        var reporter = new FakeReporter();
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Make(_ => throw new InvalidOperationException("x"), reporter, detailed: true).InvokeAsync(Ctx()));
        Assert.Single(reporter.Events); // still reported
    }

    [Fact]
    public void Options_are_enabled_only_with_a_key_and_an_env()
    {
        Assert.True(Options().Enabled);
        Assert.False(Options(env: null).Enabled);
        Assert.False(new ErrorCaptureOptions { Env = "prod" }.Enabled);
    }
}
