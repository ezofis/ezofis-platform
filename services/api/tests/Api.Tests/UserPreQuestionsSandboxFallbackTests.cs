using SaaSApp.Catalog;
using SaaSApp.Catalog.Entities;

namespace SaaSApp.Api.Tests;

/// <summary>
/// The sign-up answers (role, department, industry) are saved on the App tenant. The first setup runs in the paired
/// Sandbox, where the same person has none, so the lookup reads the App's answers for a Sandbox with no answers.
/// </summary>
public class UserPreQuestionsSandboxFallbackTests
{
    private static readonly Guid App = Guid.Parse("11111111-1111-1111-1111-111111111111");

    [Fact]
    public void A_sandbox_with_no_answers_reads_the_paired_app()
    {
        var result = UserTenantRegistry.AppTenantToReadAnswersFrom(TenantEnvironment.Sandbox, App, ownAnswerCount: 0);

        Assert.Equal(App, result);
    }

    [Fact]
    public void The_environment_name_is_matched_ignoring_case()
    {
        var result = UserTenantRegistry.AppTenantToReadAnswersFrom("Sandbox", App, ownAnswerCount: 0);

        Assert.Equal(App, result);
    }

    [Fact]
    public void A_sandbox_with_its_own_answers_keeps_them()
    {
        var result = UserTenantRegistry.AppTenantToReadAnswersFrom(TenantEnvironment.Sandbox, App, ownAnswerCount: 2);

        Assert.Null(result);
    }

    [Fact]
    public void An_app_never_reads_from_another_tenant()
    {
        var result = UserTenantRegistry.AppTenantToReadAnswersFrom(TenantEnvironment.Live, App, ownAnswerCount: 0);

        Assert.Null(result);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public void Without_a_paired_tenant_or_environment_nothing_is_read(string? environment)
    {
        Assert.Null(UserTenantRegistry.AppTenantToReadAnswersFrom(environment, App, ownAnswerCount: 0));
        Assert.Null(UserTenantRegistry.AppTenantToReadAnswersFrom(TenantEnvironment.Sandbox, null, ownAnswerCount: 0));
    }
}
