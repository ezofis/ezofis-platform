using System.Net;
using System.Text.RegularExpressions;
using SaaSApp.Workflow.Infrastructure.Services.ConnectorAdapters;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// Reads a Google Sheet shared as "Anyone with the link can view", with no Google sign-in: Google serves such a
/// sheet as CSV from docs.google.com/spreadsheets/d/{id}/export. Only the sheet id (and tab gid) come from the
/// user's link; the host is fixed, so the link can't point the server anywhere else.
/// </summary>
internal static class GoogleSheetsLinkReader
{
    public const string HttpClientName = nameof(GoogleSheetsLinkReader);
    private const long MaxBytes = 500L * 1024 * 1024;
    private static readonly Regex GidInLink = new(@"[#?&]gid=(\d+)", RegexOptions.Compiled);

    public static async Task<(Stream Content, string FileName)> ReadAsync(
        IHttpClientFactory httpClientFactory, string link, CancellationToken cancellationToken)
    {
        var id = GoogleSheetsConnectorAdapter.ParseSpreadsheetId(link)
            ?? throw new ArgumentException("Paste the link of a Google Sheet (https://docs.google.com/spreadsheets/d/…).");
        var gid = GidInLink.Match(link) is { Success: true } m ? m.Groups[1].Value : null;
        var url = $"https://docs.google.com/spreadsheets/d/{id}/export?format=csv{(gid is null ? string.Empty : $"&gid={gid}")}";

        using var client = httpClientFactory.CreateClient(HttpClientName);
        using var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        var mediaType = response.Content.Headers.ContentType?.MediaType ?? string.Empty;

        // A private sheet answers with Google's sign-in page (HTML or a redirect), not CSV.
        if (response.StatusCode is HttpStatusCode.NotFound)
            throw new ArgumentException("Google Sheet not found. Check the link.");
        if (!response.IsSuccessStatusCode || !mediaType.Contains("csv", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException(
                "EZOFIS can't open this sheet without a Google sign-in. In Google Sheets click Share, set General access to " +
                "\"Anyone with the link\" (Viewer), then try again, or choose a Google Sheets connection.");

        if (response.Content.Headers.ContentLength > MaxBytes)
            throw new ArgumentException("The Google Sheet is larger than 500 MB.");

        var buffer = TabularFileReader.TempFile();
        try
        {
            await using var body = await response.Content.ReadAsStreamAsync(cancellationToken);
            var chunk = new byte[81920];
            int read;
            while ((read = await body.ReadAsync(chunk, cancellationToken)) > 0)
            {
                if (buffer.Length + read > MaxBytes)
                    throw new ArgumentException("The Google Sheet is larger than 500 MB.");
                await buffer.WriteAsync(chunk.AsMemory(0, read), cancellationToken);
            }
        }
        catch
        {
            await buffer.DisposeAsync();
            throw;
        }

        buffer.Position = 0;

        var name = response.Content.Headers.ContentDisposition?.FileNameStar
            ?? response.Content.Headers.ContentDisposition?.FileName?.Trim('"');
        return (buffer, string.IsNullOrWhiteSpace(name) ? "Google Sheet.csv" : name);
    }
}
