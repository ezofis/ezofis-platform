using System.Text.Json;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Api.Services.Portals;

/// <summary>Reads workflows from the caller's tenant database.</summary>
public sealed class PortalWorkflowLookup(ITenantContext tenant, IWorkflowJsonStorageService json) : IPortalWorkflowLookup
{
    public async Task<PortalWorkflowInfo?> GetAsync(string workflowId, CancellationToken cancellationToken)
    {
        if (!Guid.TryParse(workflowId, out var id) || string.IsNullOrEmpty(tenant.ConnectionString))
            return null;

        string name;
        int status;
        await using (var connection = new NpgsqlConnection(tenant.ConnectionString))
        {
            await connection.OpenAsync(cancellationToken);
            await using var command = new NpgsqlCommand(
                """SELECT "Name", "Status" FROM workflow."Workflows" WHERE "Id" = @id AND "IsDeleted" = false""", connection);
            command.Parameters.AddWithValue("id", id);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                return null;
            name = reader.GetString(0);
            status = Convert.ToInt32(reader.GetValue(1));
        }

        var raw = await json.GetWorkflowJsonAsync(id, cancellationToken);
        var allows = false;
        if (!string.IsNullOrWhiteSpace(raw))
        {
            try
            {
                using var doc = JsonDocument.Parse(raw);
                var root = doc.RootElement;
                if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("workflowJson", out var wrapped) && wrapped.ValueKind == JsonValueKind.Object)
                    root = wrapped;
                allows = PortalMasterLookupAccess.StartAllowsPortalUsers(root);
            }
            catch (JsonException)
            {
            }
        }

        return new PortalWorkflowInfo(name, status == (int)WorkflowStatus.Active, allows);
    }
}
