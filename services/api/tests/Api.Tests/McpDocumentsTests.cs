using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.SharedKernel.Audit;

namespace SaaSApp.Api.Tests;

/// <summary>
/// MCP slice S8a (Documents): retention bulk dry run (N-16), dry runs outside the destructive limit, "via MCP" on the
/// document timeline (N-06) and repository automations (N-11).
/// </summary>
public class McpDocumentsTests
{
    private static readonly Guid Repo = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid Item = Guid.Parse("22222222-2222-2222-2222-222222222222");

    private static RetentionApprovalDto Approval(Guid id, string action, string? item = "a.pdf") =>
        new(id, Repo, "Invoices", Guid.NewGuid(), item, Guid.NewGuid(), "Seven years", action, RetentionApprovalStatuses.Pending,
            DateTime.UtcNow, null, null, null);

    // ---- N-16: retention bulk dry run ----

    [Fact]
    public void Bulk_preview_counts_pending_actions_and_puts_deletes_first()
    {
        var hide = Approval(Guid.NewGuid(), RetentionActions.Archive, "keep.pdf");
        var delete = Approval(Guid.NewGuid(), RetentionActions.PermanentDelete, "gone.pdf");
        var bin = Approval(Guid.NewGuid(), RetentionActions.SoftDelete, "bin.pdf");
        var unknown = Guid.NewGuid();

        var p = RetentionBulkPreview.Build([hide.Id, delete.Id, bin.Id, unknown], "approve", [hide, delete, bin]);

        Assert.True(p.DryRun);
        Assert.Equal((4, 3, 1, 1), (p.Requested, p.Pending, p.NotPending, p.PermanentDeletes));
        Assert.Equal(new Dictionary<string, int> { ["archive"] = 1, ["permanent_delete"] = 1, ["soft_delete"] = 1 }, p.ByAction);
        Assert.Equal(delete.Id, p.FirstIds[0]);
        Assert.Equal("gone.pdf (Invoices)", p.FirstNames[0]);
        Assert.Equal([unknown], p.NotPendingIds);
    }

    [Fact]
    public void Bulk_preview_of_a_rejection_deletes_nothing()
    {
        var delete = Approval(Guid.NewGuid(), RetentionActions.PermanentDelete);

        var p = RetentionBulkPreview.Build([delete.Id], "reject", [delete]);

        Assert.Equal(0, p.PermanentDeletes);
        Assert.Equal(new Dictionary<string, int> { ["keep"] = 1 }, p.ByAction);
    }

    [Fact]
    public void Bulk_preview_names_at_most_ten()
    {
        var many = Enumerable.Range(0, 25).Select(_ => Approval(Guid.NewGuid(), RetentionActions.PermanentDelete)).ToList();

        var p = RetentionBulkPreview.Build(many.Select(a => a.Id).ToList(), "approve", many);

        Assert.Equal(25, p.PermanentDeletes);
        Assert.Equal(RetentionBulkPreview.First, p.FirstIds.Count);
    }

    [Fact]
    public void A_bulk_dry_run_can_name_ids_and_decision_in_the_query()
    {
        var a = Guid.NewGuid();
        var b = Guid.NewGuid();
        var query = new QueryCollection(new Dictionary<string, Microsoft.Extensions.Primitives.StringValues>
        {
            ["ids"] = $"{a}, {b},not-an-id",
            ["decision"] = "approve",
        });

        var request = RetentionController.FromQuery(query);

        Assert.Equal([a, b], request.Ids);
        Assert.Equal("approve", request.Decision);
    }

    // ---- dry runs and the destructive limit ----

    private static HttpRequest Request(string query)
    {
        var context = new DefaultHttpContext();
        context.Request.QueryString = new QueryString(query);
        return context.Request;
    }

    [Theory]
    [InlineData("DELETE", "/api/repositories/{id}/permanent", "?dry_run=true", true)]
    [InlineData("POST", "/api/retention/approvals/bulk", "?dry_run=TRUE&ids=x", true)]
    [InlineData("DELETE", "/api/repositories/{id}/permanent", "", false)]
    [InlineData("DELETE", "/api/repositories/{id}/permanent", "?dry_run=false", false)]
    // A route that does not honour dry_run still counts, whatever the query says.
    [InlineData("POST", "/api/repositories/{id}/items/{itemId}/delete-permanently", "?dry_run=true", false)]
    public void Only_routes_that_honour_dry_run_skip_the_destructive_count(string method, string route, string query, bool dryRun)
    {
        var r = new McpRoute(method, route, "t", "documents", McpSafety.Destructive);

        Assert.Equal(dryRun, McpKeyRules.IsDryRun(Request(query), r));
    }

