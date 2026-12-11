using SaaSApp.Repository.Infrastructure.Storage;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>An email filed into folders keeps .eml, whatever the "File name" field or the ".pdf" default says.</summary>
public sealed class RepositoryEmailFileNameTests
{
    private const string StagedEml = "monitor/abc/20261211071411309/Sample Mail (2).eml";

    [Fact]
    public void Name_without_extension_takes_it_from_the_staged_file()
    {
        Assert.Equal("Sample Mail (2).eml", RepositoryFilePathHelper.MatchSourceExtension("Sample Mail (2)", "message/rfc822", StagedEml));
    }

    [Fact]
    public void Wrong_extension_from_the_file_name_field_is_replaced_by_the_staged_file_one()
    {
        Assert.Equal("Sample Mail (2).eml", RepositoryFilePathHelper.MatchSourceExtension("Sample Mail (2).pdf", "message/rfc822", StagedEml));
    }

    [Fact]
    public void Email_content_type_gives_eml_without_a_staged_file()
    {
        Assert.Equal("Sample Mail.eml", RepositoryFilePathHelper.MatchSourceExtension("Sample Mail", "message/rfc822", null));
    }

    [Fact]
    public void Pdf_names_are_unchanged()
    {
        Assert.Equal("invoice.pdf", RepositoryFilePathHelper.MatchSourceExtension("invoice.pdf", "application/pdf", "monitor/abc/1/invoice.pdf"));
        Assert.Equal("scan.pdf", RepositoryFilePathHelper.MatchSourceExtension("scan", null, null));
    }
}
