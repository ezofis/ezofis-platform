using System.Text;
using Microsoft.Extensions.Options;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Options;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services;

/// <summary>
/// Who is calling, as computed by the API from the verified token and role data. The only source of the actor headers: nothing the
/// browser sent is ever copied into a request to the agents service.
/// </summary>
public sealed record AgentBuilderCaller(Guid TenantId, string UserId, bool IsStaff, IReadOnlyCollection<string> Actions, string? CorrelationId, bool IsAdmin = false, bool AsEngine = false, bool AsTenantAdmin = false);

/// <summary>What the agents service answered, already mapped for the browser. <c>ErrorCode</c> is set when the call did not reach a usable answer.</summary>
public sealed record AgentBuilderReply(int Status, string Body, string? ErrorCode = null)
{
    public bool Ok => Status is >= 200 and < 300;
}

public interface IAgentBuilderClient
{
    /// <summary>Calls <c>/internal/agent-builder/tenants/{tenant}/{pathAndQuery}</c> on the agents service as <paramref name="caller"/>.</summary>
    Task<AgentBuilderReply> SendAsync(
        AgentBuilderCaller caller, HttpMethod method, string pathAndQuery, string? jsonBody, CancellationToken cancellationToken);

    /// <summary>
    /// As above, with extra request headers the API decided to pass on (only <see cref="AgentBuilderClient.ForwardableHeaders"/>: the publish
    /// <c>If-Match</c>, the evaluation <c>Idempotency-Key</c>, <c>X-Expect-Save-Mode</c>). Others are dropped.
    /// </summary>
    Task<AgentBuilderReply> SendAsync(
        AgentBuilderCaller caller, HttpMethod method, string pathAndQuery, string? jsonBody, IReadOnlyDictionary<string, string>? headers,
        CancellationToken cancellationToken) =>
        SendAsync(caller, method, pathAndQuery, jsonBody, cancellationToken);
}

/// <summary>
/// HTTP client for the agents service's internal Agent Builder routes (contract 4.2). Headers: <c>X-Gateway-Key</c> (server secret),
/// <c>X-Tenant-Id</c> (from the JWT <c>tid</c>), <c>X-Actor</c> (user id), <c>X-Actor-Role</c> and <c>X-Actor-Perms</c> (computed here).
/// </summary>
public sealed class AgentBuilderClient : IAgentBuilderClient
{
    public const string KeyHeader = "X-Gateway-Key";
    public const string RoleStaff = "staff";
    public const string RoleTenantUser = "tenant_user";
    /// <summary>Only for the routes the agents keep for administrators (own models); the controller has checked the Admin policy.</summary>
    public const string RoleTenantAdmin = "tenant_admin";
    public const string RoleEngine = "workflow_engine";

    private readonly HttpClient _http;
    private readonly AgentBuilderOptions _options;
    private readonly AiGatewayAdminOptions _gateway;
    private readonly AgentsChatOptions _agents;
    private readonly ILogger<AgentBuilderClient> _logger;

    public AgentBuilderClient(
        HttpClient http,
        IOptions<AgentBuilderOptions> options,
        IOptions<AiGatewayAdminOptions> gateway,
        IOptions<AgentsChatOptions> agents,
        ILogger<AgentBuilderClient> logger)
    {
        _http = http;
        _options = options.Value;
        _gateway = gateway.Value;
        _agents = agents.Value;
        _logger = logger;
    }

    /// <summary>
    /// The role header. Platform staff are <c>staff</c>; every other caller is <c>tenant_user</c> with the permission list below, including
    /// tenant admins: the agents service gives <c>tenant_admin</c> every action regardless of the list, which would defeat removing an
    /// action from the Admin profile. What a person may do is the role data the permission list is computed from.
    /// </summary>
    public static string RoleHeader(AgentBuilderCaller caller) =>
        caller.AsEngine ? RoleEngine : caller.IsStaff ? RoleStaff : caller.AsTenantAdmin ? RoleTenantAdmin : RoleTenantUser;

    public static string PermsHeader(AgentBuilderCaller caller) =>
        string.Join(",", AgentActions.All.Where(a => caller.IsStaff || caller.Actions.Contains(a, StringComparer.OrdinalIgnoreCase)));