    [Fact]
    public void Dry_run_routes_are_in_the_catalogue_as_destructive()
    {
        var catalog = McpRouteCatalog.LoadEmbedded();
        foreach (var key in McpKeyRules.DryRunRoutes)
        {
            var parts = key.Split(' ', 2);
            var endpoint = new RouteEndpoint(_ => Task.CompletedTask, Microsoft.AspNetCore.Routing.Patterns.RoutePatternFactory.Parse(parts[1]), 0,
                EndpointMetadataCollection.Empty, key);
            var route = catalog.Find(parts[0], endpoint);
            Assert.NotNull(route);
            Assert.Equal(McpSafety.Destructive, route!.Safety);
        }
    }

    // ---- N-06: via MCP ----

    [Fact]
    public void Via_comes_from_the_items_the_middleware_sets()
    {
        var context = new DefaultHttpContext();
        Assert.Null(HttpRequestVia.From(context));

        context.Items[McpCallContext.ViaItem] = McpCallContext.ViaMcp;
        context.Items[McpCallContext.ClientItem] = "Claude Code";
        context.Items[McpCallContext.KeyHintItem] = "…a1b2";

        var via = HttpRequestVia.From(context)!;
        Assert.Equal(new RequestVia("mcp", "Claude Code", "…a1b2"), via);
        Assert.Equal("via MCP (Claude Code, key …a1b2)", via.Describe());
        Assert.Equal("via MCP", new RequestVia("mcp", null, null).Describe());
    }

    private static McpCallContext Call(string tool, string? header = null) =>
        new("Claude Code", "…a1b2", "mcp", new McpRoute("GET", "/api/x", tool, "documents", McpSafety.Read), header);

    private static RouteValueDictionary Values(string repoKey = "id") => new() { [repoKey] = Repo.ToString(), ["itemId"] = Item.ToString() };

    [Fact]
    public void A_document_read_through_mcp_becomes_a_timeline_event()
    {
        var plan = McpDocumentTimelineFilter.Plan(Call("doc_get", "doc_get"), Values(), 200)!;

        Assert.Equal(("doc_get", Repo, Item, "Viewed via MCP"), (plan.Tool, plan.RepositoryId, plan.ItemId, plan.Title));
        Assert.Equal(Repo, McpDocumentTimelineFilter.Plan(Call("doc_ai_summary"), Values("repositoryId"), 200)!.RepositoryId);
    }

    [Theory]
    [InlineData("doc_get", "doc_get", 404)] // failures are not logged
    [InlineData("docs_list", null, 200)] // not a one-document tool
    [InlineData("doc_get", "doc_share", 200)] // the server reading facts for another tool
    public void Other_calls_write_no_timeline_event(string tool, string? header, int status)
    {
        Assert.Null(McpDocumentTimelineFilter.Plan(Call(tool, header), Values(), status));
    }

    [Fact]
    public void Every_timeline_tool_is_a_documents_tool_of_the_catalogue()
    {
        var tools = McpRouteCatalog.LoadEmbedded().Routes.Where(r => r.Toolset == "documents").SelectMany(r => r.Tools).ToHashSet();
        foreach (var tool in McpDocumentTimelineFilter.Titles.Keys)
            Assert.Contains(tool, tools);
    }

    // ---- N-11 ----

    [Fact]
    public void Starts_workflow_is_unknown_without_automations()
    {
        var dto = new RepositorySummaryDto(Repo, "Contracts", null, Guid.NewGuid(), "items_0000abcd", DateTime.UtcNow, false);
        Assert.Null(dto.StartsWorkflow);
        Assert.False((dto with { Automations = [] }).StartsWorkflow);
        Assert.True((dto with { Automations = [new RepositoryAutomationDto("workflow", Guid.NewGuid(), "Contract review")] }).StartsWorkflow);
    }
}
