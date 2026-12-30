using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class StartWithoutFormTests
{
    [Theory]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData("  ", false)]
    [InlineData("0", false)]
    [InlineData("428ab2f9-9354-48ca-8a8e-b150cb990782", true)]
    public void A_document_only_workflow_has_no_form(string? formId, bool expected) =>
        Assert.Equal(expected, WorkflowStartBootstrapService.HasForm(formId));

    [Fact]
    public void Start_payload_has_an_empty_form_entry_when_there_is_no_form()
    {
        var payload = WorkflowStartBootstrapService.BuildStartPayload(
            "file.pdf", "trial", Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
            Guid.NewGuid(), Guid.NewGuid(), Guid.Empty, formTemplateId: null);

        Assert.Equal(string.Empty, payload["formentryId"]);
        Assert.Equal(string.Empty, payload["formId"]);
        Assert.Equal("file.pdf", payload["blobPath"]);
    }
}
