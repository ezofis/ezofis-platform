using SaaSApp.Repository.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Issue #168 (API-002): GET /api/repositories/{id}/items/{itemId}/ticket threw a PostgresException in
/// LoadItemFieldsForTimelineAsync. The items table's column list is matched case-insensitively, but the SELECT
/// quoted the logical name ("Source"), and Postgres treats a quoted name as exact case. A table whose column is
/// spelled differently (e.g. a custom "source" field) passed the check and then failed the query.
/// </summary>
public class RepositoryTicketTimelineColumnsTests
{
    private static HashSet<string> Columns(params string[] names) => new(names, StringComparer.OrdinalIgnoreCase);

    [Fact]
    public void Custom_column_with_other_casing_is_selected_by_its_real_name()
    {
        var (logical, select) = RepositoryItemActivityService.BuildTimelineFieldsSelect(
            Columns("id", "created_at_utc", "source", "MATCHEDSTATUS"));

        Assert.Contains("Source", logical);
        Assert.Contains("MatchedStatus", logical);
        Assert.Contains("\"source\" AS \"Source\"", select);
        Assert.Contains("\"MATCHEDSTATUS\" AS \"MatchedStatus\"", select);
        Assert.DoesNotContain("\"Source\" AS", select);
        Assert.DoesNotContain("\"MatchedStatus\" AS", select);
    }

    [Fact]
    public void Reserved_columns_use_their_snake_case_names_and_keep_logical_aliases()
    {
        var (logical, select) = RepositoryItemActivityService.BuildTimelineFieldsSelect(
            Columns("id", "created_at_utc", "ocr_score", "ai_status", "workflow_instance_id", "created_by"));

        Assert.Equal(new[] { "CreatedAtUtc", "OcrScore", "AiStatus", "WorkflowInstanceId", "CreatedBy" }, logical);
        Assert.Matches("\"?created_at_utc\"? AS \"CreatedAtUtc\"", select);
        Assert.Matches("\"?ocr_score\"? AS \"OcrScore\"", select);
        Assert.Matches("\"?workflow_instance_id\"? AS \"WorkflowInstanceId\"", select);
    }

    [Fact]
    public void Optional_columns_the_table_lacks_are_left_out()
    {
        var (logical, select) = RepositoryItemActivityService.BuildTimelineFieldsSelect(Columns("id", "created_at_utc"));

        Assert.Equal(new[] { "CreatedAtUtc" }, logical);
        Assert.DoesNotContain("Source", select);
        Assert.DoesNotContain("MatchedStatus", select);
    }
}
