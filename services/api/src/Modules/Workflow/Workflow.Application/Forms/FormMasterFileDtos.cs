namespace SaaSApp.Workflow.Application.Forms;

public sealed record FormMasterFileUploadRequest(
    string FormId,
    string? WorkflowId,
    string? InstanceId,
    Stream FileStream,
    string FileName,
    string? ContentType,
    long FileSize,
    // "append" (default) keeps the form's records; "replace" moves them to the Trash before the import.
    string? ImportStrategy = null,
    // Field ids (comma-separated) that say a file row is a record already in the form, e.g. the
    // PO Number of a PO master. Empty: the form's own unique columns.
    string? MatchColumns = null);

public sealed record FormMasterFileUploadResult(
    int MasterFileProcessId,
    string FilePath,
    int? NotificationId = null,
    string? HangfireJobId = null,
    /// <summary>Exact JSON body Hangfire POSTs to Python <c>ezDataImport</c>.</summary>
    object? PythonInput = null);
