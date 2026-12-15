using SaaSApp.Repository.Infrastructure.Services;

namespace SaaSApp.Api.Tests;

/// <summary>Which paths the "download file by path" endpoint (used by the agents' file fetch, e.g. an FTP step) accepts.</summary>
public class MonitorFilePathTests
{
    [Theory]
    [InlineData("monitor/Ramco_mjb/20261215054221776/invoice.pdf")]
    [InlineData("/monitor/abc/1/a.pdf")]
    [InlineData("email-intake/dc894894f97f4e4c8730ee9d13a5ee58/2026/12/15/1a27/attachments/1-invoice.pdf")]
    [InlineData("EMAIL-INTAKE/x/attachments/1-a.pdf")]
    public void Accepts_monitor_and_email_intake_paths(string path) =>
        Assert.NotNull(RepositoryUploadIndexService.NormalizeMonitorPath(path));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("workflow/abc/a.pdf")]
    [InlineData("agent-generated/x/a.pdf")]
    [InlineData("email-intake/../secrets/a.pdf")]
    [InlineData("monitor/../email-intake/a.pdf")]
    [InlineData("email-intakex/a.pdf")]
    public void Refuses_other_paths(string? path) =>
        Assert.Null(RepositoryUploadIndexService.NormalizeMonitorPath(path));
}
