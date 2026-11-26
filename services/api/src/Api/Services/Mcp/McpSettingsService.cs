using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Services.Mcp;

/// <summary>A refusal that is safe to show: status, error code and a plain message.</summary>
public sealed record McpProblem(int Status, string Error, string Message);

/// <summary>What a Tenant Admin changes on Settings > MCP. Null fields are left as they are.</summary>
public sealed record McpSettingsChange(
    bool? Enabled,
    bool AcknowledgeNotice,
    IReadOnlyList<Guid>? Roles,
    IReadOnlyList<string>? ToolsetsAllowed,
    bool? ReadOnlyKeys);

/// <summary>
/// The organization's MCP settings, keys, activity and toolset choices (design 4.4, 9.5), and the checks for creating an
/// MCP key. Works on the tenant database of the current request.
/// </summary>
public sealed class McpSettingsService
{
    public const int MaxActivity = 100;

    private readonly IPlaygroundApiKeyService _keys;
    private readonly IMcpAccessService _access;
    private readonly IDbContextFactory<CatalogDbContext> _catalog;
    private readonly IOptionsMonitor<McpOptions> _options;

    public McpSettingsService(
        IPlaygroundApiKeyService keys,
        IMcpAccessService access,
        IDbContextFactory<CatalogDbContext> catalog,
        IOptionsMonitor<McpOptions> options)
    {
        _keys = keys;
        _access = access;
        _catalog = catalog;
        _options = options;
    }

    public bool PlatformEnabled => _options.CurrentValue.Enabled;

    public int KeyMaxDays => Math.Max(1, _options.CurrentValue.KeyMaxDays);

    public async Task<(McpSettings Settings, IReadOnlyList<McpRole> Roles)> GetAsync(Guid tenantId, string connection, CancellationToken ct)
    {
        await McpStore.EnsureSchemaAsync(tenantId, connection, ct);
        return (await McpStore.GetSettingsAsync(connection, ct), await McpStore.ListRolesAsync(connection, ct));
    }

    /// <summary>Saves a change. Switching MCP on needs the notice acknowledged; the admin's name and the time are stored.</summary>
    public async Task<McpProblem?> SaveAsync(
        Guid tenantId, string connection, McpSettingsChange change, string adminName, string adminEmail, CancellationToken ct)
    {
        await McpStore.EnsureSchemaAsync(tenantId, connection, ct);
        var current = await McpStore.GetSettingsAsync(connection, ct);

        if (change.ToolsetsAllowed is { } toolsets && McpToolsets.Unknown(toolsets) is { Count: > 0 } unknown)
            return new McpProblem(StatusCodes.Status400BadRequest, "invalid", "Unknown toolsets: " + string.Join(", ", unknown) + ".");

        if (change.Roles is { } roleIds)
        {
            var known = (await McpStore.ListRolesAsync(connection, ct)).Select(r => r.Id).ToHashSet();
            if (roleIds.Any(id => !known.Contains(id)))
                return new McpProblem(StatusCodes.Status400BadRequest, "invalid", "One or more roles do not exist in this organization.");
        }

        var enabled = change.Enabled ?? current.Enabled;
        var next = current with
        {
            Enabled = enabled,
            ToolsetsAllowed = change.ToolsetsAllowed is null ? current.ToolsetsAllowed : McpToolsets.Clean(change.ToolsetsAllowed),
            ReadOnlyKeys = change.ReadOnlyKeys ?? current.ReadOnlyKeys
        };

        if (enabled && !current.Enabled)
        {
            if (!change.AcknowledgeNotice)
                return new McpProblem(StatusCodes.Status400BadRequest, "notice_not_acknowledged",
                    "Read and acknowledge the notice about data sent to AI providers to switch MCP on.");
            next = next with { AcknowledgedByName = adminName, AcknowledgedByEmail = adminEmail, AcknowledgedAtUtc = DateTime.UtcNow };
        }

        await McpStore.SaveSettingsAsync(connection, next, adminEmail, ct);
        if (change.Roles is { } roles)
            await McpStore.SetRolesAsync(connection, tenantId, roles.Distinct().ToList(), ct);
        _access.Invalidate(tenantId);
        return null;
    }

    public async Task<IReadOnlyList<McpKeyRow>> ListKeysAsync(string connection, CancellationToken ct)
    {
        try
        {
            return await McpStore.ListKeysAsync(connection, ct);
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            return []; // nobody in this organization ever made a key
        }
    }

