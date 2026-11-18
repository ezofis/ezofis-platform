namespace SaaSApp.Repository.Infrastructure.Services;

/// <summary>
/// What a permanent folder delete removes from the tenant database, in order. Kept apart from
/// <see cref="RepositoryTrashService"/> so the list can be unit tested.
///
/// Removed: the folder's rows in repository.* (fields, folders, comments, metadata history, timeline, related
/// links in both directions, security, PII settings, saved views, share recipients, sign requests, storage
/// switches), dms.* folder config / staging / document-workflow links, the items, stage and history tables and the
/// history trigger function, and last the repository."Repositories" row.
///
/// Kept on purpose: workflow.* run history and ai.agent_request_logs (audit/log data about past runs).
/// </summary>
internal static class RepositoryPurgePlan
{
    /// <summary>Child tables keyed by "RepositoryId" (schema, table). Child-of-child rows go by ON DELETE CASCADE.</summary>
    internal static readonly (string Schema, string Table)[] ChildTables =
    [
        ("repository", "ItemComments"),
        ("repository", "ItemMetadataHistory"),
        ("repository", "ItemRelatedDocuments"),
        ("repository", "ItemTimelineEvents"),
        ("repository", "DocumentSecurityRules"),
        ("repository", "FolderSecurityPolicies"),
        ("repository", "RepositoryPiiConfigurations"),
        ("repository", "SavedViews"),
        ("repository", "ShareRecipients"),
        ("repository", "SignRequests"),
        ("repository", "StorageSwitches"),
        ("repository", "RepositoryFields"),
        ("repository", "Folders"),
        ("dms", "RepositoryFolderConfig"),
        ("dms", "StagingItems"),
        ("dms", "DocumentWorkflowLink"),
    ];

    /// <summary>
    /// SQL statements (parameter <c>@RepositoryId</c>, <c>@TenantId</c>) for the database part of a purge.
    /// Only tables in <paramref name="existingTables"/> ("schema.Table") are touched, so older tenants without
    /// a table still purge. Throws on table names that are not this module's own items/stage names.
    /// </summary>
    internal static IReadOnlyList<string> BuildCleanupSql(
        string itemsTable,
        string stageTable,
        IReadOnlySet<string> existingTables)
    {
        if (!RepositorySqlHelper.IsValidItemsTableName(itemsTable))
            throw new InvalidOperationException($"Invalid items table name '{itemsTable}'.");
        if (!RepositorySqlHelper.IsValidStageTableName(stageTable))
            throw new InvalidOperationException($"Invalid stage table name '{stageTable}'.");

        var items = itemsTable.ToLowerInvariant();
        var stage = stageTable.ToLowerInvariant();
        var history = $"{items}_history";

        var sql = new List<string>();
        foreach (var (schema, table) in ChildTables)
        {
            if (!existingTables.Contains($"{schema}.{table}"))
                continue;
            var where = table == "ItemRelatedDocuments"
                ? "\"RepositoryId\" = @RepositoryId OR \"RelatedRepositoryId\" = @RepositoryId"
                : "\"RepositoryId\" = @RepositoryId";
            sql.Add($"DELETE FROM {schema}.\"{table}\" WHERE {where};");
        }

        // The items/stage tables reference repository."Repositories" (no cascade), so they go before the row.
        sql.Add($"DROP TABLE IF EXISTS repository.{history};");
        sql.Add($"DROP TABLE IF EXISTS repository.{stage};");
        sql.Add($"DROP TABLE IF EXISTS repository.{items};");
        sql.Add($"DROP FUNCTION IF EXISTS repository.fn_{items}_history();");
        sql.Add("DELETE FROM repository.\"Repositories\" WHERE \"Id\" = @RepositoryId AND \"TenantId\" = @TenantId AND \"IsDeleted\" = true;");
        return sql;
    }

    /// <summary>One delete per stored file: versions and history rows often point at the same path.</summary>
    internal static IReadOnlyList<(string FilePath, Guid StorageProviderId)> DistinctFiles(
        IEnumerable<(string? FilePath, Guid? StorageProviderId)> rows, Guid folderStorageProviderId) =>
        rows
            .Where(r => !string.IsNullOrWhiteSpace(r.FilePath))
            .Select(r => (FilePath: r.FilePath!.Trim(), StorageProviderId: r.StorageProviderId ?? folderStorageProviderId))
            .Distinct()
            .OrderBy(r => r.FilePath, StringComparer.Ordinal)
            .ToList();
}
