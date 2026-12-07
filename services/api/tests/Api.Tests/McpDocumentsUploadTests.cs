using System.Security.Claims;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services.Files;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Api.Tests;

/// <summary>
/// N-05 (slice S8a): <c>doc_classify</c> and <c>doc_ocr_extract</c> take one staged upload (<c>upload_ids</c>, slice S5)
/// instead of a multipart file. The upload belongs to the caller, is read through S5's <see cref="IStagedUploads"/>, and is
/// used up only after the route succeeded.
/// </summary>
public class McpDocumentsUploadTests
{
    private static readonly Guid Tenant = Guid.Parse("55555555-5555-5555-5555-555555555555");
    private static readonly Guid User = Guid.Parse("66666666-6666-6666-6666-666666666666");
    private static readonly Guid Upload = Guid.Parse("77777777-7777-7777-7777-777777777777");
    private const string Conn = "Host=unused";

    private sealed class FakeStaged : IStagedUploads
    {
        public FilesOutcome? Error { get; set; }
        public List<(Guid UserId, Guid UploadId)> Opened { get; } = [];
        public List<(Guid UploadId, string UsedBy)> Used { get; } = [];

        public Task<(StagedUpload? Upload, FilesOutcome? Error)> OpenStagedUploadAsync(Guid tenantId, string connection, Guid userId, Guid uploadId, CancellationToken ct)
        {
            Opened.Add((userId, uploadId));
            if (Error is not null)
                return Task.FromResult<(StagedUpload?, FilesOutcome?)>((null, Error));
            var upload = new StagedUpload(uploadId, "INV-1001.pdf", "application/pdf", 4, null,
                _ => Task.FromResult<Stream>(new MemoryStream("%PDF"u8.ToArray())));
            return Task.FromResult<(StagedUpload?, FilesOutcome?)>((upload, null));
        }

        public Task<bool> MarkStagedUploadUsedAsync(Guid tenantId, string connection, Guid uploadId, string usedBy, CancellationToken ct)
        {
            Used.Add((uploadId, usedBy));
            return Task.FromResult(true);
        }
    }

    private sealed class Tenants : ITenantProvider, ITenantConnectionProvider
    {
        public Guid? GetTenantId() => Tenant;
        public string? ConnectionString => Conn;
        public void SetConnectionString(string connectionString) { }
    }

    private sealed class NoCredits : IActivityCreditCharger
    {
        public Task<bool> TryConsumeAsync(Guid tenantId, Guid? userId, string activityType, string subActivity, string remarks, AiTokenUsage? usage,
            string? identify = null, CancellationToken cancellationToken = default) => Task.FromResult(true);
    }

    private sealed class FakeOcr(int status) : IStaticMetadataOcrClient
    {
        public string? SavedName { get; private set; }
        public string? SavedText { get; private set; }
        public StaticMetadataOcrRequest? Sent { get; private set; }

        public async Task<string> SaveUploadAsync(Guid tenantId, Stream content, string fileName, CancellationToken cancellationToken = default)
        {
            using var reader = new StreamReader(content, Encoding.UTF8);
            SavedText = await reader.ReadToEndAsync(cancellationToken);
            SavedName = fileName;
            return "ocr-static/2026/11/27/inv.pdf";
        }

        public Task<IReadOnlyList<string>?> GetRepositoryParametersAsync(Guid tenantId, Guid repositoryId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<string>?>(null);

        public Task<StaticMetadataOcrProxyResult> ExtractAsync(StaticMetadataOcrRequest request, CancellationToken cancellationToken = default)
        {
            Sent = request;
            return Task.FromResult(new StaticMetadataOcrProxyResult(status, "application/json", """{"ocrResult":[]}"""));
        }
    }

    private sealed class FakeClassifier(int status) : IDocumentIntelligentAgentClient
    {
        public DocumentIntelligentAgentRequest? Sent { get; private set; }

        public Task<DocumentIntelligentAgentProxyResult> ClassifyAsync(DocumentIntelligentAgentRequest request, CancellationToken cancellationToken = default)
        {
            Sent = request;
            return Task.FromResult(new DocumentIntelligentAgentProxyResult(status, "application/json", """{"repository":"Invoices"}"""));
        }
    }

