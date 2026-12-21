using Npgsql;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

public sealed class UserEmailLookup : IUserEmailLookup
{
    private readonly ITenantContext _tenantContext;

    public UserEmailLookup(ITenantContext tenantContext)
    {
        _tenantContext = tenantContext;
    }

    public async Task<IReadOnlyDictionary<Guid, string>> GetEmailsAsync(
        IEnumerable<Guid> userIds,
        CancellationToken cancellationToken = default)
    {
        var profiles = await GetProfilesAsync(userIds, cancellationToken);
        return profiles.ToDictionary(kv => kv.Key, kv => kv.Value.Email, EqualityComparer<Guid>.Default);
    }

    public async Task<IReadOnlyDictionary<Guid, UserProfileLookupDto>> GetProfilesAsync(
        IEnumerable<Guid> userIds,
        CancellationToken cancellationToken = default)
    {
        var ids = userIds.Where(id => id != Guid.Empty).Distinct().ToList();
        if (ids.Count == 0)
            return new Dictionary<Guid, UserProfileLookupDto>();

        var connectionString = _tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        return await ReadProfilesAsync(connection, ids, cancellationToken);
    }

    /// <summary>
    /// Reads profiles on a connection the caller already opened, so one request needs only one connection.
    /// Ids must already be distinct and non-empty Guids.
    /// </summary>
    internal static async Task<Dictionary<Guid, UserProfileLookupDto>> ReadProfilesAsync(
        NpgsqlConnection connection,
        IReadOnlyCollection<Guid> ids,
        CancellationToken cancellationToken)
    {
        var map = new Dictionary<Guid, UserProfileLookupDto>();
        if (ids.Count == 0)
            return map;

        const string sql = """
            SELECT "Id", "Email", "DisplayName", "FirstName", "LastName", "Role"
            FROM users."Users"
            WHERE "IsDeleted" = false AND "Id" = ANY(@Ids);
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Ids", ids.ToArray());
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var id = reader.GetGuid(0);
            var email = reader.GetString(1);
            var displayName = reader.IsDBNull(2) ? email : reader.GetString(2);
            var firstName = reader.IsDBNull(3) ? null : reader.GetString(3);
            var lastName = reader.IsDBNull(4) ? null : reader.GetString(4);
            var role = reader.IsDBNull(5) ? null : reader.GetString(5);
            map[id] = new UserProfileLookupDto(email, displayName, firstName, lastName, role);
        }

        return map;
    }
}
