using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;

namespace SaaSApp.Api.Services;

/// <summary>What the viewer answered. <c>FileId</c> and <c>Token</c> are set only when <c>Status</c> is 200.</summary>
public sealed record ViewerUploadReply(int Status, string? FileId, string? Token, string? Mode, string? Error);

/// <summary>Hands a document to the viewer host with this environment's caller key, so browsers never hold that key.</summary>
public interface IViewerUploadClient
{
    Task<ViewerUploadReply> UploadAsync(Stream content, string fileName, string? contentType, CancellationToken cancellationToken);

    /// <summary>Converts a document (e.g. .docx) to PDF through the viewer. Pdf is set only when Status is 200.</summary>
    Task<ViewerConvertReply> ConvertToPdfAsync(Stream content, string fileName, CancellationToken cancellationToken);
}

/// <summary>What the viewer answered to a PDF conversion.</summary>
public sealed record ViewerConvertReply(int Status, byte[]? Pdf, string? Error);

public sealed class ViewerUploadClient : IViewerUploadClient
{
    public const string KeyHeader = "X-Api-Key";

    private readonly HttpClient _http;
    private readonly ViewerOptions _options;
    private readonly ILogger<ViewerUploadClient> _logger;

    public ViewerUploadClient(HttpClient http, IOptions<ViewerOptions> options, ILogger<ViewerUploadClient> logger)
    {
        _http = http;
        _options = options.Value;
        _logger = logger;
    }

    public async Task<ViewerConvertReply> ConvertToPdfAsync(Stream content, string fileName, CancellationToken cancellationToken)
    {
        var baseUrl = (_options.BaseUrl ?? string.Empty).Trim().TrimEnd('/');
        if (string.IsNullOrWhiteSpace(_options.ApiKey) || baseUrl.Length == 0)
            return new ViewerConvertReply(503, null, "The document viewer is not configured.");

        using var form = new MultipartFormDataContent();
        // The extension tells Collabora which import filter to use.
        form.Add(new StreamContent(content), "document", fileName);

        using var request = new HttpRequestMessage(HttpMethod.Post, baseUrl + "/convert/pdf") { Content = form };
        request.Headers.Add(KeyHeader, _options.ApiKey);

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(_options.TimeoutSeconds, 5, 600)));
        try
        {
            using var response = await _http.SendAsync(request, timeout.Token);
            var status = (int)response.StatusCode;
            if (status == 401)
            {
                _logger.LogError("The viewer refused this environment's caller key (401). Check Viewer__ApiKey against VIEWER_API_KEYS.");
                return new ViewerConvertReply(503, null, "The document viewer is not configured.");
            }
            if (status < 200 || status > 299)
            {
                _logger.LogWarning("The viewer answered {Status} to a PDF conversion of {FileName}.", status, fileName);
                return new ViewerConvertReply(502, null, "The file could not be converted to PDF.");
            }

            var pdf = await response.Content.ReadAsByteArrayAsync(timeout.Token);
            return pdf.Length == 0
                ? new ViewerConvertReply(502, null, "The converted PDF is empty.")
                : new ViewerConvertReply(200, pdf, null);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return new ViewerConvertReply(504, null, "The document viewer took too long.");
        }
        catch (HttpRequestException ex)
        {
            _logger.LogWarning(ex, "The viewer could not be reached for a PDF conversion.");
            return new ViewerConvertReply(502, null, "The document viewer could not be reached.");
        }
    }

    public async Task<ViewerUploadReply> UploadAsync(Stream content, string fileName, string? contentType, CancellationToken cancellationToken)
    {
        var baseUrl = (_options.BaseUrl ?? string.Empty).Trim().TrimEnd('/');
        if (string.IsNullOrWhiteSpace(_options.ApiKey) || baseUrl.Length == 0)
            return new ViewerUploadReply(503, null, null, null, "The document viewer is not configured.");

        using var form = new MultipartFormDataContent();
        var file = new StreamContent(content);
        if (!string.IsNullOrWhiteSpace(contentType))
            file.Headers.ContentType = MediaTypeHeaderValue.Parse(contentType);
        // The viewer picks Collabora's import filter from the file extension, so the name must keep it.
        form.Add(file, "document", fileName);

        using var request = new HttpRequestMessage(HttpMethod.Post, baseUrl + "/upload") { Content = form };
        request.Headers.Add(KeyHeader, _options.ApiKey);

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(_options.TimeoutSeconds, 5, 600)));
        try
        {
            using var response = await _http.SendAsync(request, timeout.Token);
            var body = await response.Content.ReadAsStringAsync(timeout.Token);
            var status = (int)response.StatusCode;
            if (status == 401)
            {
                // Our key is wrong or the viewer has none for this environment. A configuration problem, not the user's.
                _logger.LogError("The viewer refused this environment's caller key (401). Check Viewer__ApiKey against VIEWER_API_KEYS.");
                return new ViewerUploadReply(503, null, null, null, "The document viewer is not configured.");
            }
            if (status < 200 || status > 299)
            {
                _logger.LogWarning("The viewer answered {Status} to an upload.", status);
                return new ViewerUploadReply(502, null, null, null, "The document viewer could not take this file.");
            }

            using var json = JsonDocument.Parse(body);
            var root = json.RootElement;
            var fileId = root.TryGetProperty("fileId", out var f) ? f.GetString() : null;
            var token = root.TryGetProperty("token", out var t) ? t.GetString() : null;
            var mode = root.TryGetProperty("mode", out var m) ? m.GetString() : null;
            if (string.IsNullOrWhiteSpace(fileId) || string.IsNullOrWhiteSpace(token))
                return new ViewerUploadReply(502, null, null, null, "The document viewer gave an unexpected answer.");
            return new ViewerUploadReply(200, fileId, token, mode, null);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return new ViewerUploadReply(504, null, null, null, "The document viewer took too long.");
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException)
        {
            _logger.LogWarning(ex, "The viewer could not be reached.");
            return new ViewerUploadReply(502, null, null, null, "The document viewer could not be reached.");
        }
    }
}
