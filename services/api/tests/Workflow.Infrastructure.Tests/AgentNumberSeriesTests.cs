using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Runs only when AGENT_TEST_PG holds a connection string to a scratch PostgreSQL (the Docker run sets it); otherwise reported as skipped.</summary>
public sealed class PostgresFactAttribute : FactAttribute
{
    public const string Variable = "AGENT_TEST_PG";
    public PostgresFactAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable(Variable)))
            Skip = $"Set {Variable} to a scratch PostgreSQL connection string to run this test.";
    }
}

/// <summary>Agent Builder P2-C: named number series.</summary>
public sealed class AgentNumberSeriesTests
{
    private sealed class Tenant(string cs) : ITenantContext
    {
        public Guid? TenantId => Guid.Empty;
        public string? ConnectionString => cs;
    }

    private static string Cs() => Environment.GetEnvironmentVariable(PostgresFactAttribute.Variable)!;
    private static AgentNumberSeries Series(Func<DateTime>? now = null) => new(new Tenant(Cs()), now ?? (() => new DateTime(2026, 11, 14, 0, 0, 0, DateTimeKind.Utc)));
    private static string Unique(string prefix) => $"{prefix}-{Guid.NewGuid():N}"[..24];

    // ---- pure ----

    [Theory]
    [InlineData("{name}-{n:0000}", "EST", 7, "EST-0007")]
    [InlineData("{n}", "EST", 7, "7")]
    [InlineData("Q{yy}{mm}-{n:000}", "EST", 42, "Q2611-042")]
    [InlineData("{yyyy}/{n:00}", "EST", 123, "2026/123")]
    [InlineData("no tokens", "EST", 1, "no tokens")]
    public void Format_tokens_render(string format, string name, long n, string expected) =>
        Assert.Equal(expected, AgentNumberSeries.Render(format, name, n, new DateTime(2026, 11, 14, 0, 0, 0, DateTimeKind.Utc)));

    [Fact]
    public void Reset_keys_change_with_the_period()
    {
        var a = new DateTime(2026, 11, 14, 0, 0, 0, DateTimeKind.Utc);
        var b = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc);
        var c = new DateTime(2027, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        Assert.Equal(AgentNumberSeries.ResetKey("none", a), AgentNumberSeries.ResetKey("none", c));
        Assert.NotEqual(AgentNumberSeries.ResetKey("monthly", a), AgentNumberSeries.ResetKey("monthly", b));
        Assert.Equal(AgentNumberSeries.ResetKey("yearly", a), AgentNumberSeries.ResetKey("yearly", b));
        Assert.NotEqual(AgentNumberSeries.ResetKey("yearly", a), AgentNumberSeries.ResetKey("yearly", c));
    }

    [Fact]
    public async Task Blank_arguments_are_rejected()
    {
        var s = new AgentNumberSeries(new Tenant("unused"));
        await Assert.ThrowsAsync<ArgumentException>(() => s.AllocateAsync("", "r", "f"));
        await Assert.ThrowsAsync<ArgumentException>(() => s.AllocateAsync("s", " ", "f"));
        await Assert.ThrowsAsync<ArgumentException>(() => s.AllocateAsync("s", "r", ""));
    }

    // ---- database ----

    [PostgresFact]
    public async Task Numbers_are_sequential_from_the_start_value_and_formatted()
    {
        var name = Unique("seq");
        var s = Series();
        await s.ConfigureAsync(name, new AgentNumberSeriesConfig("EZQ-{n:0000}", StartAt: 100));
        Assert.Equal("EZQ-0100", await s.AllocateAsync(name, "run-a", "estimate"));
        Assert.Equal("EZQ-0101", await s.AllocateAsync(name, "run-b", "estimate"));
        Assert.Equal("EZQ-0102", await s.AllocateAsync(name, "run-c", "estimate"));
    }

    [PostgresFact]
    public async Task A_series_that_was_never_configured_uses_the_default_format()
    {
        var name = Unique("dflt");
        Assert.Equal($"{name}-0001", await Series().AllocateAsync(name, "run-1", "n"));
    }

    [PostgresFact]
    public async Task Retry_of_the_same_run_and_field_returns_the_same_number()
    {
        var name = Unique("retry");
        var s = Series();
        var first = await s.AllocateAsync(name, "run-1", "estimate");
        var again = await s.AllocateAsync(name, "run-1", "estimate");
        var other = await s.AllocateAsync(name, "run-2", "estimate");
        var otherField = await s.AllocateAsync(name, "run-1", "po");
        Assert.Equal(first, again);
        Assert.NotEqual(first, other);
        Assert.NotEqual(first, otherField);
        Assert.NotEqual(other, otherField);
    }

