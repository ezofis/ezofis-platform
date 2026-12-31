using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class DesignJsonBackupTests
{
    private const string Published = """{"settings":{"publish":{"publishOption":"PUBLISHED"}},"v":1}""";
    private const string Draft = """{"settings":{"publish":{"publishOption":"DRAFT"}},"v":1}""";

    [Theory]
    [InlineData(Published, true)]
    [InlineData("""{"Settings":{"Publish":{"PublishOption":"published"}}}""", true)]
    [InlineData(Draft, false)]
    [InlineData("""{"settings":{}}""", false)]
    [InlineData("not json", false)]
    [InlineData(null, false)]
    public void Keeps_a_copy_only_of_a_published_design(string? previous, bool expected) =>
        Assert.Equal(expected, DesignJsonBackup.IsNeeded(previous, "{}"));

    [Fact]
    public void Keeps_no_copy_when_nothing_changed() =>
        Assert.False(DesignJsonBackup.IsNeeded(Published, Published));

    [Fact]
    public async Task Saving_over_a_published_workflow_keeps_the_old_file()
    {
        // No blob settings: the service writes under the application folder, one folder per tenant.
        var tenant = new Tenant(Guid.NewGuid());
        var storage = new WorkflowJsonStorageService(
            tenant, new ConfigurationBuilder().Build(), NullLogger<WorkflowJsonStorageService>.Instance);
        var id = Guid.NewGuid();
        var folder = Path.Combine(AppContext.BaseDirectory, "Flow Json", tenant.TenantId!.Value.ToString("N"));
        var backups = Path.Combine(folder, DesignJsonBackup.FolderName);

        try
        {
            await storage.SaveWorkflowJsonAsync(id, Draft);
            await storage.SaveWorkflowJsonAsync(id, Published);
            Assert.False(Directory.Exists(backups));

            await storage.SaveWorkflowJsonAsync(id, Draft);

            var copy = Assert.Single(Directory.GetFiles(backups));
            Assert.StartsWith($"{id:N}_", Path.GetFileName(copy));
            Assert.Equal(Published, await File.ReadAllTextAsync(copy));
            Assert.Equal(Draft, await storage.GetWorkflowJsonAsync(id));
        }
        finally
        {
            Directory.Delete(folder, recursive: true);
        }
    }

    private sealed class Tenant(Guid id) : ITenantContext
    {
        public Guid? TenantId => id;
        public string? ConnectionString => null;
    }
}
