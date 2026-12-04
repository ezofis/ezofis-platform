using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Services;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// Agent releases (contracts/agent-builder/releases-api.md): EZOFIS builds and tests an agent in its own tenant
/// (<see cref="AgentBuilderOptions.ReleaseSourceTenantId"/>), and a release copies one version of it, published, into every client tenant
/// that has Agent Builder. A new tenant gets the current releases at signup. The agents service does the copying per tenant; this service
/// picks the tenants, one at a time, and collects the answers. The agent's definition never passes through here.
/// </summary>
public interface IAgentReleaseService
{
    /// <summary>The release source tenant, or null when none is configured (releases are off).</summary>
    Guid? SourceTenantId { get; }

    /// <summary>What the source tenant has released: <c>[{source_slug, target_slug, name, version, released_at, released_by}]</c>.</summary>
    Task<JsonNode?> CurrentAsync(CancellationToken cancellationToken);

    /// <summary>Release (or, with a version, roll back) one agent to the client tenants. A dry run unless <c>Apply</c>.</summary>
    Task<AgentReleaseRun> RunAsync(AgentReleaseRequest request, string releasedBy, CancellationToken cancellationToken);

    /// <summary>For each client tenant: its released agents and the release each came from.</summary>
    Task<IReadOnlyList<AgentReleaseTenantStatus>> StatusAsync(CancellationToken cancellationToken);

    /// <summary>
    /// Every active tenant by name, for the page's pickers (pick clients by name, find the EZOFIS tenant's id). <c>IsSource</c> marks the
    /// release source; <c>CanReceive</c> is false for the source and for tenants without Agent Builder. Works while releases are off.
    /// </summary>
    Task<IReadOnlyList<AgentReleaseTenant>> TenantsAsync(CancellationToken cancellationToken);

    /// <summary>
    /// A new tenant (signup, Hangfire job): install the current releases. Does nothing when releases are off, Agent Builder is off for the
    /// tenant, or it is the source tenant. Throws when the agents service cannot be reached, so the job is retried.
    /// </summary>
    Task InstallCurrentAsync(Guid tenantId, CancellationToken cancellationToken);
}

public sealed record AgentReleaseRequest(
    string SourceSlug,
    string TargetSlug,
    string? Name,
    int? Version,
    bool Apply,
    bool OverwriteTenantEdits,
    IReadOnlySet<Guid>? OnlyTenantIds,
    string? Description = null);

public sealed record AgentReleaseTenantResult(Guid TenantId, string? TenantName, int Status, JsonNode? Result, string? Error);

public sealed record AgentReleaseRun(
    bool Apply,
    string SourceSlug,
    string TargetSlug,
    int? Version,
    int Tenants,
    IReadOnlyDictionary<string, int> Actions,
    int Failed,
    IReadOnlyList<AgentReleaseTenantResult> Results,
    IReadOnlyList<Guid> UnknownTenantIds);

/// <param name="Email">The owner's email (who signed up).</param>
/// <param name="Environment"><c>live</c> (the App) or <c>sandbox</c>.</param>
public sealed record AgentReleaseTenant(Guid Id, string? Name, string? Email, string Environment, bool IsSource, bool CanReceive);

/// <summary>An active tenant of the catalog: name, owner email and <c>live</c> / <c>sandbox</c>.</summary>
public sealed record ReleaseCatalogTenant(Guid Id, string? Name, string? Email = null, string Environment = "live");

public sealed record AgentReleaseTenantStatus(Guid TenantId, string? TenantName, JsonNode? Agents, string? Error);

/// <summary>A release cannot start: <c>Code</c> is the error code the API answers with.</summary>
public sealed class AgentReleaseException(string code, string message, int status = 409) : Exception(message)
{
    public string Code { get; } = code;
    public int Status { get; } = status;
}

/// <summary>The tenants a release goes to: active tenants of the catalog.</summary>
public interface IAgentReleaseTenants
{
    Task<IReadOnlyList<ReleaseCatalogTenant>> ListActiveAsync(CancellationToken cancellationToken);
}

public sealed class CatalogAgentReleaseTenants(IDbContextFactory<CatalogDbContext> catalogFactory) : IAgentReleaseTenants
{
    public async Task<IReadOnlyList<ReleaseCatalogTenant>> ListActiveAsync(CancellationToken cancellationToken)
    {
        await using var context = await catalogFactory.CreateDbContextAsync(cancellationToken);
        var rows = await context.Tenants.AsNoTracking()
            .Where(t => t.IsActive && t.ConnectionString != null && t.ConnectionString != "")
            .OrderBy(t => t.Name)
            .Select(t => new { t.Id, t.Name, t.Email, t.Environment })
            .ToListAsync(cancellationToken);
        return rows.Select(r => new ReleaseCatalogTenant(r.Id, r.Name, r.Email, string.IsNullOrWhiteSpace(r.Environment) ? "live" : r.Environment)).ToList();
    }
}

