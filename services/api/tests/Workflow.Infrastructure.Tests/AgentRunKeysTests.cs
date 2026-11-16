using System.Text.RegularExpressions;
using SaaSApp.Workflow.Application.Workflows;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>The agents service rejects (422) an idempotency_key / activity_id / correlation_id that is not <c>^[A-Za-z0-9._:\-]{1,80}$</c>.</summary>
public sealed class AgentRunKeysTests
{
    // Mirror of services/agents/app/agent_builder/api.py _ID_RE.
    private static readonly Regex AgentsIdRe = new(@"^[A-Za-z0-9._:\-]{1,80}$", RegexOptions.Compiled);
    private static readonly Guid Inst = Guid.Parse("21d10f14-552f-470b-bd96-4208d5527e0e");

    [Fact]
    public void The_rerun_key_that_was_rejected_in_production_is_now_valid()
    {
        // before: $"{Inst:D}:agb-document-preparation:rerun-{guid N}:2" = 102 characters
        var before = $"{Inst:D}:agb-document-preparation:rerun-{Guid.NewGuid():N}:2";
        Assert.False(AgentsIdRe.IsMatch(before));
        var key = AgentRunKeys.IdempotencyKey(Inst, "agb-document-preparation", 2, Guid.NewGuid().ToString("N"));
        Assert.Matches(AgentsIdRe, key);
        Assert.True(key.Length <= 80);
    }

    [Fact]
    public void A_key_that_was_already_valid_is_unchanged_so_a_retried_job_finds_its_run()
    {
        Assert.Equal($"{Inst:D}:act_qualify:1", AgentRunKeys.IdempotencyKey(Inst, "act_qualify", 1));
        Assert.Equal($"{Inst:D}:FkXQ6AFrqr8XM5GHFaOzv:3", AgentRunKeys.IdempotencyKey(Inst, "FkXQ6AFrqr8XM5GHFaOzv", 3));
    }

    [Theory]
    [InlineData("a")]
    [InlineData("agb-document-preparation")]
    [InlineData("an activity id with spaces / slashes #? and ünïcode")]
    [InlineData("this-activity-id-is-far-too-long-for-the-agents-service-to-accept-in-one-key-0123456789")]
    [InlineData("")]
    [InlineData(null)]
    public void Every_key_is_valid_for_any_activity_attempt_and_rerun_marker(string? activity)
    {
        foreach (var attempt in new[] { 1, 2, 9, 10, 99, 1000 })
        {
            foreach (var unique in new string?[] { null, "", Guid.NewGuid().ToString("N"), new string('f', 200), "not hex!! ??" })
            {
                var key = AgentRunKeys.IdempotencyKey(Inst, activity, attempt, unique);
                Assert.Matches(AgentsIdRe, key);
            }

            Assert.Matches(AgentsIdRe, AgentRunKeys.IdempotencyKey(null, activity, attempt, Guid.NewGuid().ToString("N")));
        }
    }

    [Fact]
    public void Keys_are_unique_per_rerun_stable_per_rerun_and_distinct_per_activity_and_attempt()
    {
        const string longAct = "this-activity-id-is-far-too-long-for-the-agents-service-to-accept-in-one-key-0123456789";
        var u1 = Guid.NewGuid().ToString("N");
        var u2 = Guid.NewGuid().ToString("N");
        Assert.Equal(AgentRunKeys.IdempotencyKey(Inst, longAct, 2, u1), AgentRunKeys.IdempotencyKey(Inst, longAct, 2, u1));
        Assert.NotEqual(AgentRunKeys.IdempotencyKey(Inst, longAct, 2, u1), AgentRunKeys.IdempotencyKey(Inst, longAct, 2, u2));
        Assert.NotEqual(AgentRunKeys.IdempotencyKey(Inst, longAct, 2, u1), AgentRunKeys.IdempotencyKey(Inst, longAct, 3, u1));
        Assert.NotEqual(AgentRunKeys.IdempotencyKey(Inst, longAct + "x", 2, u1), AgentRunKeys.IdempotencyKey(Inst, longAct + "y", 2, u1));
        // two odd ids that a lossy sanitiser would merge stay different
        Assert.NotEqual(AgentRunKeys.IdempotencyKey(Inst, "a b", 1), AgentRunKeys.IdempotencyKey(Inst, "a/b", 1));
    }

    [Theory]
    [InlineData("hangfire:123", "hangfire:123")]
    [InlineData("ok.id_1-2:3", "ok.id_1-2:3")]
    public void Safe_keeps_a_valid_value(string value, string expected) => Assert.Equal(expected, AgentRunKeys.Safe(value));

    [Theory]
    [InlineData("has space")]
    [InlineData("slash/and#hash")]
    [InlineData("this-activity-id-is-far-too-long-for-the-agents-service-to-accept-in-one-key-0123456789")]
    public void Safe_replaces_an_invalid_value_with_a_stable_valid_one(string value)
    {
        var safe = AgentRunKeys.Safe(value);
        Assert.Matches(AgentsIdRe, safe);
        Assert.Equal(safe, AgentRunKeys.Safe(value));
    }
}
