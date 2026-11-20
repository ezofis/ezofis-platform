using Npgsql;
using SaaSApp.Workflow.Application.Forms;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>Master-form access lists: coordinators (superUser), editable users (entryUser), view-only users (viewUser).</summary>
public sealed partial class FormService
{
    /// <summary>
    /// Adds wForm."viewUser" and widens superUser/entryUser to text on tenant DBs created before
    /// Master-form access lists. Idempotent; mirrors scripts/postgres/AddFormAccessUsers.sql.
    /// </summary>
    internal const string FormAccessColumnsSql = """
        DO $$
        BEGIN
            IF to_regclass('dbo."wForm"') IS NOT NULL THEN
                ALTER TABLE dbo."wForm" ADD COLUMN IF NOT EXISTS "viewUser" text NULL;
                IF EXISTS (SELECT 1 FROM information_schema.columns
                           WHERE table_schema = 'dbo' AND table_name = 'wForm'
                             AND column_name = 'superUser' AND data_type <> 'text') THEN
                    ALTER TABLE dbo."wForm" ALTER COLUMN "superUser" TYPE text;
                END IF;
                IF EXISTS (SELECT 1 FROM information_schema.columns
                           WHERE table_schema = 'dbo' AND table_name = 'wForm'
                             AND column_name = 'entryUser' AND data_type <> 'text') THEN
                    ALTER TABLE dbo."wForm" ALTER COLUMN "entryUser" TYPE text;
                END IF;
            END IF;
        END $$;
        """;

    /// <summary>Marker for the schema-ensuring middleware: a row once viewUser exists (or wForm does not exist yet).</summary>
    public const string FormAccessColumnsMarkerSql = """
        SELECT 1
        WHERE to_regclass('dbo."wForm"') IS NULL
           OR EXISTS (SELECT 1 FROM information_schema.columns
                      WHERE table_schema = 'dbo' AND table_name = 'wForm' AND column_name = 'viewUser')
        """;

    public static async Task EnsureFormAccessColumnsAsync(string connectionString, CancellationToken cancellationToken = default)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(FormAccessColumnsSql, connection) { CommandTimeout = 120 };
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private const string NoUserId = "__no-user__";

    private static string AccessUserIdText(Guid? userId) =>
        userId?.ToString("D").ToLowerInvariant() ?? NoUserId;

    private static string InUserList(string column) =>
        $"@AccessUserId = ANY(string_to_array(lower(replace(COALESCE({column}, ''), ' ', '')), ','))";

    /// <summary>SQL expression for the current user's role on form <paramref name="alias"/> (null for non-Master forms). Needs @AccessUserId.</summary>
    private static string AccessRoleSql(string alias = "f") => $"""
        (CASE
            WHEN UPPER(COALESCE({alias}.type, '')) <> 'MASTER' THEN NULL
            WHEN lower({alias}."createdBy") = @AccessUserId THEN '{FormAccessRoles.Owner}'
            WHEN {InUserList($"{alias}.\"superUser\"")} THEN '{FormAccessRoles.Coordinator}'
            WHEN {InUserList($"{alias}.\"entryUser\"")} THEN '{FormAccessRoles.Editor}'
            WHEN {InUserList($"{alias}.\"viewUser\"")} THEN '{FormAccessRoles.Viewer}'
            ELSE '{FormAccessRoles.None}'
        END)
        """;

    private static string HasAccessListsSql(string alias = "f") =>
        $"""(COALESCE({alias}."superUser", '') <> '' OR COALESCE({alias}."entryUser", '') <> '' OR COALESCE({alias}."viewUser", '') <> '')""";

    public async Task<FormAccessResult?> GetAccessAsync(
        string formId,
        Guid? currentUserId,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(formId))
            return null;

        var connectionString = _tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var tenantGuid = _tenantContext.TenantId
            ?? throw new InvalidOperationException("Tenant context is required.");

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        if (!await TableExistsAsync(connection, "wForm", cancellationToken))
            return null;

        var sql = $"""
            SELECT f.id, f.type, {AccessRoleSql()} AS "accessRole", {HasAccessListsSql()} AS "hasAccessLists"
            FROM dbo."wForm" f
            WHERE f.id = @Id AND f."tenantId" = @TenantId AND f."isDeleted" = false;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", formId.Trim());
        cmd.Parameters.AddWithValue("@TenantId", tenantGuid);
        cmd.Parameters.AddWithValue("@AccessUserId", AccessUserIdText(currentUserId));
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        return new FormAccessResult(
            FormId: reader.GetString(0),
            Type: reader.IsDBNull(1) ? null : reader.GetString(1),
            Role: reader.IsDBNull(2) ? null : reader.GetString(2),
            HasAccessLists: !reader.IsDBNull(3) && reader.GetBoolean(3));
    }
}
