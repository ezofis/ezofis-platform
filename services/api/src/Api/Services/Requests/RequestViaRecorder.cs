using System.Security.Claims;
using Npgsql;
using SaaSApp.Api.Middleware;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Api.Services.Playground;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services.Requests;

/// <summary>How a call came in when it was made with a key: <c>mcp</c> (the EZOFIS MCP server) or <c>api</c> (a public-API key).</summary>
public sealed record RequestVia(string Via, string? Client, string? KeyHint, string? Tool)
{
    public const string Mcp = McpCallContext.ViaMcp;
    public const string Api = "api";

    /// <summary>From <c>HttpContext.Items</c> (set by <c>PlaygroundApiKeyMiddleware</c>, #668); null for a browser call.</summary>
    public static RequestVia? From(HttpContext context)
    {
        if (McpCallContext.From(context) is { } call)
            return new RequestVia(Mcp, call.Client, call.KeyHint, call.Tool);
        if (context.Items.TryGetValue(PlaygroundApiKeyMiddleware.PassItemKey, out var value) && value is PlaygroundKeyPass pass)
            return new RequestVia(Api, null, pass.Key.KeyHint, null);
        return null;
    }
}

/// <summary>
/// N-06 writer: request history says "via MCP (client, key …)" for the steps a key call wrote. Before the action the
/// controller takes the database clock (<see cref="BeginAsync"/>); after it succeeded, every transaction row of the request
/// that this person created or acted on since then is recorded in <c>mcp.request_via</c>, which the history read joins.
/// Browser calls cost nothing: <see cref="BeginAsync"/> returns null and <see cref="RecordAsync"/> does nothing.
/// Recording never fails the action: errors are logged.
/// </summary>
public sealed class RequestViaRecorder
{
    private readonly ITenantProvider _tenantProvider;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IWorkflowRepository _workflows;
    private readonly ILogger<RequestViaRecorder> _logger;

    public RequestViaRecorder(
        ITenantProvider tenantProvider,
        ITenantConnectionProvider connectionProvider,
        IWorkflowRepository workflows,
        ILogger<RequestViaRecorder> logger)
    {
        _tenantProvider = tenantProvider;
        _connectionProvider = connectionProvider;
        _workflows = workflows;
        _logger = logger;
    }

    /// <summary>The start mark of a key call (database clock), or null when the call is not made with a key.</summary>
    public async Task<RequestViaMark?> BeginAsync(HttpContext context, CancellationToken ct)
    {
        if (RequestVia.From(context) is not { } via)
            return null;
        try
        {
            var (connection, _) = await ReadyAsync(ct);
            if (connection is null)
                return null;
            await using var conn = new NpgsqlConnection(connection);
            await conn.OpenAsync(ct);
            await using var cmd = new NpgsqlCommand("SELECT clock_timestamp()", conn);
            var since = (DateTime)(await cmd.ExecuteScalarAsync(ct))!;
            return new RequestViaMark(via, since, UserId(context.User));
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Could not start the via-record for a key call.");
            return null;
        }
    }

    /// <summary>Records the rows of these requests written since <paramref name="mark"/>. <paramref name="workflowId"/> when known.</summary>
    public async Task RecordAsync(RequestViaMark? mark, IEnumerable<Guid> instanceIds, Guid? workflowId = null, CancellationToken ct = default)
    {
        if (mark is null || mark.UserId is not { } userId)
            return;
        try
        {
            var (connection, _) = await ReadyAsync(CancellationToken.None);
            if (connection is null)
                return;
            await using var conn = new NpgsqlConnection(connection);
            await conn.OpenAsync(CancellationToken.None);
            foreach (var instanceId in instanceIds.Distinct())
            {
                var wf = workflowId ?? (await _workflows.GetInstanceByIdAsync(instanceId, CancellationToken.None))?.WorkflowId;
                if (wf is not { } wfId || wfId == Guid.Empty)
                    continue;
                var suffix = wfId.ToString("N")[..8];
                var sql = $"""
                    INSERT INTO mcp.request_via ("WorkflowId", "TransactionRowId", "InstanceId", "UserId", "Via", "Client", "KeyHint", "Tool")
                    SELECT @wf, t.id, t.workflow_instance_id, @user, @via, @client, @hint, @tool
                      FROM workflow.transaction_{suffix} t
                     WHERE t.workflow_instance_id = @instance
                       AND ((t.modified_by = @user AND t.modified_at >= @since)
                         OR (t.created_by = @user AND t.created_at >= @since))
                    ON CONFLICT ("WorkflowId", "TransactionRowId") DO NOTHING
                    """;
                await using var cmd = new NpgsqlCommand(sql, conn);
                cmd.Parameters.AddWithValue("@wf", wfId);
                cmd.Parameters.AddWithValue("@instance", instanceId);
                cmd.Parameters.AddWithValue("@user", userId);
                cmd.Parameters.AddWithValue("@since", mark.Since);
                cmd.Parameters.AddWithValue("@via", mark.Via.Via);
                cmd.Parameters.AddWithValue("@client", (object?)mark.Via.Client ?? DBNull.Value);
                cmd.Parameters.AddWithValue("@hint", (object?)mark.Via.KeyHint ?? DBNull.Value);
                cmd.Parameters.AddWithValue("@tool", (object?)mark.Via.Tool ?? DBNull.Value);
                try
                {
                    await cmd.ExecuteNonQueryAsync(CancellationToken.None);
                }
                catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
                {
                    // The workflow has no transaction table (nothing to tag).
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Could not record the via-history for a key call.");
        }
    }

    private async Task<(string? Connection, Guid TenantId)> ReadyAsync(CancellationToken ct)
    {
        var tenantId = _tenantProvider.GetTenantId();
        var connection = _connectionProvider.ConnectionString;
        if (tenantId is null || string.IsNullOrWhiteSpace(connection))
            return (null, Guid.Empty);
        await TenantScript.EnsureAsync(TenantScript.RequestApiTables, tenantId.Value, connection, ct);
        return (connection, tenantId.Value);
    }

    private static Guid? UserId(ClaimsPrincipal user)
    {
        var sub = user.FindFirstValue(ClaimTypes.NameIdentifier) ?? user.FindFirstValue("sub");
        return Guid.TryParse(sub, out var id) && id != Guid.Empty ? id : null;
    }
}

/// <summary>Start of a key call: how it came in, the database clock and the person.</summary>
public sealed record RequestViaMark(RequestVia Via, DateTime Since, Guid? UserId);
