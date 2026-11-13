using System.Text.RegularExpressions;
using Azure.Storage.Blobs;
using Azure.Storage.Sas;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;

namespace SaaSApp.Api.Services;

/// <summary>
/// Signs read-only links to the help videos. The storage account stays private (other containers hold
/// tenant documents), so a link covers exactly one blob in the configured help-video container, can only
/// read it, and expires after <see cref="HelpVideoOptions.LinkMinutes"/>.
/// </summary>
public sealed partial class HelpVideoLinkService
{
    public enum Outcome { Ok, InvalidName, NotConfigured, NotFound }

    public sealed record Result(Outcome Outcome, Uri? Url = null, DateTimeOffset? ExpiresAtUtc = null);

    private readonly HelpVideoOptions _options;
    private readonly string _connectionString;

    public HelpVideoLinkService(IOptions<HelpVideoOptions> options, IConfiguration configuration)
    {
        _options = options.Value;
        // Same storage account (and key) the API already uses for documents.
        _connectionString = configuration["EzofisBlobStorage:ConnectionString"]?.Trim() ?? string.Empty;
    }

    /// <summary>A plain file name such as <c>02_Fields.mp4</c>: no folders, no "..", video files only.</summary>
    public static bool IsValidFileName(string? fileName) =>
        !string.IsNullOrEmpty(fileName) && FileNamePattern().IsMatch(fileName);

    public static TimeSpan LinkLifetime(int minutes) => TimeSpan.FromMinutes(Math.Clamp(minutes, 5, 720));

    public async Task<Result> CreateLinkAsync(string? fileName, CancellationToken cancellationToken)
    {
        if (!IsValidFileName(fileName))
            return new Result(Outcome.InvalidName);
        if (string.IsNullOrEmpty(_connectionString) || string.IsNullOrWhiteSpace(_options.ContainerName))
            return new Result(Outcome.NotConfigured);

        var blob = new BlobContainerClient(_connectionString, _options.ContainerName.Trim()).GetBlobClient(fileName);
        if (!blob.CanGenerateSasUri)
            return new Result(Outcome.NotConfigured);   // connection without an account key cannot sign
        if (!await blob.ExistsAsync(cancellationToken))
            return new Result(Outcome.NotFound);

        var expires = DateTimeOffset.UtcNow.Add(LinkLifetime(_options.LinkMinutes));
        var sas = new BlobSasBuilder(BlobSasPermissions.Read, expires)
        {
            BlobContainerName = blob.BlobContainerName,
            BlobName = blob.Name,
            Resource = "b",
            StartsOn = DateTimeOffset.UtcNow.AddMinutes(-5),   // tolerate clock skew
            Protocol = SasProtocol.Https,
        };
        return new Result(Outcome.Ok, blob.GenerateSasUri(sas), expires);
    }

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9_\-]{0,119}\.(mp4|webm)$")]
    private static partial Regex FileNamePattern();
}
