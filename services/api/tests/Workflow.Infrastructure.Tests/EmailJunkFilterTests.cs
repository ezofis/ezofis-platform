using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>"Skip junk emails" on the Gmail / Outlook step.</summary>
public class EmailJunkFilterTests
{
    private const string On = "\"skipJunkEmails\":true";

    private static string Json(string settings) =>
        "{\"blocks\":[{\"type\":\"START\",\"settings\":{" + settings + "}}]}";

    [Fact]
    public void Junk_check_is_off_unless_the_step_turns_it_on()
    {
        Assert.True(EmailFilterRules.Read(Json("\"toolType\":\"gmail\"")).IsEmpty);
        Assert.True(EmailFilterRules.Read(Json("\"skipJunkEmails\":false")).IsEmpty);

        var filter = EmailFilterRules.Read(Json(On));
        Assert.False(filter.IsEmpty);
        Assert.True(filter.ChecksJunk);
    }

    [Theory]
    [InlineData("junk:0", 0.5, true)]
    [InlineData("junk:0", 0.49, false)]
    [InlineData("junk:1", 0.6, true)]
    [InlineData("junk:1", 0.59, false)]
    [InlineData("junk:2", 0.6, true)]
    [InlineData("junk:2", 0.59, false)]
    public void Junk_needs_a_question_over_its_threshold(string id, double score, bool junk)
    {
        Assert.Equal(junk, EmailFilterRules.JunkReason(new Dictionary<string, double> { [id] = score }) != null);
    }

    [Fact]
    public void A_bill_sent_by_a_system_is_not_junk()
    {
        Assert.Null(EmailFilterRules.JunkReason(new Dictionary<string, double> { ["junk:0"] = 0.95, ["junk:bill"] = 0.6 }));
    }

    [Fact]
    public async Task Junk_email_starts_no_ticket_and_says_why()
    {
        var plan = await PlanAsync(On, new FakeLaya(q => q.Id == "junk:0" ? 0.9 : 0.1));
        Assert.False(plan.StartEmailTicket);
        Assert.Empty(plan.AttachmentTickets);
        Assert.StartsWith("junk email", plan.Reason);
    }

    [Fact]
    public async Task Normal_email_starts_a_ticket()
    {
        Assert.True((await PlanAsync(On, new FakeLaya(_ => 0.1))).StartEmailTicket);
    }

    [Fact]
    public async Task Email_is_let_through_when_decide_is_down()
    {
        Assert.True((await PlanAsync(On, new FakeLaya(_ => throw new InvalidOperationException("down")))).StartEmailTicket);
    }

    [Fact]
    public async Task Categories_still_fail_when_decide_is_down()
    {
        await Assert.ThrowsAsync<InvalidOperationException>(() => PlanAsync(
            On + ",\"emailCategories\":[\"invoice\"]", new FakeLaya(_ => throw new InvalidOperationException("down"))));
    }

    [Fact]
    public async Task Email_of_a_chosen_category_is_picked_up_without_the_junk_questions()
    {
        var laya = new FakeLaya(_ => 0.9);
        Assert.True((await PlanAsync(On + ",\"emailCategories\":[\"invoice\"]", laya)).StartEmailTicket);
        Assert.DoesNotContain(laya.Asked, id => id.StartsWith("junk:", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Email_that_fails_the_conditions_is_not_asked_about_junk()
    {
        var laya = new FakeLaya(_ => 0.1);
        var plan = await PlanAsync(
            On + ",\"emailConditions\":[{\"id\":\"a\",\"field\":\"from\",\"op\":\"contains\",\"value\":\"@other.example.com\"}]", laya);
        Assert.False(plan.StartEmailTicket);
        Assert.Empty(laya.Asked);
    }

    private static async Task<EmailTicketPlan> PlanAsync(string settings, FakeLaya laya)
    {
        var dispatcher = new WorkflowEmailDispatcher(
            new FakeSettings(), new FakeJson(Json(settings)), laya, NullLogger<WorkflowEmailDispatcher>.Instance);
        var email = new IncomingEmail(
            Guid.NewGuid(), Guid.NewGuid(), "webhook", "key", null, null, "message.eml",
            "someone@example.com", "Hello", "m1", null, null, []);
        return (await dispatcher.PlanAsync(email)).Plan;
    }

    private sealed class FakeLaya(Func<LayaQuestion, double> score) : ILayaEmailClassifier
    {
        public List<string> Asked { get; } = [];

        public Task<IReadOnlyDictionary<string, double>> ScoreAsync(
            string? subject, string? body, string? sender, IReadOnlyList<LayaQuestion> questions, CancellationToken cancellationToken = default)
        {
            Asked.AddRange(questions.Select(q => q.Id));
            return Task.FromResult<IReadOnlyDictionary<string, double>>(questions.ToDictionary(q => q.Id, score));
        }

        public Task<JsonObject> TuneCategoryAsync(string label, string description, Guid? tenantId, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }

    private sealed class FakeSettings : IWorkflowEmailSettingsService
    {
        public Task<WorkflowEmailSettings> GetAsync(Guid tenantId, Guid workflowId, CancellationToken cancellationToken = default) =>
            Task.FromResult(new WorkflowEmailSettings("email", "email", false, [".pdf"], false, null));

        public Task<WorkflowEmailSettings> SaveAsync(
            Guid tenantId, Guid workflowId, WorkflowEmailSettingsInput input, Guid? userId, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }

    private sealed class FakeJson(string json) : IWorkflowJsonStorageService
    {
        public Task<string?> GetWorkflowJsonAsync(Guid workflowId, CancellationToken cancellationToken = default) =>
            Task.FromResult<string?>(json);

        public Task SaveWorkflowJsonAsync(Guid workflowId, string value, CancellationToken cancellationToken = default) => Task.CompletedTask;

        public Task DeleteWorkflowJsonAsync(Guid workflowId, CancellationToken cancellationToken = default) => Task.CompletedTask;
    }
}
