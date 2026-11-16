using System.Text.Json.Nodes;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Api.Services;

/// <summary>One number series an agent bundle uses (from the bundle registry of the agents service).</summary>
public sealed record AgentSeriesWanted(string Name, string Format, string Reset);

/// <summary>Staff console: configure the number series of an agent bundle in ANOTHER customer's workflow database. Dry run by default.</summary>
public interface IAgentSeriesSetup
{
    /// <param name="highestOverride">The highest number already issued, when the operator knows it; replaces the scan of the tickets.</param>
    Task<JsonObject> RunAsync(Guid tenantId, AgentSeriesWanted wanted, bool apply, long? highestOverride, CancellationToken cancellationToken);
}

/// <summary>
/// Rules: a series that exists is never changed (its state is reported, an older format is called out); a missing one starts at the highest number
/// already used on the tenant's tickets plus one (or the operator's number), with the bundle's format. Nothing is written on a dry run.
/// </summary>
public sealed class AgentSeriesSetup : IAgentSeriesSetup
{
    private sealed class FixedTenant(Guid id, string connectionString) : ITenantContext
    {
        public Guid? TenantId => id;
        public string? ConnectionString => connectionString;
    }

    private readonly ITenantConnectionStringResolver _resolver;
    private readonly Func<string, string, CancellationToken, Task<long?>> _findHighest;

    public AgentSeriesSetup(ITenantConnectionStringResolver resolver)
        : this(resolver, (cs, name, ct) => AgentSeriesHighestNumber.FindAsync(cs, name, ct))
    {
    }

    public AgentSeriesSetup(ITenantConnectionStringResolver resolver, Func<string, string, CancellationToken, Task<long?>> findHighest)
    {
        _resolver = resolver;
        _findHighest = findHighest;
    }

    public async Task<JsonObject> RunAsync(Guid tenantId, AgentSeriesWanted wanted, bool apply, long? highestOverride, CancellationToken cancellationToken)
    {
        var result = new JsonObject { ["name"] = wanted.Name, ["format"] = wanted.Format };
        var cs = await _resolver.GetConnectionStringAsync(tenantId, cancellationToken);
        if (string.IsNullOrWhiteSpace(cs))
        {
            result["state"] = "tenant_database_unavailable";
            result["note"] = "The customer's database could not be found.";
            return result;
        }

        var series = new AgentNumberSeries(new FixedTenant(tenantId, cs));
        var existing = await series.InspectAsync(wanted.Name, cancellationToken);
        if (existing is not null)
        {
            result["state"] = "exists";
            result["actual_format"] = existing.Format;
            result["start_at"] = existing.StartAt;
            result["last_number"] = existing.LastNumber;
            result["action"] = "none";
            if (!string.Equals(existing.Format, wanted.Format, StringComparison.Ordinal))
                result["note"] = $"The series already exists with the format {existing.Format} (not {wanted.Format}). Left as it is; changing it needs its own explicit step.";
            return result;
        }

        long? highest = highestOverride;
        if (highest is null)
            highest = await _findHighest(cs, wanted.Name, cancellationToken);
        result["highest_found"] = highest;
        result["highest_source"] = highestOverride is not null ? "entered" : "tickets";
        var start = (highest ?? 0) + 1;
        result["start_at"] = start;
        if (highest is null)
            result["note"] = $"No {wanted.Name} numbers were found on the customer's tickets: the series starts at 1. Enter the highest number already used to start after it.";

        if (!apply)
        {
            result["state"] = "missing";
            result["action"] = "would_create";
            return result;
        }

        var created = await series.CreateIfMissingAsync(wanted.Name, new AgentNumberSeriesConfig(wanted.Format, start, wanted.Reset), cancellationToken);
        result["state"] = "exists";
        result["action"] = created ? "created" : "none";
        return result;
    }
}
