using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Api.Tests;

/// <summary>The credit rule: 1 credit for every 2,000 tokens (rounded up), and reading tokens from agents answers.</summary>
public class TokenCreditRuleTests
{
    [Theory]
    [InlineData(1, 1)]
    [InlineData(500, 1)]
    [InlineData(2000, 1)]
    [InlineData(2001, 2)]
    [InlineData(3100, 2)]
    [InlineData(8000, 4)]
    [InlineData(14000, 7)]
    [InlineData(150000, 75)]
    public void One_credit_per_2000_tokens_rounded_up(int tokens, int credits) =>
        Assert.Equal(credits, ActivityCreditTypes.CreditsForTokens(new AiTokenUsage(0, 0, tokens)));

    [Fact]
    public void No_reported_tokens_falls_back_to_one_credit()
    {
        Assert.Equal(1, ActivityCreditTypes.CreditsForTokens(null));
        Assert.Equal(1, ActivityCreditTypes.CreditsForTokens(new AiTokenUsage(0, 0, 0)));
    }

    [Fact]
    public void Input_plus_output_is_used_when_there_is_no_total() =>
        Assert.Equal(3, ActivityCreditTypes.CreditsForTokens(new AiTokenUsage(3000, 1500, 0)));

    [Fact]
    public void Reads_token_usage_from_the_chat_envelope()
    {
        var usage = AiTokenUsage.FromAgentJson(
            """{"reply":"ok","token_usage":{"prompt_tokens":2900,"completion_tokens":245,"total_tokens":3145}}""");
        Assert.Equal(new AiTokenUsage(2900, 245, 3145), usage);
        Assert.Equal(2, ActivityCreditTypes.CreditsForTokens(usage));
    }

    [Fact]
    public void Reads_usage_one_level_down_and_ignores_empty_or_non_json_bodies()
    {
        Assert.Equal(4500, AiTokenUsage.FromAgentJson("""{"report_result":{"usage":{"total_tokens":4500}}}""")!.Tokens);
        Assert.Null(AiTokenUsage.FromAgentJson("""{"reply":"ok","token_usage":null}"""));
        Assert.Null(AiTokenUsage.FromAgentJson("""{"token_usage":{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0}}"""));
        Assert.Null(AiTokenUsage.FromAgentJson("<html>dashboard</html>"));
        Assert.Null(AiTokenUsage.FromAgentJson(null));
    }

    [Fact]
    public void An_ocr_retry_adds_its_tokens()
    {
        var both = AiTokenUsage.Add(new AiTokenUsage(1000, 100, 1100), new AiTokenUsage(1200, 150, 1350));
        Assert.Equal(2450, both!.Tokens);
        Assert.Equal(2, ActivityCreditTypes.CreditsForTokens(both));
        Assert.Null(AiTokenUsage.Add(null, null));
    }
}