    [PostgresFact]
    public async Task Variants_share_the_base_number_and_take_no_new_one()
    {
        var name = Unique("var");
        var s = Series();
        await s.ConfigureAsync(name, new AgentNumberSeriesConfig("EZQ-{n:000}", StartAt: 1));
        var q1 = await s.AllocateAsync(name, "run-1", "estimate");
        var q2 = await s.AllocateAsync(name, "run-1", "estimate", "Q2");
        var q3 = await s.AllocateAsync(name, "run-1", "estimate", "Q3");
        var next = await s.AllocateAsync(name, "run-2", "estimate");
        Assert.Equal(("EZQ-001", "EZQ-001-Q2", "EZQ-001-Q3", "EZQ-002"), (q1, q2, q3, next));

        // A variant requested first still takes the one base number.
        var fresh = await s.AllocateAsync(name, "run-3", "estimate", "Q2");
        Assert.Equal("EZQ-003-Q2", fresh);
        Assert.Equal("EZQ-003", await s.AllocateAsync(name, "run-3", "estimate"));
    }

    [PostgresFact]
    public async Task Series_are_independent()
    {
        var a = Unique("ind-a");
        var b = Unique("ind-b");
        var s = Series();
        await s.ConfigureAsync(a, new AgentNumberSeriesConfig("{n}", 1));
        await s.ConfigureAsync(b, new AgentNumberSeriesConfig("{n}", 500));
        Assert.Equal("1", await s.AllocateAsync(a, "r1", "f"));
        Assert.Equal("500", await s.AllocateAsync(b, "r1", "f"));
        Assert.Equal("2", await s.AllocateAsync(a, "r2", "f"));
    }

    [PostgresFact]
    public async Task Yearly_reset_restarts_at_the_start_value()
    {
        var name = Unique("yr");
        var now = new DateTime(2026, 12, 31, 0, 0, 0, DateTimeKind.Utc);
        var s = Series(() => now);
        await s.ConfigureAsync(name, new AgentNumberSeriesConfig("{yyyy}-{n:00}", 1, AgentSeriesReset.Yearly));
        Assert.Equal("2026-01", await s.AllocateAsync(name, "r1", "f"));
        Assert.Equal("2026-02", await s.AllocateAsync(name, "r2", "f"));
        now = new DateTime(2027, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        Assert.Equal("2027-01", await s.AllocateAsync(name, "r3", "f"));
        Assert.Equal("2027-02", await s.AllocateAsync(name, "r4", "f"));
    }

    [PostgresFact]
    public async Task Concurrent_allocation_never_hands_out_a_number_twice()
    {
        var name = Unique("conc");
        var s = Series();
        await s.ConfigureAsync(name, new AgentNumberSeriesConfig("{n}", 1));

        const int runs = 40;
        // 3 workers race for each run (retries of the same run) and the runs race one another.
        var tasks = Enumerable.Range(0, runs).SelectMany(i => Enumerable.Range(0, 3)
            .Select(_ => Task.Run(() => Series().AllocateAsync(name, $"run-{i}", "estimate")))).ToArray();
        var results = await Task.WhenAll(tasks);

        var perRun = results.Select((n, idx) => (Run: idx / 3, Number: n)).GroupBy(x => x.Run).ToList();
        Assert.All(perRun, g => Assert.Single(g.Select(x => x.Number).Distinct()));   // a retry returns the same number
        var distinct = perRun.Select(g => g.First().Number).ToList();
        Assert.Equal(runs, distinct.Distinct().Count());                              // no duplicates across runs
        Assert.Equal(Enumerable.Range(1, runs).Select(i => i.ToString()).OrderBy(x => x), distinct.OrderBy(x => x)); // and no gaps
    }

    [PostgresFact]
    public async Task First_use_from_many_connections_creates_the_tables_without_error()
    {
        // A fresh database name forces the ensure path; the Tenant connection string is the same server, new pool.
        var name = Unique("ddl");
        var results = await Task.WhenAll(Enumerable.Range(0, 8).Select(i => Task.Run(() => Series().AllocateAsync(name, $"r{i}", "f"))));
        Assert.Equal(8, results.Distinct().Count());
        await using var c = new NpgsqlConnection(Cs());
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand("SELECT count(*) FROM workflow.agent_number_allocations WHERE series_name = @N", c);
        cmd.Parameters.AddWithValue("@N", name);
        Assert.Equal(8L, await cmd.ExecuteScalarAsync());
    }
}
