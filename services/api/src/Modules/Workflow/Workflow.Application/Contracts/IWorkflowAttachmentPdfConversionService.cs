namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// Stage option "Convert attachments to PDF" (designer JSON <c>convertAttachmentsToPdf</c>):
/// when the step is completed, each Word attachment on the request (latest version) is
/// converted to PDF and added as a new attachment.
/// </summary>
public interface IWorkflowAttachmentPdfConversionService
{
    /// <summary>
    /// Converts when the completed step has the option on. Returns how many PDFs were added
    /// (0 when the option is off or nothing needed converting). Never throws for one bad file.
    /// </summary>
    Task<int> ConvertOnStepCompleteAsync(
        Guid workflowId,
        Guid instanceId,
        string? activityId,
        Guid userId,
        CancellationToken cancellationToken = default);
}
