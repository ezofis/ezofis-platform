using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Staff bundle install: read the state of a series, create it only when missing, find the highest number already used on tickets.</summary>
public sealed class AgentSeriesBundleTests
{
    private sealed class Tenant(string cs) : ITenantContext
    {
        public Guid? TenantId => Guid.Empty;
        public string? ConnectionString => cs;
    }

    private static string Cs() => Environment.GetEnvironmentVariable(PostgresFactAttribute.Variable)!;
    private static AgentNumberSeries Series() => new(new Tenant(Cs()));
    private static string Unique(string prefix) => $"{prefix}{Guid.NewGuid():N}"[..14].ToUpperInvariant();

    [PostgresFact]
    public async Task Inspect_is_null_for_a_missing_series_and_creating_it_does_not_overwrite_an_existing_one()
    {
        var name = Unique("S");
        var s = Series();
        Assert.Null(await s.InspectAsync(name));

        Assert.True(await s.CreateIfMissingAsync(name, new AgentNumberSeriesConfig("{name}-{n:000000}", 261084)));
        var state = await s.InspectAsync(name);
        Assert.Equal(new AgentNumberSeriesState("{name}-{n:000000}", 261084, "none", null), state);

        // a second call, even with another format and start, changes nothing
        Assert.False(await s.CreateIfMissingAsync(name, new AgentNumberSeriesConfig("{name}-{n:0000}", 5)));
        Assert.Equal(state, await s.InspectAsync(name));
        Assert.Equal($"{name}-261084", await s.AllocateAsync(name, "run-1", "f"));
        Assert.Equal(261084, (await s.InspectAsync(name))!.LastNumber);
    }

    [PostgresFact]
    public async Task A_series_with_the_older_four_digit_format_is_reported_as_it_is()
    {
        var name = Unique("O");
        var s = Series();
        await s.ConfigureAsync(name, new AgentNumberSeriesConfig("{name}-{n:0000}", 1));
        Assert.False(await s.CreateIfMissingAsync(name, new AgentNumberSeriesConfig("{name}-{n:000000}", 99)));
        Assert.Equal("{name}-{n:0000}", (await s.InspectAsync(name))!.Format);
    }

    [PostgresFact]
    public async Task The_highest_number_is_found_on_tickets_in_every_state_and_other_text_is_ignored()
    {
        var name = Unique("E");
        var suffix = Guid.NewGuid().ToString("N")[..8];
        await using var connection = new NpgsqlConnection(Cs());
        await connection.OpenAsync();
        async Task Exec(string sql)
        {
            await using var cmd = new NpgsqlCommand(sql, connection);
            await cmd.ExecuteNonQueryAsync();
        }

        await Exec($"CREATE SCHEMA IF NOT EXISTS workflow; CREATE TABLE workflow.inbox_{suffix} (id serial, form_data text); CREATE TABLE workflow.completed_{suffix} (id serial, form_data text);");
        await Exec($"INSERT INTO workflow.inbox_{suffix} (form_data) VALUES ('{{\"a\":\"{name}-261058\"}}'), ('{{\"a\":\"x{name}-999999\"}}'), (NULL), ('{{\"a\":\"{name}-12\"}}');");
        await Exec($"INSERT INTO workflow.completed_{suffix} (form_data) VALUES ('Quote {name}-261083 and {name}-261070 for {name}-1234567890123456');");
        try
        {
            Assert.Equal(261083, await AgentSeriesHighestNumber.FindAsync(Cs(), name));
            Assert.Null(await AgentSeriesHighestNumber.FindAsync(Cs(), Unique("N")));
        }
        finally
        {
            await Exec($"DROP TABLE workflow.inbox_{suffix}; DROP TABLE workflow.completed_{suffix};");
        }
    }

    [Theory]
    [InlineData("EST'; DROP TABLE x;--")]
    [InlineData("a b")]
    [InlineData("")]
    public async Task An_unsafe_series_name_is_refused_before_any_query(string name) =>
        await Assert.ThrowsAsync<ArgumentException>(() => AgentSeriesHighestNumber.FindAsync("Host=unused", name));
}
