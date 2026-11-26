namespace SaaSApp.Api.Services.Mcp;

/// <summary>
/// MCP settings (section <c>Mcp</c>, App Settings <c>Mcp__…</c>). See <c>docs/architecture/mcp-server-design.md</c> 3.4 and 3.5.
/// </summary>
public sealed class McpOptions
{
    public const string SectionName = "Mcp";

    /// <summary>
    /// Platform kill switch. Off by default: with it off every MCP key is refused (<c>mcp_disabled</c>), whatever the
    /// organizations chose. Nonprod turns it on in App Settings; production only after the pilot.
    /// </summary>
    public bool Enabled { get; set; }

    /// <summary>
    /// Shared secret with the EZOFIS MCP server (HMAC key of the <c>X-Ezofis-Mcp</c> attestation). Its UTF-8 bytes are the
    /// HMAC key. Empty means no MCP call can be attested, so every MCP key is refused (<c>mcp_server_only</c>).
    /// </summary>
    public string? ServerSecret { get; set; }

    /// <summary>The previous secret, still accepted while the secret is rotated (one day).</summary>
    public string? ServerSecretPrevious { get; set; }

    /// <summary>How far the attestation time may be from now, in seconds.</summary>
    public int AttestationWindowSeconds { get; set; } = 120;

    /// <summary>Calls per MCP key per minute. Calls to job status routes (<c>poll</c>) count as a tenth.</summary>
    public int RateLimitPerMinute { get; set; } = 120;

    /// <summary>Calls per minute for all MCP keys of one organization together.</summary>
    public int TenantRateLimitPerMinute { get; set; } = 600;

    /// <summary>Calls to <c>destructive</c> routes per MCP key per hour.</summary>
    public int DestructivePerHour { get; set; } = 20;

    /// <summary>Longest validity of a new MCP key, in days (expiry is required).</summary>
    public int KeyMaxDays { get; set; } = 90;

    /// <summary>How long the organization switch, permission and toolset limits are cached per key, in seconds.</summary>
    public int AccessCacheSeconds { get; set; } = 60;
}
