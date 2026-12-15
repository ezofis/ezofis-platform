using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>The agents service refused or could not run the call. <see cref="Kind"/> follows the run error kinds (service_unavailable, rejected, ...).</summary>
public sealed class AgentRunClientException : Exception
{
    public AgentRunClientException(string kind, string message, int? statusCode = null, Exception? inner = null)
        : base(message, inner)
    {
        Kind = kind;
        StatusCode = statusCode;
    }

    public string Kind { get; }
    public int? StatusCode { get; }

    /// <summary>The "&lt;kind&gt;: &lt;message&gt;" text used as a failed run's error.</summary>
    public string AsRunError() => $"{Kind}: {Message}";
}

/// <summary>
/// <see cref="IAgentRunClient"/> over HTTP: async runs with an idempotency key, polling, the <c>workflow_engine</c> identity
/// (create/get/list runs only). Same transport style as <c>AiGatewayAdminClient</c> (shared gateway key, base URL from the agents chat URL).
/// The tenant always comes from the ambient tenant context, never from a caller value. Correlation id = the Hangfire job id.
/// </summary>
public sealed class AgentRunClient : IAgentRunClient
{
    public const string KeyHeader = "X-Gateway-Key";
    public const string ActorRole = "workflow_engine";
    public const string Actor = "workflow-engine";

    private static readonly JsonSerializerOptions Json = new() { PropertyNameCaseInsensitive = false };

    private readonly HttpClient _http;
    private readonly AgentRunClientOptions _options;
    private readonly AgentsChatOptions _agents;
    private readonly AgentEngineOptions _engine;
    private readonly ITenantContext _tenant;
    private readonly IConfiguration _configuration;
    private readonly ILogger<AgentRunClient> _logger;

    public AgentRunClient(
        HttpClient http,
        IOptions<AgentRunClientOptions> options,
        IOptions<AgentsChatOptions> agents,
        IOptions<AgentEngineOptions> engine,
        ITenantContext tenant,
        IConfiguration configuration,
        ILogger<AgentRunClient> logger)
    {
        _configuration = configuration;
        _http = http;
        _options = options.Value;
        _agents = agents.Value;
        _engine = engine.Value;
        _tenant = tenant;
        _logger = logger;
    }

    /// <summary>Agents origin from an agents chat URL (".../chat" removed).</summary>
    public static string BaseUrlFromChatUrl(string? chatUrl)
    {
        var url = (chatUrl ?? string.Empty).Trim().TrimEnd('/');
        if (url.EndsWith("/chat", StringComparison.OrdinalIgnoreCase))
            url = url[..^5].TrimEnd('/');
        return url;
    }

    /// <summary>The default idempotency key: <c>instance:activity:attempt</c>.</summary>
    public static string DefaultIdempotencyKey(Guid? instanceId, string? activityId, int attempt) =>
        AgentRunKeys.IdempotencyKey(instanceId, activityId, attempt);

