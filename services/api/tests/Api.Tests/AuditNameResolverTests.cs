using System.Text.Json;
using SaaSApp.Api.Services.AuditLog;

namespace SaaSApp.Api.Tests;

/// <summary>Audit &amp; Logs shows field names in words, not column names.</summary>
public sealed class AuditNameResolverTests
{
    [Theory]
    [InlineData("PermissionKey", "Permission key")]
    [InlineData("Role", "Role")]
    [InlineData("IsDefaultLanding", "Is default landing")]
    [InlineData("AccountExpiryDate", "Account expiry date")]
    [InlineData("ModifiedAtUtc", "Modified at")]
    [InlineData("first_name", "first name")]
    [InlineData("PII", "PII")]
    public void Label_puts_column_names_in_words(string field, string expected) =>
        Assert.Equal(expected, AuditNameResolver.Label(field));

    [Theory]
    [InlineData("workflow_user.created", "Workflow access given")]
    [InlineData("workflow_user.deleted", "Workflow access removed")]
    [InlineData("workflow_user.updated", "Workflow access changed")]
    public void Workflow_access_titles_say_what_happened(string action, string expected) =>
        Assert.Equal(expected, AuditNameResolver.AccessTitle(new AuditEventRow(
            Guid.NewGuid(), DateTimeOffset.UtcNow, "access", action, "Workflow User created", "info", "success",
            "user", null, null, "workflow_user", null, null, null, null, null)));

    [Theory]
    [InlineData("Ocr", "Ocr finished INV-202612-0482.pdf", null, "OCR extracted text from INV-202612-0482.pdf")]
    [InlineData("Summary", "Summary finished Circular 1.pdf", "Circular Document", "Summary created for Circular 1.pdf")]
    [InlineData("Dashboard", "Dashboard finished", "Accounts Payable", "Dashboard viewed for Accounts Payable")]
    [InlineData("Chatbot", "Chatbot finished", null, "Chatbot answered a question")]
    [InlineData("Report Agent", "Report Agent finished", null, "Report created")]
    [InlineData("FTL Quote", "FTL Quote finished QT-2026-00318", null, "FTL Quote completed QT-2026-00318")]
    public void Finished_agent_runs_say_what_the_agent_did(string agent, string title, string? place, string expected) =>
        Assert.Equal(expected, AuditNameResolver.AgentTitle(new AuditEventRow(
            Guid.NewGuid(), DateTimeOffset.UtcNow, "agent", "agent.run_finished", title, "info", "success",
            "agent", agent, null, null, null, null, agent, null, null, Place: place)).Title);

    [Fact]
    public void Failed_agent_runs_keep_their_title()
    {
        var row = new AuditEventRow(Guid.NewGuid(), DateTimeOffset.UtcNow, "agent", "agent.run_failed",
            "Ocr failed on a.pdf: timeout", "warning", "failed", "agent", "Ocr", null, null, null, null, "Ocr", null, null);
        Assert.Equal(row.Title, AuditNameResolver.AgentTitle(row).Title);
    }

    [Theory]
    [InlineData("agent.run_finished", """{"Test":"evaluation"}""", "AP Invoice answered a test case")]
    [InlineData("agent.run_finished", """{"Test":"try"}""", "AP Invoice answered in Try it")]
    [InlineData("agent.run_review", """{"Test":"evaluation"}""", "AP Invoice test case sent for review")]
    [InlineData("agent.run_failed", """{"Test":"try"}""", "AP Invoice Try it run failed")]
    [InlineData("agent.run_finished", "{}", "AP Invoice completed")]
    public void Test_runs_say_they_are_tests_not_tickets(string action, string refs, string expected) =>
        Assert.Equal(expected, AuditNameResolver.AgentTitle(new AuditEventRow(
            Guid.NewGuid(), DateTimeOffset.UtcNow, "agent", action, "AP Invoice finished", "info", "success",
            "agent", "AP Invoice", null, null, null, null, "AP Invoice", "builder", null, Refs: refs)).Title);

    [Fact]
    public void A_test_run_is_known_by_its_trigger_or_correlation_id()
    {
        Assert.True(LogShipper.IsTestRun(new System.Text.Json.Nodes.JsonObject { ["trigger_type"] = "test" }));
        Assert.True(LogShipper.IsTestRun(new System.Text.Json.Nodes.JsonObject
        {
            ["context"] = new System.Text.Json.Nodes.JsonObject { ["correlation_id"] = "eval-1f" },
        }));
        Assert.False(LogShipper.IsTestRun(new System.Text.Json.Nodes.JsonObject
        {
            ["trigger_type"] = "workflow",
            ["context"] = new System.Text.Json.Nodes.JsonObject { ["correlation_id"] = "4400" },
        }));
    }

    [Theory]
    [InlineData("""{"field":"GroupId","old":null,"new":null}""", true)]
    [InlineData("""{"field":"UserCategory","new":""}""", true)]
    [InlineData("""{"field":"Settings","large":true}""", false)]
    [InlineData("""{"field":"Name","old":null,"new":"RAJA"}""", false)]
    public void Changes_with_no_value_on_either_side_are_hidden(string change, bool hidden) =>
        Assert.Equal(hidden, AuditNameResolver.IsEmptyChange(JsonDocument.Parse(change).RootElement));
}
