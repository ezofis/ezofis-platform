using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Services;

/// <summary>
/// Published (Status = Active) workflows that are not deleted and whose <c>RepositoryId</c> ("Initiate using" in the workflow
/// settings) is the repository. workflow."Workflows"."RepositoryId" is text (GUID or a legacy number), compared lower-case.
/// </summary>
public sealed class RepositoryAutomationService : IRepositoryAutomationService
{
    /// <summary>workflow."Workflows"."Status" for a published workflow (WorkflowStatus.Active).</summary>
    internal const int ActiveStatus = 1;

    private readonly ITenantConnectionProvider _connectionProvider;

    public RepositoryAutomationService(ITenantConnectionProvider connectionProvider) => _connectionProvider = connectionProvider;

    public async Task<IReadOnlyDictionary<Guid, IReadOnlyList<RepositoryAutomationDto>>> ListAsync(
        IReadOnlyCollection<Guid> repositoryIds,
        CancellationToken cancellationToken = default)
    {
        var result = repositoryIds.Distinct().ToDictionary(id => id, _ => new List<RepositoryAutomationDto>());
        if (result.Count == 0)
            return Freeze(result);

        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        await using (var exists = new NpgsqlCommand(
            "SELECT 1 FROM information_schema.tables WHERE table_schema = 'workflow' AND table_name = 'Workflows';", connection))
        {
            if (await exists.ExecuteScalarAsync(cancellationToken) is null)
                return Freeze(result);
        }

        const string sql = """
            SELECT "Id", "Name", lower(trim("RepositoryId"::text))
            FROM workflow."Workflows"
            WHERE "IsDeleted" = false AND "Status" = @Active AND lower(trim("RepositoryId"::text)) = ANY(@Ids)
            ORDER BY "Name";
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Active", ActiveStatus);
        cmd.Parameters.AddWithValue("@Ids", result.Keys.Select(id => id.ToString("D")).ToArray());
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            if (!Guid.TryParse(reader.GetString(2), out var repositoryId) || !result.TryGetValue(repositoryId, out var list))
                continue;
            list.Add(new RepositoryAutomationDto(RepositoryAutomationKinds.Workflow, reader.GetGuid(0), reader.GetString(1)));
        }

        return Freeze(result);
    }

    private static IReadOnlyDictionary<Guid, IReadOnlyList<RepositoryAutomationDto>> Freeze(Dictionary<Guid, List<RepositoryAutomationDto>> map) =>
        map.ToDictionary(kv => kv.Key, kv => (IReadOnlyList<RepositoryAutomationDto>)kv.Value);
}