    public async Task<AgentRunStartResult> StartAsync(AgentRunRequest request, CancellationToken cancellationToken = default)
    {
        var body = new JsonObject
        {
            ["agent"] = request.AgentSlug,
            ["inputs"] = JsonNode.Parse(request.Inputs.ValueKind == JsonValueKind.Undefined ? "{}" : request.Inputs.GetRawText()),
            ["mode"] = "async",
            // The agents reject (422) an id with other characters or more than 80: whatever the caller built, send a valid one.
            ["idempotency_key"] = AgentRunKeys.Safe(request.IdempotencyKey ?? DefaultIdempotencyKey(request.InstanceId, request.ActivityId, request.Attempt)),
            ["attempt"] = request.Attempt,
        };
        if (request.Version is { } version)
            body["version"] = version;
        if (!string.IsNullOrWhiteSpace(request.CorrelationId))
            body["correlation_id"] = AgentRunKeys.Safe(request.CorrelationId);
        if (request.WorkflowId is { } wf)
            body["workflow_id"] = wf.ToString("D");
        if (request.InstanceId is { } inst)
            body["instance_id"] = inst.ToString("D");
        if (!string.IsNullOrWhiteSpace(request.ActivityId))
            body["activity_id"] = AgentRunKeys.Safe(request.ActivityId);

        var overrides = new JsonObject();
        if (!string.IsNullOrWhiteSpace(request.NodeNote))
            overrides["node_note"] = request.NodeNote;
        if (AgentOcrModes.IsOff(request.Ocr))
            overrides["ocr"] = AgentOcrModes.Off;
        if (request.ValidatorSeverity is { Count: > 0 } severity)
        {
            var map = new JsonObject();
            foreach (var (id, level) in severity)
                map[id] = level;
            overrides["validator_severity"] = map;
        }
        if (request.RecordSources is { Count: > 0 } sources)
        {
            var map = new JsonObject();
            foreach (var (name, formId) in sources)
                map[name] = formId;
            overrides["record_sources"] = map;
        }

        if (overrides.Count > 0)
            body["overrides"] = overrides;
        body["source"] = new JsonObject { ["kind"] = request.SourceKind, ["node"] = request.ActivityId };

        using var message = Build(HttpMethod.Post, "agent-runs", request.CorrelationId);
        message.Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
        // The agents service reads the run's files before it answers, so the start call gets its own, longer limit.
        var (status, text) = await SendAsync(message, cancellationToken, _options.StartTimeoutSeconds);
        if (status is < 200 or >= 300)
            throw Failure(status, text);

        using var doc = JsonDocument.Parse(text);
        var root = doc.RootElement;
        var runId = root.TryGetProperty("run_id", out var r) ? r.GetString() : null;
        if (string.IsNullOrWhiteSpace(runId))
            throw new AgentRunClientException("service_unavailable", "The agents service did not return a run id.", status);
        var created = !root.TryGetProperty("created", out var c) || c.ValueKind != JsonValueKind.False;
        var runStatus = root.TryGetProperty("status", out var s) ? s.GetString() ?? AgentRunStatuses.Running : AgentRunStatuses.Running;
        var correlation = root.TryGetProperty("correlation_id", out var cid) ? cid.GetString() : request.CorrelationId;
        return new AgentRunStartResult(runId!, created, runStatus, correlation);
    }

    public async Task<AgentRunEnvelope?> GetAsync(string runId, CancellationToken cancellationToken = default)
    {
        using var message = Build(HttpMethod.Get, $"agent-runs/{Uri.EscapeDataString(runId)}", null);
        var (status, text) = await SendAsync(message, cancellationToken);
        if (status == (int)HttpStatusCode.NotFound)
            return null;
        if (status is < 200 or >= 300)
            throw Failure(status, text);
        return ParseEnvelope(text);
    }

    public async Task<AgentStoredRun?> GetStoredAsync(string runId, CancellationToken cancellationToken = default)
    {
        using var message = Build(HttpMethod.Get, $"agent-runs/{Uri.EscapeDataString(runId)}", null);
        var (status, text) = await SendAsync(message, cancellationToken);
        if (status == (int)HttpStatusCode.NotFound)
            return null;
        if (status is < 200 or >= 300)
            throw Failure(status, text);
        var envelope = ParseEnvelope(text);
        using var doc = JsonDocument.Parse(text);
        string? versionId = null;
        int? attempt = null;
        List<AgentRunNarrativeLine>? narrative = null;
        if (doc.RootElement.TryGetProperty("trace", out var trace) && trace.ValueKind == JsonValueKind.Object
            && trace.TryGetProperty("narrative", out var lines) && lines.ValueKind == JsonValueKind.Array)
        {
            // Plain sentences only, bounded: a run record never makes the ticket answer grow without limit.
            narrative = new List<AgentRunNarrativeLine>();
            foreach (var line in lines.EnumerateArray().Take(60))
            {
                if (line.ValueKind != JsonValueKind.Object || !line.TryGetProperty("text", out var textEl) || textEl.ValueKind != JsonValueKind.String)
                    continue;
                var kind = line.TryGetProperty("kind", out var k) && k.ValueKind == JsonValueKind.String ? k.GetString() ?? "step" : "step";
                var tone = line.TryGetProperty("tone", out var tn) && tn.ValueKind == JsonValueKind.String ? tn.GetString() ?? "neutral" : "neutral";
                var seq = line.TryGetProperty("seq", out var sq) && sq.ValueKind == JsonValueKind.Number && sq.TryGetInt32(out var sn) ? sn : (int?)null;
                var sentence = textEl.GetString() ?? string.Empty;
                narrative.Add(new AgentRunNarrativeLine(seq, kind, sentence.Length <= 300 ? sentence : sentence[..299] + "…", tone));
            }
        }
        if (doc.RootElement.TryGetProperty("record", out var record) && record.ValueKind == JsonValueKind.Object)
        {
            if (record.TryGetProperty("agent_version_id", out var v) && v.ValueKind == JsonValueKind.String)
                versionId = v.GetString();
            if (record.TryGetProperty("attempt", out var a) && a.ValueKind == JsonValueKind.Number && a.TryGetInt32(out var n))
                attempt = n;
        }
        return new AgentStoredRun(envelope, versionId, attempt, narrative);
    }

