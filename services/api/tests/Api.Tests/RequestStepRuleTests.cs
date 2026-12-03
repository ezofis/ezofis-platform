using SaaSApp.Api.Services.Requests;
using Xunit;

namespace SaaSApp.Api.Tests;

public class RequestStepRuleTests
{
    [Theory]
    [InlineData("b", true)]
    [InlineData(" B ", true)]
    [InlineData(null, true)]
    [InlineData("a", false)]
    [InlineData("gone", false)]
    public void Only_a_step_that_waits_for_the_person_may_be_acted_on(string? activityId, bool expected) =>
        Assert.Equal(expected, RequestStepRule.MayAct([("a", false), ("b", true)], activityId));

    [Fact]
    public void Someone_elses_step_is_refused() =>
        Assert.False(RequestStepRule.MayAct([("a", false)], null));

    [Fact]
    public void A_call_that_names_no_step_means_the_persons_own() =>
        Assert.Equal(["b"], RequestStepRule.Yours([("a", false), ("b", true)]));

    [Fact]
    public void No_open_step_is_left_to_the_action_to_answer() =>
        Assert.True(RequestStepRule.MayAct([], "a"));
}
