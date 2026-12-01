using SaaSApp.Repository.Infrastructure.Services;

namespace SaaSApp.Api.Tests;

/// <summary>Share email: the Sender line is left out when it repeats the Company value.</summary>
public class RepositoryShareEmailTests
{
    [Theory]
    [InlineData("EZ402", "EZ402")]
    [InlineData("EZ402", "  ez402 ")]
    [InlineData(" Acme Corp ", "ACME CORP")]
    public void Sender_line_is_left_out_when_same_as_company(string company, string sender)
    {
        var html = RepositoryItemShareService.BuildCompanyAndSenderRows(company, sender);

        Assert.Contains("<strong>Company:</strong>", html);
        Assert.DoesNotContain("<strong>Sender:</strong>", html);
    }

    [Fact]
    public void Sender_line_is_kept_when_different_from_company()
    {
        var html = RepositoryItemShareService.BuildCompanyAndSenderRows("EZ402", "Jane Doe");

        Assert.Contains("<strong>Company:</strong> EZ402", html);
        Assert.Contains("<strong>Sender:</strong> Jane Doe", html);
    }

    [Fact]
    public void Sender_value_is_html_encoded()
    {
        var html = RepositoryItemShareService.BuildCompanyAndSenderRows("EZ402", "A <b>&</b>");

        Assert.Contains("A &lt;b&gt;&amp;&lt;/b&gt;", html);
    }
}