    private static T WithUser<T>(T controller) where T : ControllerBase
    {
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, User.ToString())], "test")) },
        };
        return controller;
    }

    private static StaticMetadataOcrController Ocr(FakeOcr ocr, FakeStaged staged) =>
        WithUser(new StaticMetadataOcrController(ocr, new Tenants(), new NoCredits(), NullLogger<StaticMetadataOcrController>.Instance, staged, new Tenants()));

    private static DocumentIntelligentAgentController Classify(FakeClassifier client, FakeStaged staged) =>
        WithUser(new DocumentIntelligentAgentController(client, new Tenants(), new NoCredits(), staged, new Tenants()));

    private static int Status(IActionResult result) => result switch
    {
        ObjectResult o => o.StatusCode ?? 200,
        ContentResult c => c.StatusCode ?? 200,
        StatusCodeResult s => s.StatusCode,
        _ => 200,
    };

    [Fact]
    public async Task Ocr_reads_the_callers_staged_upload_and_uses_it_up()
    {
        var ocr = new FakeOcr(200);
        var staged = new FakeStaged();

        var result = await Ocr(ocr, staged).ExtractJson(new StaticMetadataOcrJsonRequest { UploadIds = [Upload], Parameters = ["Invoice Number,SHORT_TEXT"] });

        Assert.Equal(200, Status(result));
        Assert.Equal([(User, Upload)], staged.Opened);
        Assert.Equal(("INV-1001.pdf", "%PDF"), (ocr.SavedName, ocr.SavedText));
        Assert.Equal("ocr-static/2026/11/27/inv.pdf", ocr.Sent!.FilePath);
        Assert.Equal([(Upload, "doc_ocr_extract")], staged.Used);
    }

    [Fact]
    public async Task A_failed_read_leaves_the_upload_for_a_retry()
    {
        var staged = new FakeStaged();

        var result = await Ocr(new FakeOcr(502), staged).ExtractJson(new StaticMetadataOcrJsonRequest { UploadIds = [Upload], Parameters = ["Total,NUMBER"] });

        Assert.Equal(502, Status(result));
        Assert.Empty(staged.Used);
    }

    [Fact]
    public async Task S5_refusals_are_passed_on()
    {
        var staged = new FakeStaged { Error = FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_used", "This upload was already used.") };
        var ocr = new FakeOcr(200);

        var result = await Ocr(ocr, staged).ExtractJson(new StaticMetadataOcrJsonRequest { UploadIds = [Upload], Parameters = ["Total,NUMBER"] });

        Assert.Equal(409, Status(result));
        Assert.Null(ocr.Sent);
    }

    [Fact]
    public async Task Exactly_one_upload_id()
    {
        var staged = new FakeStaged();

        var result = await Ocr(new FakeOcr(200), staged).ExtractJson(new StaticMetadataOcrJsonRequest { UploadIds = [Upload, Guid.NewGuid()] });

        Assert.Equal(422, Status(result));
        Assert.Empty(staged.Opened);
    }

    [Fact]
    public async Task Classify_sends_the_staged_file_bytes_and_uses_the_upload_up()
    {
        var client = new FakeClassifier(200);
        var staged = new FakeStaged();

        var result = await Classify(client, staged).ClassifyJson(new DocumentIntelligentAgentJsonRequest { UploadIds = [Upload] });

        Assert.Equal(200, Status(result));
        Assert.Equal("%PDF", Encoding.UTF8.GetString(client.Sent!.FileBytes!));
        Assert.Equal(("INV-1001.pdf", "application/pdf", "1"), (client.Sent.FileName, client.Sent.FileContentType, client.Sent.PageNo));
        Assert.Null(client.Sent.FilePath);
        Assert.Equal([(Upload, "doc_classify")], staged.Used);
    }

    [Fact]
    public async Task Classify_without_upload_ids_is_unchanged()
    {
        var client = new FakeClassifier(200);
        var staged = new FakeStaged();

        await Classify(client, staged).ClassifyJson(new DocumentIntelligentAgentJsonRequest { OcrText = "Invoice INV-1001" });

        Assert.Equal("Invoice INV-1001", client.Sent!.OcrText);
        Assert.Empty(staged.Opened);
    }
}
