using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>What the person who raised a request is told in their notifications.</summary>
public sealed class WorkflowNotificationMessageTests
{
    [Theory]
    [InlineData("Approve", "End", "completed")]
    [InlineData(null, null, "completed")]
    [InlineData("Reject", "End", "rejected")]
    [InlineData("Submit", "Rejected", "rejected")]
    [InlineData("Disqualify", null, "rejected")]
    public void Finished_request_says_how_it_ended(string? action, string? endStage, string outcome)
    {
        var text = WorkflowNotificationMessageMapper.CompletedMessage(
            "Document Approval", "REQ-3", Guid.NewGuid(), action, endStage);

        Assert.Equal($"Request REQ-3 for Document Approval has been {outcome}", text);
    }

    [Fact]
    public void Raised_request_says_submitted() =>
        Assert.Equal(
            "Request REQ-4 submitted for Document Approval",
            WorkflowNotificationMessageMapper.RequestedMessage("Document Approval", "REQ-4", Guid.NewGuid()));
}
