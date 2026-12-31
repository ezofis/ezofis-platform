using Npgsql;
using SaaSApp.Workflow.Domain.Entities;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// "All users" on a workflow step: every user of the workflow's organization, external (guest) users excluded,
/// looked up live so that people added after the workflow was saved are included.
/// </summary>
public static class WorkflowAllUsers
{
    /// <summary>
    /// SQL condition: the workflow has an "All users" step and the user is a member of its organization.
    /// </summary>
    /// <param name="workflow">Alias of workflow."Workflows" in the outer query.</param>
    /// <param name="userParameter">Name of the user id parameter, such as "@UserId".</param>
    public static string CanSeeSql(string workflow, string userParameter) => $"""
        EXISTS (
            SELECT 1
            FROM workflow."WorkflowSteps" alls
            JOIN users."Users" allu ON allu."Id" = {userParameter} AND allu."TenantId" = {workflow}."TenantId"
            WHERE alls."WorkflowId" = {workflow}."Id"
              AND alls."ApproversJson" LIKE '%"{WorkflowStep.AllUsersApprover}"%'
              AND allu."IsDeleted" = false
              AND allu."Role" <> 'ExternalUser')
        """;

    /// <summary>The users an "All users" step of this workflow stands for right now.</summary>
    public static async Task<IReadOnlyList<Guid>> ListAsync(
        NpgsqlConnection connection,
        Guid workflowId,
        CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT u."Id"
            FROM users."Users" u
            JOIN workflow."Workflows" w ON w."Id" = @WorkflowId AND w."TenantId" = u."TenantId"
            WHERE u."IsDeleted" = false AND u."Role" <> 'ExternalUser'
            ORDER BY u."DisplayName", u."Id";
            """;
        var users = new List<Guid>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            users.Add(reader.GetGuid(0));
        return users;
    }
}
