using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public class MjbRetryTests
{
    private const string Temporary = "Unable to connect to the SFTP server: timed out";

    [Theory]
    [InlineData(0, 1)]
    [InlineData(1, 5)]
    [InlineData(2, 15)]
    public void Ftp_is_retried_after_1_5_and_15_minutes(int attempt, int minutes)
    {
        Assert.Equal(TimeSpan.FromMinutes(minutes), MjbRetry.NextDelay(attempt, Temporary, MjbRetry.FtpDelays));
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(1, 5)]
    public void A_broken_agent_call_is_retried_after_1_and_5_minutes(int attempt, int minutes)
    {
        var delay = MjbRetry.NextDelay(attempt, "OCR agent call failed: no answer in time", MjbRetry.AgentDelays);

        Assert.Equal(TimeSpan.FromMinutes(minutes), delay);
    }

    [Theory]
    [InlineData("No text could be extracted from the document.")]
    [InlineData("Classification did not return OCR text.")]
    [InlineData("OCR could not extract the invoice.")]
    public void An_extraction_failure_is_retried_after_1_and_5_minutes(string error)
    {
        Assert.False(MjbRetry.IsPermanent(error));
        Assert.Equal(TimeSpan.FromMinutes(1), MjbRetry.NextDelay(0, error, MjbRetry.AgentDelays));
        Assert.Equal(TimeSpan.FromMinutes(5), MjbRetry.NextDelay(1, error, MjbRetry.AgentDelays));
        Assert.Null(MjbRetry.NextDelay(2, error, MjbRetry.AgentDelays));
    }

    [Fact]
    public void No_retry_when_the_tries_are_used_up()
    {
        Assert.Null(MjbRetry.NextDelay(3, Temporary, MjbRetry.FtpDelays));
        Assert.Null(MjbRetry.NextDelay(2, Temporary, MjbRetry.AgentDelays));
    }

    [Theory]
    [InlineData("Unable to connect to the SFTP server: Authentication failed.")]
    [InlineData("SFTP upload failed: [Errno 13] Permission denied")]
    [InlineData("SFTP upload failed: [Errno 2] No such file")]
    [InlineData("Connector 3f2c was not found for this tenant.")]
    [InlineData("Connector 3f2c ConfigJson is missing: sftp_host.")]
    public void Errors_that_waiting_cannot_fix_are_not_retried(string error)
    {
        Assert.True(MjbRetry.IsPermanent(error));
        Assert.Null(MjbRetry.NextDelay(0, error, MjbRetry.FtpDelays));
    }

    [Fact]
    public void An_unknown_error_counts_as_temporary()
    {
        Assert.False(MjbRetry.IsPermanent("FTP agent call failed: no answer in time"));
        Assert.False(MjbRetry.IsPermanent(null));
    }

    [Fact]
    public void Every_try_of_a_request_gives_the_same_file_name_and_run_lock()
    {
        var id = Guid.Parse("3f2c1a5e-1111-4222-8333-944455556666");
        var reachedFtp = new DateTime(2026, 11, 24, 7, 16, 2, DateTimeKind.Utc);

        Assert.Equal("20261124_071602_REQ-56", MjbUsAgentPipelineService.UploadFileName(reachedFtp, "REQ-56"));
        Assert.Equal(MjbUsAgentPipelineService.RunLockKey(id), MjbUsAgentPipelineService.RunLockKey(id));
        Assert.NotEqual(MjbUsAgentPipelineService.RunLockKey(id), MjbUsAgentPipelineService.RunLockKey(Guid.NewGuid()));
    }
}
