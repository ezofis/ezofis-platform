namespace SaaSApp.Api.Services.Files;

/// <summary>
/// Settings of upload sessions and download links (section <c>Files</c>; env <c>Files__…</c>). Design:
/// <c>docs/architecture/mcp-server-design.md</c> 7.4 and 9.4.
/// </summary>
public sealed class FilesOptions
{
    public const string SectionName = "Files";

    /// <summary>
    /// The address people's tools reach the API at, for the upload and download URLs (e.g. <c>https://app.example.com</c>;
    /// <c>/api/files/…</c> is added). Empty: <c>RepositoryShare:FrontendBaseUrl</c> (the web app, whose nginx forwards
    /// <c>/api</c>), else the address of the request.
    /// </summary>
    public string PublicBaseUrl { get; set; } = "";

    /// <summary>HMAC key of upload and download tokens. Empty: <c>EzofisAuth:SigningKey</c> (domain-separated).</summary>
    public string LinkSigningKey { get; set; } = "";

    /// <summary>How long an upload URL works (design 7.4: 60 minutes).</summary>
    public int UploadMinutes { get; set; } = 60;

    /// <summary>How long a download link works (design 7.4: 15 minutes).</summary>
    public int DownloadMinutes { get; set; } = 15;

    /// <summary>How long a finished staged upload can still be used by <c>request_start</c>, OCR or classification.</summary>
    public int StagedHours { get; set; } = 24;

    /// <summary>
    /// Files up to this size are sent in one PUT; bigger ones in chunks. 20 MiB by default because the web container's nginx
    /// takes request bodies up to 25 MB.
    /// </summary>
    public long SinglePutMaxBytes { get; set; } = 20L * 1024 * 1024;

    /// <summary>Chunk size of chunked uploads (8 MiB, like the large-upload machinery).</summary>
    public int ChunkBytes { get; set; } = 8 * 1024 * 1024;

    /// <summary>Uploads a person may have open (waiting, receiving or received) at the same time.</summary>
    public int MaxOpenUploadsPerUser { get; set; } = 20;

    /// <summary>Folder for upload bytes when no file storage is configured (local development). Empty: the temp folder.</summary>
    public string LocalFolder { get; set; } = "";
}