    public async Task<AgentLiveRun?> GetLiveAsync(Guid instanceId, string activityId, CancellationToken cancellationToken = default)
    {
        // Newest run of this node on this ticket (a cheap list row, no steps); only a run still running has progress to show.
        var query = $"agent-runs?instance_id={Uri.EscapeDataString(instanceId.ToString("D"))}&activity_id={Uri.EscapeDataString(AgentRunKeys.Safe(activityId))}&limit=1";
        using var listMessage = Build(HttpMethod.Get, query, null);
        var (listStatus, listText) = await SendAsync(listMessage, cancellationToken);
        if (listStatus == (int)HttpStatusCode.NotFound)
            return null;
        if (listStatus is < 200 or >= 300)
            throw Failure(listStatus, listText);
        string? runId;
        string? runStatus;
        DateTimeOffset? startedAt = null;
        using (var list = JsonDocument.Parse(listText))
        {
            if (!list.RootElement.TryGetProperty("runs", out var runs) || runs.ValueKind != JsonValueKind.Array || runs.GetArrayLength() == 0)
                return null;
            var first = runs[0];
            runId = first.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String ? id.GetString() : null;
            runStatus = first.TryGetProperty("status", out var st) && st.ValueKind == JsonValueKind.String ? st.GetString() : null;
            if (first.TryGetProperty("started_at", out var sa) && sa.ValueKind == JsonValueKind.String && DateTimeOffset.TryParse(sa.GetString(), out var parsed))
                startedAt = parsed;
        }

        if (string.IsNullOrWhiteSpace(runId) || AgentRunStatuses.IsFinished(runStatus))
            return null;

        using var message = Build(HttpMethod.Get, $"agent-runs/{Uri.EscapeDataString(runId!)}?detail=summary", null);
        var (status, text) = await SendAsync(message, cancellationToken);
        if (status == (int)HttpStatusCode.NotFound)
            return null;
        if (status is < 200 or >= 300)
            throw Failure(status, text);
        using var doc = JsonDocument.Parse(text);
        var trace = doc.RootElement.TryGetProperty("trace", out var t) ? t : default;
        return new AgentLiveRun(runId!, runStatus ?? AgentRunStatuses.Running, startedAt, AgentLiveSteps.FromTrace(trace));
    }

    public async Task<AgentRunEnvelope> WaitAsync(string runId, TimeSpan timeout, CancellationToken cancellationToken = default)
    {
        var deadline = DateTime.UtcNow + timeout;
        var interval = TimeSpan.FromMilliseconds(Math.Max(1, _engine.PollIntervalMs));
        AgentRunEnvelope? last = null;
        var consecutiveErrors = 0;
        while (true)
        {
            try
            {
                var env = await GetAsync(runId, cancellationToken);
                consecutiveErrors = 0;
                if (env == null)
                    throw new AgentRunClientException("abandoned", $"Run {runId} no longer exists on the agents service.", 404);
                last = env;
                if (AgentRunStatuses.IsFinished(env.Status))
                    return env;
            }
            catch (AgentRunClientException ex) when (ex.Kind == "service_unavailable" && ++consecutiveErrors <= 5)
            {
                // The agents service restarting or briefly unreachable: keep polling until the deadline.
                _logger.LogWarning("Agent run {RunId} poll failed ({Error}); retrying.", runId, ex.Message);
            }

            if (DateTime.UtcNow + interval >= deadline)
                return last ?? throw new AgentRunClientException("service_unavailable", $"Run {runId} could not be read before the wait limit.");
            await Task.Delay(interval, cancellationToken);
        }
    }

