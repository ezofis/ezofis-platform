namespace SaaSApp.Api.Services.Files;

/// <summary>
/// What an upload is for (<c>purpose</c> of <c>POST /api/files/uploads</c>) and the target kinds of
/// <c>POST /api/files/uploads/{id}/finish</c> (design 7.4).
/// </summary>
public static class UploadPurposes
{
    public const string Repository = "repository";
    public const string RequestAttachment = "request_attachment";
    public const string RequestAttachmentVersion = "request_attachment_version";
    public const string RequestStart = "request_start";
    public const string FormMasterFile = "form_master_file";
    public const string DataTableImport = "data_table_import";
    public const string ConnectorDrive = "connector_drive";
    public const string AgentTestFile = "agent_test_file";
    public const string Ocr = "ocr";
    public const string Staged = "staged";

    public static readonly IReadOnlyList<string> All =
    [
        Repository, RequestAttachment, RequestAttachmentVersion, RequestStart, FormMasterFile, DataTableImport, ConnectorDrive, AgentTestFile, Ocr, Staged
    ];

    /// <summary>Target kinds of finish: the purposes, except that <c>request_start</c> and <c>ocr</c> finish as <c>staged</c>.</summary>
    public static readonly IReadOnlyList<string> TargetKinds =
    [
        Repository, RequestAttachment, RequestAttachmentVersion, FormMasterFile, DataTableImport, ConnectorDrive, AgentTestFile, Staged
    ];

    private const long Mb = 1024L * 1024;

    /// <summary>
    /// Largest file per purpose: the limits of the routes these uploads replace (repository uploads use the large-upload
    /// limit, Agent Builder test files their 50 MB).
    /// </summary>
    public static long MaxBytes(string purpose) => purpose switch
    {
        Repository => 10L * 1024 * Mb,
        AgentTestFile => 50 * Mb,
        _ => 100 * Mb,
    };

    public static bool IsKnown(string? purpose) => purpose is not null && All.Contains(purpose, StringComparer.Ordinal);

    /// <summary>The target kind a purpose finishes as.</summary>
    public static string TargetKindOf(string purpose) => purpose is RequestStart or Ocr ? Staged : purpose;

    /// <summary>True when an upload declared for <paramref name="purpose"/> may be finished into <paramref name="targetKind"/>.</summary>
    public static bool Fits(string purpose, string targetKind) => TargetKindOf(purpose) == targetKind;
}

/// <summary>States of an upload session (<c>file_upload_status</c>).</summary>
public static class UploadStates
{
    public const string Waiting = "waiting";
    public const string Receiving = "receiving";
    public const string Received = "received";
    public const string Finished = "finished";
    public const string Cancelled = "cancelled";
    public const string Expired = "expired";

    /// <summary>The bytes broke a rule (size or checksum); the session is closed and a new upload is needed.</summary>
    public const string Rejected = "rejected";

    /// <summary>States that count as open for the per-person limit.</summary>
    public static readonly IReadOnlyList<string> Open = [Waiting, Receiving, Received];
}
