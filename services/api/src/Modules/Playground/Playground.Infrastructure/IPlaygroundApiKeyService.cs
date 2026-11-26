namespace SaaSApp.Playground.Infrastructure;

/// <summary>
/// Playground API keys and their usage log. Keys live in the tenant database; a catalog row points a key's hash at its
/// tenant. Only SHA-256 hashes are stored: the full key is returned once, by <see cref="CreateAsync"/>.
/// </summary>
public interface IPlaygroundApiKeyService
{
    /// <summary>Creates a new random key for <paramref name="request"/>.Email. The result is the only place the full key appears.</summary>
    Task<PlaygroundApiKeyCreated> CreateAsync(
        Guid tenantId,
        string tenantConnectionString,
        CreatePlaygroundApiKeyRequest request,
        CancellationToken cancellationToken = default);

    /// <summary>The active keys of <paramref name="email"/>, newest first. Never includes the key itself, only a hint.</summary>
    Task<IReadOnlyList<PlaygroundApiKeyDto>> ListAsync(
        Guid tenantId,
        string tenantConnectionString,
        string email,
        CancellationToken cancellationToken = default);

    /// <summary>Turns off one of <paramref name="email"/>'s keys. False when it isn't theirs or doesn't exist.</summary>
    Task<bool> RevokeAsync(
        Guid tenantId,
        string tenantConnectionString,
        string email,
        Guid keyId,
        CancellationToken cancellationToken = default);

    /// <summary>Which tenant a key belongs to (catalog lookup by hash). Null for unknown or revoked keys.</summary>
    Task<PlaygroundApiKeyRoute?> FindRouteAsync(string apiKey, CancellationToken cancellationToken = default);

    /// <summary>The key's row in its tenant database (by hash). Null when unknown or revoked.</summary>
    Task<PlaygroundApiKeyDto?> GetByApiKeyAsync(
        Guid tenantId,
        string tenantConnectionString,
        string apiKey,
        CancellationToken cancellationToken = default);

    Task RecordUsageAsync(
        Guid tenantId,
        string tenantConnectionString,
        RecordPlaygroundApiUsageRequest request,
        CancellationToken cancellationToken = default);

    /// <summary>Your usage over the last <paramref name="days"/> days (1-90): totals, calls per day and the latest 500 calls.</summary>
    Task<PlaygroundApiUsageSummaryDto> GetUsageAsync(
        Guid tenantId,
        string tenantConnectionString,
        string email,
        int days = PlaygroundApiUsage.DefaultDays,
        CancellationToken cancellationToken = default);
}

/// <summary>Limits of the usage report.</summary>
public static class PlaygroundApiUsage
{
    public const int DefaultDays = 7;
    public const int MaxDays = 90;

    /// <summary>1 to <see cref="MaxDays"/>; anything else becomes <see cref="DefaultDays"/>.</summary>
    public static int NormalizeDays(int days) => days is >= 1 and <= MaxDays ? days : DefaultDays;
}

/// <param name="Scope"><see cref="PlaygroundKeyScope.Read"/> (default), <see cref="PlaygroundKeyScope.ReadWrite"/>, or an MCP scope
/// (<see cref="PlaygroundKeyScope.Mcp"/>, <see cref="PlaygroundKeyScope.McpRead"/>), which makes an <c>ezm_</c> key.</param>
public sealed record CreatePlaygroundApiKeyRequest(
    string Email,
    string? KeyLabel,
    DateTime? ExpiresAtUtc,
    string? Scope);

/// <param name="Tool">MCP calls: the tool name the MCP server sent (<c>X-Ezofis-Tool</c>). Null for other keys.</param>
/// <param name="Client">MCP calls: the attested client name (for example "claude-code"). Null for other keys.</param>
public sealed record RecordPlaygroundApiUsageRequest(
    Guid ApiKeyId,
    string KeyHint,
    string Email,
    string Endpoint,
    string HttpMethod,
    int StatusCode,
    long DurationMs,
    string? Tool = null,
    string? Client = null);

/// <summary>A new key. <see cref="ApiKey"/> is shown to the user once and never stored.</summary>
public sealed record PlaygroundApiKeyCreated(PlaygroundApiKeyDto Key, string ApiKey);

public sealed record PlaygroundApiKeyRoute(Guid TenantId, Guid KeyId, string Email);

public sealed class PlaygroundApiKeyDto
{
    public Guid Id { get; set; }
    public Guid TenantId { get; set; }
    public string Email { get; set; } = "";
    /// <summary>Safe to show, e.g. <c>pg_8f3…c91e</c>.</summary>
    public string KeyHint { get; set; } = "";
    public string? KeyLabel { get; set; }
    public string Scope { get; set; } = PlaygroundKeyScope.Read;
    public DateTime CreatedAtUtc { get; set; }
    public DateTime? ExpiresAtUtc { get; set; }
    public bool IsActive { get; set; }
    public bool IsExpired { get; set; }
    /// <summary>Time of the key's latest call; null when it was never used. Filled by the key list.</summary>
    public DateTime? LastUsedAtUtc { get; set; }
}

public sealed class PlaygroundApiUsageLogDto
{
    public Guid Id { get; set; }
    public Guid ApiKeyId { get; set; }
    public string KeyHint { get; set; } = "";
    public string Email { get; set; } = "";
    public string Endpoint { get; set; } = "";
    public string HttpMethod { get; set; } = "";
    public int StatusCode { get; set; }
    public long DurationMs { get; set; }
    public DateTime RequestedAtUtc { get; set; }
    /// <summary>MCP calls only: the tool that made the call.</summary>
    public string? Tool { get; set; }
    /// <summary>MCP calls only: the coding assistant (attested client name).</summary>
    public string? Client { get; set; }
}

public sealed class PlaygroundApiUsageDayDto
{
    public DateTime DateUtc { get; set; }
    public int Requests { get; set; }
    public int FailedRequests { get; set; }
}

public sealed class PlaygroundApiUsageSummaryDto
{
    public Guid TenantId { get; set; }
    public int TotalKeys { get; set; }
    public int ActiveKeys { get; set; }
    public int ExpiredKeys { get; set; }
    public int TotalRequests { get; set; }
    public int SuccessfulRequests { get; set; }
    public int FailedRequests { get; set; }
    /// <summary>The period of this report, in days.</summary>
    public int Days { get; set; }
    /// <summary>Calls and failed calls per day (UTC), oldest first; days without calls are left out.</summary>
    public IReadOnlyList<PlaygroundApiUsageDayDto> Daily { get; set; } = Array.Empty<PlaygroundApiUsageDayDto>();
    public DateTime? LastUsedAtUtc { get; set; }
    public IReadOnlyList<PlaygroundApiUsageLogDto> RecentRequests { get; set; } = Array.Empty<PlaygroundApiUsageLogDto>();
}