public sealed class AgentReleaseService : IAgentReleaseService
{
    /// <summary>Pause between two client tenants (the agents service opens each tenant's database).</summary>
    public static readonly TimeSpan PauseBetweenTenants = TimeSpan.FromMilliseconds(200);

    private readonly IAiGatewayAdminClient _client;
    private readonly IAgentReleaseTenants _tenants;
    private readonly AgentBuilderOptions _options;
    private readonly ILogger<AgentReleaseService> _logger;
    private readonly Func<TimeSpan, CancellationToken, Task> _delay;

    public AgentReleaseService(
        IAiGatewayAdminClient client,
        IAgentReleaseTenants tenants,
        IOptions<AgentBuilderOptions> options,
        ILogger<AgentReleaseService> logger,
        Func<TimeSpan, CancellationToken, Task>? delay = null)
    {
        _client = client;
        _tenants = tenants;
        _options = options.Value;
        _logger = logger;
        _delay = delay ?? ((span, ct) => Task.Delay(span, ct));
    }

    public Guid? SourceTenantId =>
        Guid.TryParse(_options.ReleaseSourceTenantId?.Trim(), out var id) && id != Guid.Empty ? id : null;

    public async Task<JsonNode?> CurrentAsync(CancellationToken cancellationToken)
    {
        var source = RequireSource();
        var reply = await _client.SendAsync(HttpMethod.Get, $"tenants/{source}/agent-builder/releases/current", null, cancellationToken);
        if (reply.Status is < 200 or >= 300)
            throw new AgentReleaseException("agents_unavailable", $"The agents service answered {reply.Status}.", 502);
        return Parse(reply.Body)?["releases"];
    }

    public async Task<AgentReleaseRun> RunAsync(AgentReleaseRequest request, string releasedBy, CancellationToken cancellationToken)
    {
        var source = RequireSource();
        int? version = request.Version;
        if (request.Apply)
        {
            // Recorded first: a new tenant that signs up during the run already gets this version.
            var body = JsonSerializer.Serialize(new
            {
                source_slug = request.SourceSlug, target_slug = request.TargetSlug, name = request.Name, version = request.Version,
                released_by = releasedBy, description = request.Description,
            });
            var reply = await _client.SendAsync(HttpMethod.Put, $"tenants/{source}/agent-builder/releases/current", body, cancellationToken);
            if (reply.Status is < 200 or >= 300)
                throw new AgentReleaseException(ErrorCode(reply) ?? "release_refused", ErrorText(reply), reply.Status is >= 400 and < 500 ? 422 : 502);
            version = Parse(reply.Body)?["version"]?.GetValue<int>();
        }

        var (clients, unknown) = await ClientsAsync(source, request.OnlyTenantIds, cancellationToken);
        var results = new List<AgentReleaseTenantResult>(clients.Count);
        for (var i = 0; i < clients.Count; i++)
        {
            if (i > 0)
                await _delay(PauseBetweenTenants, cancellationToken);
            var (id, name) = (clients[i].Id, clients[i].Name);
            results.Add(await InstallAsync(source, id, name, request.SourceSlug, request.TargetSlug, request.Name, version, request.Apply,
                request.OverwriteTenantEdits, releasedBy, cancellationToken, request.Description));
        }

        var actions = results
            .Select(r => r.Result?["action"]?.GetValue<string>() ?? "failed")
            .GroupBy(a => a)
            .ToDictionary(g => g.Key, g => g.Count());
        var failed = results.Count(r => r.Error != null);
        _logger.LogInformation("Agent release {Slug} v{Version} apply={Apply} by {Staff}: {Tenants} tenants, {Failed} failed",
            request.TargetSlug, version, request.Apply, releasedBy, results.Count, failed);
        return new AgentReleaseRun(request.Apply, request.SourceSlug, request.TargetSlug, version, results.Count, actions, failed, results, unknown);
    }