    public static AgentRunEnvelope ParseEnvelope(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        // GET agent-runs/{id} answers a run record ({run: envelope, record, trace}); a sync run answers the envelope itself.
        var envelope = root.TryGetProperty("run", out var run) && run.ValueKind == JsonValueKind.Object ? run : root;
        return envelope.Deserialize<AgentRunEnvelope>(Json)
            ?? throw new AgentRunClientException("service_unavailable", "The agents service returned an unreadable run.");
    }

    private HttpRequestMessage Build(HttpMethod method, string path, string? correlationId)
    {
        var baseUrl = !string.IsNullOrWhiteSpace(_options.BaseUrl)
            ? _options.BaseUrl!.Trim().TrimEnd('/')
            : BaseUrlFromChatUrl(_agents.ResolveChatUrl());
        if (string.IsNullOrWhiteSpace(_options.GatewayKey) || baseUrl.Length == 0)
            throw new AgentRunClientException("service_unavailable", "The agents service is not configured for Agent steps (base URL or gateway key missing).");
        var tenantId = _tenant.TenantId
            ?? throw new AgentRunClientException("service_unavailable", "No tenant is set for the agent run.");
        if (!AgentBuilderFlag.IsEnabled(_configuration, tenantId))
            throw new AgentRunClientException("disabled", "Agent Builder is not enabled for this tenant.");

        var message = new HttpRequestMessage(method, $"{baseUrl}/internal/agent-builder/tenants/{tenantId:D}/{path}");
        message.Headers.Add(KeyHeader, _options.GatewayKey);
        message.Headers.Add("X-Actor", Actor);
        message.Headers.Add("X-Actor-Role", ActorRole);
        message.Headers.Add("X-Tenant-Id", tenantId.ToString("D"));
        if (!string.IsNullOrWhiteSpace(correlationId))
            message.Headers.TryAddWithoutValidation("X-Correlation-ID", AgentRunKeys.Safe(correlationId));
        return message;
    }

    private async Task<(int Status, string Body)> SendAsync(HttpRequestMessage message, CancellationToken cancellationToken, int? timeoutSeconds = null)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(timeoutSeconds ?? _options.HttpTimeoutSeconds, 1, 300)));
        try
        {
            using var response = await _http.SendAsync(message, timeout.Token);
            var text = await response.Content.ReadAsStringAsync(timeout.Token);
            return ((int)response.StatusCode, text);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or OperationCanceledException)
        {
            if (cancellationToken.IsCancellationRequested)
                throw;
            throw new AgentRunClientException("service_unavailable", $"The agents service could not be reached ({ex.GetType().Name}).", null, ex);
        }
    }

    private AgentRunClientException Failure(int status, string body)
    {
        var detail = body.Length > 300 ? body[..300] : body;
        _logger.LogWarning("Agents service answered {Status} to an agent run call: {Detail}", status, detail);
        return status switch
        {
            401 => new AgentRunClientException("service_unavailable", "The agents service refused the gateway key (check AiGateway:AdminKey).", status),
            403 => new AgentRunClientException("rejected", "The agents service refused the workflow engine identity.", status),
            404 => new AgentRunClientException("rejected", "The agent or the Agent Builder routes were not found on the agents service.", status),
            >= 400 and < 500 => new AgentRunClientException("rejected", $"The agents service rejected the run ({status}): {detail}", status),
            _ => new AgentRunClientException("service_unavailable", $"The agents service failed ({status}).", status),
        };
    }
}
