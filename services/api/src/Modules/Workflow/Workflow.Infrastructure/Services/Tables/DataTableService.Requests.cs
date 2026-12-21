using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

public sealed partial class DataTableService
{
    /// <summary>
    /// Rows changed: open requests whose fields follow the table (opted in, as for a master form) get the new values.
    /// Never fails the change, which is already saved.
    /// </summary>
    private async Task RefreshOpenRequestsAsync(NpgsqlConnection connection, Guid tableId)
    {
        try
        {
            if ((await FormTableLinkStore.FormsReadingAsync(connection, tableId, CancellationToken.None)).Count == 0)
                return;
            // Asked for here, not in the constructor: the refresh reads forms, which read tables.
            if (_services?.GetService<IMasterOpenRequestRefreshService>() is { } refresh)
                await refresh.RefreshAsync(SlaDataTable.IdPrefix + tableId.ToString("D"), CancellationToken.None);
        }
        catch (Exception ex)
        {
            _services?.GetService<ILogger<DataTableService>>()?.LogWarning(ex, "Open-request refresh failed for table {TableId}", tableId);
        }
    }
}