    public async Task<IReadOnlyList<AgentReleaseTenantStatus>> StatusAsync(CancellationToken cancellationToken)
    {
        var source = RequireSource();
        var (clients, _) = await ClientsAsync(source, null, cancellationToken);
        var list = new List<AgentReleaseTenantStatus>(clients.Count);
        foreach (var (id, name) in clients.Select(c => (c.Id, c.Name)))
        {
            try
            {
                var reply = await _client.SendAsync(HttpMethod.Get, $"tenants/{id}/agent-builder/releases", null, cancellationToken);
                list.Add(reply.Status is >= 200 and < 300
                    ? new AgentReleaseTenantStatus(id, name, Parse(reply.Body)?["agents"], null)
                    : new AgentReleaseTenantStatus(id, name, null, ErrorText(reply)));
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
            {
                list.Add(new AgentReleaseTenantStatus(id, name, null, "The agents service could not be reached."));
            }
        }
        return list;
    }

    public async Task<IReadOnlyList<AgentReleaseTenant>> TenantsAsync(CancellationToken cancellationToken)
    {
        var source = SourceTenantId;
        var all = await _tenants.ListActiveAsync(cancellationToken);
        return all
            .Select(t => new AgentReleaseTenant(t.Id, t.Name, t.Email, t.Environment, t.Id == source,
                t.Id != source && _options.Enabled && _options.IsTenantAllowed(t.Id)))
            .ToList();
    }

    public async Task InstallCurrentAsync(Guid tenantId, CancellationToken cancellationToken)
    {
        if (!_options.Enabled || !_options.IsTenantAllowed(tenantId) || SourceTenantId is not { } source || source == tenantId)
            return;
        var current = await CurrentAsync(cancellationToken) as JsonArray;
        foreach (var entry in current ?? new JsonArray())
        {
            var sourceSlug = entry?["source_slug"]?.GetValue<string>();
            var targetSlug = entry?["target_slug"]?.GetValue<string>();
            if (string.IsNullOrWhiteSpace(sourceSlug) || string.IsNullOrWhiteSpace(targetSlug))
                continue;
            var result = await InstallAsync(source, tenantId, null, sourceSlug, targetSlug, entry?["name"]?.GetValue<string>(),
                entry?["version"]?.GetValue<int>(), apply: true, overwrite: false, "signup", cancellationToken,
                entry?["description"]?.GetValue<string>());
            if (result.Status is 0 or >= 500)
                throw new InvalidOperationException($"Installing the released agent {targetSlug} for a new tenant failed ({result.Error}); the job retries.");
            if (result.Error != null)
                _logger.LogWarning("Released agent {Slug} was not installed for new tenant {Tenant}: {Error}", targetSlug, tenantId, result.Error);
        }
    }

    private async Task<AgentReleaseTenantResult> InstallAsync(
        Guid source, Guid tenantId, string? tenantName, string sourceSlug, string targetSlug, string? name, int? version, bool apply,
        bool overwrite, string releasedBy, CancellationToken cancellationToken, string? description = null)
    {
        var body = JsonSerializer.Serialize(new
        {
            source_tenant_id = source.ToString(), source_slug = sourceSlug, target_slug = targetSlug, name, version, apply,
            overwrite_tenant_edits = overwrite, released_by = releasedBy, description,
        });
        try
        {
            var reply = await _client.SendAsync(HttpMethod.Post, $"tenants/{tenantId}/agent-builder/releases/install", body, cancellationToken);
            return reply.Status is >= 200 and < 300
                ? new AgentReleaseTenantResult(tenantId, tenantName, reply.Status, Parse(reply.Body), null)
                : new AgentReleaseTenantResult(tenantId, tenantName, reply.Status, Parse(reply.Body), ErrorText(reply));
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
        {
            return new AgentReleaseTenantResult(tenantId, tenantName, 0, null, "The agents service could not be reached.");
        }
    }

    private async Task<(List<ReleaseCatalogTenant> Clients, IReadOnlyList<Guid> Unknown)> ClientsAsync(
        Guid source, IReadOnlySet<Guid>? only, CancellationToken cancellationToken)
    {
        var all = await _tenants.ListActiveAsync(cancellationToken);
        var clients = all.Where(t => t.Id != source && _options.IsTenantAllowed(t.Id) && (only == null || only.Contains(t.Id))).ToList();
        IReadOnlyList<Guid> unknown = only == null ? [] : only.Where(id => all.All(t => t.Id != id)).ToList();
        return (clients, unknown);
    }

    private Guid RequireSource()
    {
        if (!_options.Enabled)
            throw new AgentReleaseException("agent_builder_disabled", "Agent Builder is off.", 404);
        return SourceTenantId ?? throw new AgentReleaseException("release_source_not_set",
            "No release source tenant is configured (AgentBuilder:ReleaseSourceTenantId).");
    }

    private static JsonNode? Parse(string? body)
    {
        if (string.IsNullOrWhiteSpace(body))
            return null;
        try
        {
            return JsonNode.Parse(body);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static string? ErrorCode(AiGatewayReply reply) => Parse(reply.Body)?["error"] is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    private static string ErrorText(AiGatewayReply reply)
    {
        if (reply.NotConfigured)
            return "The agents service is not configured.";
        var node = Parse(reply.Body);
        var text = node?["detail"] is JsonValue d && d.TryGetValue<string>(out var s) ? s : null;
        text ??= ErrorCode(reply);
        text ??= $"The agents service answered {reply.Status}.";
        return text.Length > 300 ? text[..300] : text;
    }
}
