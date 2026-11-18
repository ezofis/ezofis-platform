using SaaSApp.Repository.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>What a permanent folder delete removes from the tenant database, and in which order.</summary>
public sealed class RepositoryPurgePlanTests
{
    private static readonly HashSet<string> AllTables =
        RepositoryPurgePlan.ChildTables.Select(t => $"{t.Schema}.{t.Table}").ToHashSet();

    [Fact]
    public void Drops_items_stage_history_and_trigger_function()
    {
        var sql = RepositoryPurgePlan.BuildCleanupSql("items_ab12cd34", "items_ab12cd34_stage", AllTables);

        Assert.Contains("DROP TABLE IF EXISTS repository.items_ab12cd34_history;", sql);
        Assert.Contains("DROP TABLE IF EXISTS repository.items_ab12cd34_stage;", sql);
        Assert.Contains("DROP TABLE IF EXISTS repository.items_ab12cd34;", sql);
        Assert.Contains("DROP FUNCTION IF EXISTS repository.fn_items_ab12cd34_history();", sql);
    }

    [Fact]
    public void Deletes_the_folder_row_last_and_only_when_in_trash()
    {
        var sql = RepositoryPurgePlan.BuildCleanupSql("items_ab12cd34", "items_ab12cd34_stage", AllTables);

        var last = sql[^1];
        Assert.StartsWith("DELETE FROM repository.\"Repositories\"", last);
        Assert.Contains("\"IsDeleted\" = true", last);
        Assert.Contains("\"TenantId\" = @TenantId", last);
        // Items/stage reference the folder row without cascade: they must be dropped before it.
        Assert.True(sql.ToList().IndexOf("DROP TABLE IF EXISTS repository.items_ab12cd34;") < sql.Count - 1);
    }

    [Fact]
    public void Deletes_every_child_table_and_related_links_both_ways()
    {
        var sql = RepositoryPurgePlan.BuildCleanupSql("items_ab12cd34", "items_ab12cd34_stage", AllTables);

        foreach (var (schema, table) in RepositoryPurgePlan.ChildTables)
            Assert.Contains(sql, s => s.StartsWith($"DELETE FROM {schema}.\"{table}\" ", StringComparison.Ordinal));
        Assert.Contains(sql, s => s.Contains("\"RelatedRepositoryId\" = @RepositoryId"));
    }

    [Fact]
    public void Skips_child_tables_the_tenant_does_not_have()
    {
        var sql = RepositoryPurgePlan.BuildCleanupSql(
            "items_ab12cd34", "items_ab12cd34_stage", new HashSet<string> { "repository.RepositoryFields" });

        Assert.Contains(sql, s => s.Contains("repository.\"RepositoryFields\""));
        Assert.DoesNotContain(sql, s => s.Contains("dms."));
        Assert.DoesNotContain(sql, s => s.Contains("\"SignRequests\""));
    }

    [Fact]
    public void Keeps_workflow_history_and_logs()
    {
        var sql = RepositoryPurgePlan.BuildCleanupSql("items_ab12cd34", "items_ab12cd34_stage", AllTables);

        Assert.DoesNotContain(sql, s => s.Contains("workflow.") || s.Contains("ai."));
    }

    [Theory]
    [InlineData("items_ab12cd34; DROP TABLE x", "items_ab12cd34_stage")]
    [InlineData("items_ab12cd34", "other_stage")]
    [InlineData("users", "items_ab12cd34_stage")]
    public void Rejects_table_names_that_are_not_folder_tables(string items, string stage) =>
        Assert.Throws<InvalidOperationException>(() => RepositoryPurgePlan.BuildCleanupSql(items, stage, AllTables));

    [Fact]
    public void DistinctFiles_deletes_each_stored_file_once_and_uses_folder_storage_when_missing()
    {
        var folderStorage = Guid.NewGuid();
        var onedrive = Guid.NewGuid();
        var rows = new (string?, Guid?)[]
        {
            ("t/r/a.pdf", folderStorage),
            ("t/r/a.pdf", folderStorage), // history row of the same version
            ("t/r/a.pdf", onedrive),      // same path on another storage is another file
            ("t/r/b.pdf", null),
            ("", folderStorage),
            (null, onedrive),
        };

        var files = RepositoryPurgePlan.DistinctFiles(rows, folderStorage);

        Assert.Equal(3, files.Count);
        Assert.Contains(("t/r/a.pdf", folderStorage), files);
        Assert.Contains(("t/r/a.pdf", onedrive), files);
        Assert.Contains(("t/r/b.pdf", folderStorage), files);
    }
}
