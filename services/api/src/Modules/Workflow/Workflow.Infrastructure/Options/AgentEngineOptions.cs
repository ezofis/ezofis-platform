namespace SaaSApp.Workflow.Infrastructure.Options;

/// <summary>Engine settings (section <c>AgentBuilder:Engine</c>). Defaults are the contract's (contracts/agent-builder/integration-notes.md section 2).</summary>
public sealed class AgentEngineOptions
{
    public const string SectionName = "AgentBuilder:Engine";

    /// <summary>Delay between polls of a running run.</summary>
    public int PollIntervalMs { get; set; } = 2000;

    /// <summary>Wait limit when the node has no <c>timeoutSec</c>.</summary>
    public int PollTimeoutSec { get; set; } = 300;

    /// <summary>Attempts used by the <c>retry</c> policy when the node sets no <c>maxAttempts</c>.</summary>
    public int MaxAttempts { get; set; } = 2;

    /// <summary>
    /// Run a step again by itself when it failed for a temporary reason (agents service, model or database unavailable; see
    /// <c>AgentFailure.IsTransient</c>). Never for a failure a person has to fix. Off: a failed step stays failed with its Retry button.
    /// </summary>
    public bool TransientRetryEnabled { get; set; } = true;

    /// <summary>Attempts in total, the first run included, for a temporary failure (1 to 5).</summary>
    public int TransientMaxAttempts { get; set; } = 3;

    /// <summary>Seconds before the first automatic re-run; each next wait doubles (at most two minutes).</summary>
    public int TransientWaitSeconds { get; set; } = 20;

    /// <summary>Attachments up to this size travel as base64; larger ones as a tenant blob path (the agents read them).</summary>
    public long SmallFileBytes { get; set; } = 1_000_000;

    /// <summary>All base64 attachments of one run together stay below this size (the agents' body cap is 5 MB).</summary>
    public long InlineBudgetBytes { get; set; } = 3_000_000;

    /// <summary>Largest file read from connected storage (Google Drive, OneDrive, GCP); it can only travel inline.</summary>
    public long ConnectedFileBytes { get; set; } = 20_000_000;

    /// <summary>Most connected-storage bytes one run sends inline; the agents' request limit must take them as base64.</summary>
    public long ConnectedBudgetBytes { get; set; } = 20_000_000;
}

/// <summary>How the engine reaches the agents service. The key is the same shared secret as <c>AiGateway:AdminKey</c> (agents <c>GATEWAY_ADMIN_KEY</c>).</summary>
public sealed class AgentRunClientOptions
{
    /// <summary>Agents origin. Empty = derived from <c>Agents:ChatUrl</c> (the <c>/chat</c> suffix is removed).</summary>
    public string? BaseUrl { get; set; }

    /// <summary>Never committed; set as an environment secret. Empty = the engine cannot call the agents (runs fail with service_unavailable).</summary>
    public string? GatewayKey { get; set; }

    /// <summary>Timeout of one HTTP call (get, list), not of the whole run.</summary>
    public int HttpTimeoutSeconds { get; set; } = 30;

    /// <summary>
    /// Timeout of the start call only. The agents service downloads and reads the run's files (OCR of scanned pages) before it
    /// answers, which takes close to a minute for a large PDF; with the 30-second limit the API gave up while the run had started.
    /// </summary>
    public int StartTimeoutSeconds { get; set; } = 180;
}
