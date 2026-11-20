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

        // The table was created with signature_data varchar(4000); a drawn PNG needs more room.
        await using (var widen = new NpgsqlCommand(
            $"""
            DO $$
            BEGIN
              IF EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'workflow'
                  AND table_name = '{table["workflow.".Length..]}'
                  AND column_name = 'signature_data'
                  AND data_type <> 'text')
              THEN
                ALTER TABLE {table} ALTER COLUMN signature_data TYPE text;
              END IF;
            END $$;
            """,
            connection))
        {
            await widen.ExecuteNonQueryAsync(cancellationToken);
        }

        Guid id;
        await using (var insert = new NpgsqlCommand(
            $"""
            INSERT INTO {table}
                (tenant_id, workflow_instance_id, step_instance_id, file_name, signed_by, signature_data, created_by)
            VALUES (@TenantId, @InstanceId, NULL, @FileName, @UserId, @Data, @UserId)
            RETURNING id;
            """,
            connection))
        {
            insert.Parameters.AddWithValue("@TenantId", tenantId.Value);
            insert.Parameters.AddWithValue("@InstanceId", instanceId);
            insert.Parameters.AddWithValue("@FileName", $"signature - {action}.png");
            insert.Parameters.AddWithValue("@UserId", userId);
            insert.Parameters.AddWithValue("@Data", base64);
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
}

public sealed record AddActionSignatureRequest(string? Action, string? ImageDataUrl);