    /// <summary>Headers a controller may pass on (gaps G-04, G-13, G-14 of contracts/agent-builder/mcp-tools.md). Identity headers never.</summary>
    public static readonly IReadOnlySet<string> ForwardableHeaders =
        new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "If-Match", "Idempotency-Key", "X-Expect-Save-Mode" };

    public Task<AgentBuilderReply> SendAsync(
        AgentBuilderCaller caller, HttpMethod method, string pathAndQuery, string? jsonBody, CancellationToken cancellationToken) =>
        SendAsync(caller, method, pathAndQuery, jsonBody, null, cancellationToken);

    public async Task<AgentBuilderReply> SendAsync(
        AgentBuilderCaller caller, HttpMethod method, string pathAndQuery, string? jsonBody, IReadOnlyDictionary<string, string>? headers,
        CancellationToken cancellationToken)
    {
        var baseUrl = AiGatewayAdminClient.BaseUrl(_agents.ResolveChatUrl());
        var key = string.IsNullOrWhiteSpace(_options.GatewayKey) ? _gateway.AdminKey : _options.GatewayKey;
        if (string.IsNullOrWhiteSpace(key) || baseUrl.Length == 0)
            return new AgentBuilderReply(503, Error("agents_unavailable"), "agents_unavailable");

        var url = $"{baseUrl}/internal/agent-builder/tenants/{caller.TenantId:D}/{pathAndQuery.TrimStart('/')}";
        using var request = new HttpRequestMessage(method, url);
        // Every header is set here from the verified caller. Headers of the browser's request are never read.
        request.Headers.Add(KeyHeader, key);
        request.Headers.Add("X-Tenant-Id", caller.TenantId.ToString("D"));
        request.Headers.Add("X-Actor", caller.UserId);
        request.Headers.Add("X-Actor-Role", RoleHeader(caller));
        request.Headers.Add("X-Actor-Perms", PermsHeader(caller));
        // Lets the agents service accept a table link from an administrator of this tenant. It is not a role: no route opens because of it.
        if (caller.IsAdmin && !caller.IsStaff && !caller.AsEngine)
            request.Headers.Add("X-Actor-Tenant-Admin", "true");
        if (!string.IsNullOrWhiteSpace(caller.CorrelationId))
            request.Headers.Add("X-Correlation-ID", caller.CorrelationId);
        foreach (var (name, value) in headers ?? new Dictionary<string, string>())
        {
            if (ForwardableHeaders.Contains(name) && !string.IsNullOrWhiteSpace(value))
                request.Headers.TryAddWithoutValidation(name, value);
        }
        if (jsonBody is not null)
            request.Content = new StringContent(jsonBody, Encoding.UTF8, "application/json");

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(_options.TimeoutSeconds, 1, 120)));
        try
        {
            using var response = await _http.SendAsync(request, timeout.Token);
            var body = await response.Content.ReadAsStringAsync(timeout.Token);
            return Map((int)response.StatusCode, body);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or OperationCanceledException)
        {
            if (cancellationToken.IsCancellationRequested)
                throw;
            _logger.LogWarning("Agent Builder: agents service not reachable ({Error}) tenant={TenantId} correlation={Correlation}",
                ex.GetType().Name, caller.TenantId, caller.CorrelationId);
            return new AgentBuilderReply(503, Error("agents_unavailable"), "agents_unavailable");
        }
    }

    /// <summary>
    /// Error mapping. 2xx, 404, 409, 422 and 429 pass through with the agents' <c>detail</c> (the contract: gate refusal, validation
    /// issues, limits). 401 (key mismatch) and 5xx become <c>503 agents_unavailable</c> with a fixed body: no key, prompt or stack
    /// trace ever reaches the browser. 403 from the agents is a permission refusal.
    /// </summary>
    internal AgentBuilderReply Map(int status, string body)
    {
        if (status is >= 200 and < 300)
            return new AgentBuilderReply(status, body);

        switch (status)
        {
            case 404 or 409 or 422 or 429:
                return new AgentBuilderReply(status, body);
            case 403:
                return new AgentBuilderReply(403, Error("forbidden"), "forbidden");
            case 401:
                _logger.LogWarning("Agent Builder: the agents service refused the gateway key; check AgentBuilder:GatewayKey / AiGateway:AdminKey");
                return new AgentBuilderReply(503, Error("agents_unavailable"), "agents_unavailable");
            case >= 500:
                _logger.LogWarning("Agent Builder: the agents service answered {Status}", status);
                return new AgentBuilderReply(503, Error("agents_unavailable"), "agents_unavailable");
            default:
                // Any other 4xx (400 and so on): a bad request from our side; say so without the body.
                return new AgentBuilderReply(status, Error("bad_request"), "bad_request");
        }
    }

    private static string Error(string code) => "{\"error\":\"" + code + "\"}";
}