    /// <summary>Revokes one MCP key (any owner), or every MCP key when <paramref name="keyId"/> is null. Returns how many.</summary>
    public async Task<int> RevokeAsync(Guid tenantId, string connection, Guid? keyId, CancellationToken ct)
    {
        var count = 0;
        foreach (var key in await ListKeysAsync(connection, ct))
        {
            if (keyId is { } id && key.Id != id)
                continue;
            if (await _keys.RevokeAsync(tenantId, connection, key.Email, key.Id, ct))
                count++;
        }

        _access.Invalidate(tenantId);
        return count;
    }

    public async Task<IReadOnlyList<McpActivityRow>> ActivityAsync(string connection, int limit, CancellationToken ct)
    {
        try
        {
            return await McpStore.GetActivityAsync(connection, Math.Clamp(limit, 1, MaxActivity), ct);
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            return [];
        }
    }

    /// <summary>The person's chosen toolsets (defaults when they never chose).</summary>
    public async Task<IReadOnlyList<string>> GetMyToolsetsAsync(Guid tenantId, string connection, string email, CancellationToken ct)
    {
        await McpStore.EnsureSchemaAsync(tenantId, connection, ct);
        return await McpStore.GetUserToolsetsAsync(connection, email, ct) ?? McpToolsets.Defaults;
    }

    public async Task<McpProblem?> SetMyToolsetsAsync(
        Guid tenantId, string connection, string email, IReadOnlyList<string>? toolsets, CancellationToken ct)
    {
        if (toolsets is null)
            return new McpProblem(StatusCodes.Status400BadRequest, "invalid", "toolsets is required.");
        if (McpToolsets.Unknown(toolsets) is { Count: > 0 } unknown)
            return new McpProblem(StatusCodes.Status400BadRequest, "invalid", "Unknown toolsets: " + string.Join(", ", unknown) + ".");

        await McpStore.EnsureSchemaAsync(tenantId, connection, ct);
        await McpStore.SetUserToolsetsAsync(connection, email, McpToolsets.Clean(toolsets), ct);
        return null;
    }

    /// <summary>
    /// The checks for creating an MCP key (design 4.1, 4.4): expiry 1 to <see cref="McpOptions.KeyMaxDays"/> days, MCP on for
    /// EZOFIS and the organization, the person's role has "Use MCP", and only <c>mcp-read</c> keys when the organization
    /// allows read-only keys only. Null when the key may be made.
    /// </summary>
    public async Task<McpProblem?> CheckKeyCreationAsync(
        Guid tenantId, string connection, string email, string scope, int? daysValid, CancellationToken ct)
    {
        // daysValid null: a rotation, which keeps the old key's expiry.
        if (daysValid is { } days && (days < 1 || days > KeyMaxDays))
            return new McpProblem(StatusCodes.Status400BadRequest, "invalid",
                $"MCP keys need an expiry: daysValid must be between 1 and {KeyMaxDays}.");
        if (!PlatformEnabled)
            return new McpProblem(StatusCodes.Status403Forbidden, "mcp_disabled", "MCP is switched off in EZOFIS at the moment.");

        await McpStore.EnsureSchemaAsync(tenantId, connection, ct);
        var settings = await McpStore.GetSettingsAsync(connection, ct);
        if (!settings.Enabled)
            return new McpProblem(StatusCodes.Status403Forbidden, "mcp_disabled",
                "MCP is switched off for your organization. Ask your EZOFIS admin to switch it on.");
        if (!await McpStore.HasPermissionAsync(connection, email, ct))
            return new McpProblem(StatusCodes.Status403Forbidden, "mcp_not_allowed",
                "Your role does not have the \"Use MCP\" permission. Ask your EZOFIS admin.");
        if (settings.ReadOnlyKeys && PlaygroundKeyScope.Normalize(scope) == PlaygroundKeyScope.Mcp)
            return new McpProblem(StatusCodes.Status403Forbidden, "read_only_key",
                "Your organization allows read-only MCP keys only. Choose the mcp-read scope.");
        return null;
    }

    /// <summary>Organization name and environment (<c>live</c> or <c>sandbox</c>) from the catalog.</summary>
    public async Task<(string Name, string Environment)> OrganizationAsync(Guid tenantId, CancellationToken ct)
    {
        await using var db = await _catalog.CreateDbContextAsync(ct);
        var tenant = await db.Tenants.AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => new { t.Name, t.Environment })
            .FirstOrDefaultAsync(ct);
        return tenant is null ? ("", TenantEnvironment.Live) : (tenant.Name, tenant.Environment);
    }
}
