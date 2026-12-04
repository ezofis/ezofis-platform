using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Which move-next comments reach the comment thread (Comments tab).</summary>
public sealed class WorkflowCommentHelperTests
{
    [Theory]
    [InlineData("2MH_BMDFEVKsU0uAQjol1: Matched")]
    [InlineData("ap-invoice: MATCHED. The overall matching score is 100%.")]
    [InlineData("""{"2MH_BMDFEVKsU0uAQjol1":"Matched"}""")]
    public void Rule_echoes_are_left_out_as_before(string comment)
    {
        Assert.True(WorkflowCommentHelper.IsAutomaticRuleProceedComment(comment));
        Assert.False(WorkflowCommentHelper.ShouldSaveMoveComment(comment, keepComment: false));
    }

    [Fact]
    public void Keep_saves_a_comment_that_looks_like_an_echo()
    {
        Assert.True(WorkflowCommentHelper.ShouldSaveMoveComment("ap-invoice: MATCHED. The overall matching score is 100%.", keepComment: true));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void Empty_text_is_never_saved(string? comment)
    {
        Assert.False(WorkflowCommentHelper.ShouldSaveMoveComment(comment, keepComment: true));
        Assert.False(WorkflowCommentHelper.ShouldSaveMoveComment(comment, keepComment: false));
    }

    [Fact]
    public void Plain_text_is_saved_with_or_without_keep()
    {
        Assert.True(WorkflowCommentHelper.ShouldSaveMoveComment("verified", keepComment: false));
        Assert.True(WorkflowCommentHelper.ShouldSaveMoveComment("verified", keepComment: true));
    }
}
