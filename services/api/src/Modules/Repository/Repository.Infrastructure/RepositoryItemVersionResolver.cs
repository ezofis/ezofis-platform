using Npgsql;
using NpgsqlTypes;
using SaaSApp.Repository.Infrastructure.Storage;

namespace SaaSApp.Repository.Infrastructure;

internal static class RepositoryItemVersionResolver
{
    public static async Task EnsureFileVersionColumnAsync(
        NpgsqlConnection connection,
        string itemsTableName,
        CancellationToken cancellationToken)
    {
        if (!RepositorySqlHelper.IsValidItemsTableName(itemsTableName))
            return;

        var tableColumns = await RepositoryItemTableColumns.LoadAsync(connection, itemsTableName, cancellationToken);
        if (RepositoryItemTableColumns.Has(tableColumns, "FileVersion"))
            return;

        var sql = $"ALTER TABLE repository.{itemsTableName} ADD COLUMN IF NOT EXISTS file_version integer NOT NULL DEFAULT 1;";

        await using var cmd = new NpgsqlCommand(sql, connection);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>
    /// Next version for the same repository folder + file name (1 = first upload). The folder is the
    /// leaf of the folder-structure values, so "same folder + same name" is "same folder-structure
    /// values + same file name". Matching is <see cref="RepositoryItemVersionMatcher"/>.
    /// <paramref name="excludeItemId"/> leaves out the item being refiled itself.
    /// </summary>
    public static async Task<int> ResolveNextFileVersionAsync(
        NpgsqlConnection connection,
        string itemsTableName,
        Guid tenantId,
        Guid repositoryId,
        Guid? folderId,
        string fileName,
        CancellationToken cancellationToken,
        Guid? excludeItemId = null,
        NpgsqlTransaction? transaction = null)
    {
        await EnsureFileVersionColumnAsync(connection, itemsTableName, cancellationToken);

        var tableColumns = await RepositoryItemTableColumns.LoadAsync(connection, itemsTableName, cancellationToken);
        if (!RepositoryItemTableColumns.Has(tableColumns, "FileVersion"))
            return 1;

        var baseFileName = RepositoryFilePathHelper.GetBaseFileName(fileName);
        if (string.IsNullOrWhiteSpace(baseFileName))
            return 1;

        // ILIKE prefix (escaped) narrows the rows; the exact match is done in C#. The old
        // "file_name LIKE stem_v%" let '_' in names like INV_1 match any character, and was
        // case-sensitive although OneDrive / Google Drive paths are not.
        var table = RepositorySqlHelper.QualifiedItemsTable(itemsTableName);
        var sql = $"""
            SELECT file_name, file_version
            FROM {table}
            WHERE tenant_id = @TenantId
              AND repository_id = @RepositoryId
              AND is_deleted = false
              AND file_name ILIKE @StemPrefix ESCAPE '\'
              AND (@ExcludeItemId IS NULL OR id <> @ExcludeItemId)
              AND (
                    (@FolderId IS NULL AND folder_id IS NULL)
                 OR folder_id = @FolderId
              );
            """;

        await using var cmd = new NpgsqlCommand(sql, connection, transaction);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@StemPrefix", RepositoryItemVersionMatcher.BuildStemPrefixPattern(baseFileName));
        // Explicit NpgsqlDbType.Uuid (not AddWithValue): @FolderId / @ExcludeItemId are also used in a
        // bare "IS NULL" test with no column context, where Postgres cannot infer the type (42P08).
        cmd.Parameters.Add(new NpgsqlParameter("FolderId", NpgsqlDbType.Uuid)
        {
            Value = (object?)folderId ?? DBNull.Value
        });
        cmd.Parameters.Add(new NpgsqlParameter("ExcludeItemId", NpgsqlDbType.Uuid)
        {
            Value = (object?)excludeItemId ?? DBNull.Value
        });

        var rows = new List<(string? FileName, int? FileVersion)>();
        await using (var reader = await cmd.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
            {
                rows.Add((
                    reader.IsDBNull(0) ? null : reader.GetString(0),
                    reader.IsDBNull(1) ? null : Convert.ToInt32(reader.GetValue(1))));
            }
        }

        return RepositoryItemVersionMatcher.NextVersion(rows, baseFileName);
    }
}
