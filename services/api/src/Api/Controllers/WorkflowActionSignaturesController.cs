using System.Security.Claims;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Signatures drawn when an action's connection has "Signature" switched on
/// (workflow builder → Connections &amp; routing). Stored per request in
/// <c>workflow.workflow_signatures_{suffix}</c>.
/// </summary>
[ApiController]
[Route("api/workflows/{workflowId:guid}/instances/{instanceId:guid}/action-signatures")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class WorkflowActionSignaturesController : ControllerBase
{
    private const string PngPrefix = "data:image/png;base64,";
    private const int MaxBase64Length = 400_000; // ~300 KB image

    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly ITenantProvider _tenantProvider;
    private readonly IWorkflowSecurityService _workflowSecurity;

    public WorkflowActionSignaturesController(
        ITenantConnectionProvider connectionProvider,
        ITenantProvider tenantProvider,
        IWorkflowSecurityService workflowSecurity)
    {
        _connectionProvider = connectionProvider;
        _tenantProvider = tenantProvider;
        _workflowSecurity = workflowSecurity;
    }

    [HttpPost]
    [ProducesResponseType(StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<IActionResult> Add(
        Guid workflowId,
        Guid instanceId,
        [FromBody] AddActionSignatureRequest request,
        CancellationToken cancellationToken)
    {
        var sub = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub");
        var tenantId = _tenantProvider.GetTenantId();
        var connectionString = _connectionProvider.ConnectionString;
        if (!Guid.TryParse(sub, out var userId) || tenantId == null || string.IsNullOrEmpty(connectionString))
            return Unauthorized();

        var image = request.ImageDataUrl?.Trim() ?? string.Empty;
        if (!image.StartsWith(PngPrefix, StringComparison.OrdinalIgnoreCase))
            return BadRequest(new { error = "The signature must be a PNG image." });
        var base64 = image[PngPrefix.Length..];
        if (base64.Length == 0 || base64.Length > MaxBase64Length)
            return BadRequest(new { error = "The signature image is empty or too large." });
        try
        {
            _ = Convert.FromBase64String(base64);
        }
        catch (FormatException)
        {
            return BadRequest(new { error = "The signature image is not valid." });
        }

        if (!await _workflowSecurity.CanAccessWorkflowAsync(workflowId, userId, cancellationToken))
            return Forbid();

        var action = Regex.Replace(request.Action?.Trim() ?? "action", @"[^\w\- ]", string.Empty);
        if (string.IsNullOrWhiteSpace(action))
            action = "action";
        var table = $"workflow.workflow_signatures_{workflowId.ToString("N")[..8]}";

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        try
        {
            await EnsureColumnsAsync(connection, table, cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState == "42P01")
        {
            return BadRequest(new { error = "This workflow has no signature table yet." });
        }

        Guid id;
        await using (var insert = new NpgsqlCommand(
            $"""
            INSERT INTO {table}
                (tenant_id, workflow_instance_id, step_instance_id, file_name, signed_by, signature_data, created_by,
                 stage_name, action_name)
            VALUES (@TenantId, @InstanceId, NULL, @FileName, @UserId, @Data, @UserId, @Stage, @Action)
            RETURNING id;
            """,
            connection))
        {
            insert.Parameters.AddWithValue("@TenantId", tenantId.Value);
            insert.Parameters.AddWithValue("@InstanceId", instanceId);
            insert.Parameters.AddWithValue("@FileName", $"signature - {action}.png");
            insert.Parameters.AddWithValue("@UserId", userId);
            insert.Parameters.AddWithValue("@Data", base64);
            insert.Parameters.AddWithValue("@Stage", (object?)Truncate(request.Stage) ?? DBNull.Value);
            insert.Parameters.AddWithValue("@Action", (object?)Truncate(request.Action) ?? DBNull.Value);
            try
            {
                id = (Guid)(await insert.ExecuteScalarAsync(cancellationToken))!;
            }
            catch (PostgresException ex) when (ex.SqlState == "42P01")
            {
                return BadRequest(new { error = "This workflow has no signature table yet." });
            }
        }

        return StatusCode(StatusCodes.Status201Created, new { id });
    }

    /// <summary>Signatures given on this request's actions, oldest first.</summary>
    [HttpGet]
    [ProducesResponseType(typeof(IReadOnlyList<ActionSignatureDto>), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<IActionResult> List(Guid workflowId, Guid instanceId, CancellationToken cancellationToken)
    {
        var sub = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub");
        var tenantId = _tenantProvider.GetTenantId();
        var connectionString = _connectionProvider.ConnectionString;
        if (!Guid.TryParse(sub, out var userId) || tenantId == null || string.IsNullOrEmpty(connectionString))
            return Unauthorized();
        if (!await _workflowSecurity.CanAccessWorkflowAsync(workflowId, userId, cancellationToken))
            return Forbid();

        var table = $"workflow.workflow_signatures_{workflowId.ToString("N")[..8]}";
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        try
        {
            await EnsureColumnsAsync(connection, table, cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState == "42P01")
        {
            return Ok(Array.Empty<ActionSignatureDto>());
        }

        var list = new List<ActionSignatureDto>();
        await using var select = new NpgsqlCommand(
            $"""
            SELECT s.id, s.stage_name, s.action_name, s.file_name, s.signed_by, s.signed_at_utc, s.signature_data,
                   u."Email", COALESCE(NULLIF(u."DisplayName", ''), NULLIF(TRIM(CONCAT(u."FirstName", ' ', u."LastName")), ''))
            FROM {table} s
            LEFT JOIN users."Users" u ON u."Id" = s.signed_by
            WHERE s.tenant_id = @TenantId AND s.workflow_instance_id = @InstanceId AND s.is_deleted = false
              AND s.signature_data IS NOT NULL
            ORDER BY s.signed_at_utc;
            """,
            connection);
        select.Parameters.AddWithValue("@TenantId", tenantId.Value);
        select.Parameters.AddWithValue("@InstanceId", instanceId);
        await using var reader = await select.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var action = reader.IsDBNull(2) ? ActionFromFileName(reader.GetString(3)) : reader.GetString(2);
            list.Add(new ActionSignatureDto(
                reader.GetGuid(0),
                reader.IsDBNull(1) ? null : reader.GetString(1),
                action,
                reader.GetGuid(4),
                reader.IsDBNull(7) ? null : reader.GetString(7),
                reader.IsDBNull(8) ? null : reader.GetString(8),
                reader.GetFieldValue<DateTime>(5),
                PngPrefix + reader.GetString(6)));
        }
        return Ok(list);
    }

    // Older tables: signature_data was varchar(4000) (too small for a PNG) and had no stage/action columns.
    private static async Task EnsureColumnsAsync(NpgsqlConnection connection, string table, CancellationToken cancellationToken)
    {
        var name = table["workflow.".Length..];
        await using var cmd = new NpgsqlCommand(
            $"""
            DO $$
            BEGIN
              IF EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'workflow' AND table_name = '{name}'
                  AND column_name = 'signature_data' AND data_type <> 'text')
              THEN
                ALTER TABLE {table} ALTER COLUMN signature_data TYPE text;
              END IF;
            END $$;
            ALTER TABLE {table} ADD COLUMN IF NOT EXISTS stage_name varchar(256) NULL;
            ALTER TABLE {table} ADD COLUMN IF NOT EXISTS action_name varchar(256) NULL;
            """,
            connection);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static string? Truncate(string? value)
    {
        var v = value?.Trim();
        return string.IsNullOrEmpty(v) ? null : v.Length > 256 ? v[..256] : v;
    }

    private static string? ActionFromFileName(string fileName)
    {
        const string prefix = "signature - ";
        return fileName.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) && fileName.EndsWith(".png", StringComparison.OrdinalIgnoreCase)
            ? fileName[prefix.Length..^4]
            : null;
    }
}

public sealed record AddActionSignatureRequest(string? Action, string? ImageDataUrl, string? Stage = null);

public sealed record ActionSignatureDto(
    Guid Id,
    string? Stage,
    string? Action,
    Guid SignedBy,
    string? SignedByEmail,
    string? SignedByName,
    DateTime SignedAtUtc,
    string ImageDataUrl);
