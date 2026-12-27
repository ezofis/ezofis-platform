using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>A "Filename" field on a folder always gets the uploaded file's own name during upload/OCR.</summary>
public sealed class RepositoryFilenameFieldInjectionTests
{
    private static RepositoryFieldDto Field(string name, string sql, int level, bool folder = false) =>
        new(Guid.NewGuid(), name, sql, "SHORT_TEXT", level, false, folder);

    [Fact]
    public void OcrFieldList_FilenameValueFromOcr_IsReplacedWithUploadName()
    {
        var fields = new[] { Field("Invoice Number", "InvoiceNumber", 1, folder: true), Field("Filename", "Filename", 2, folder: true) };
        var ocr = new[] { new UploadIndexFieldDto("Invoice Number", "INV-1"), new UploadIndexFieldDto("Filename", "Tax Invoice") };

        var result = RepositoryNamingFieldMetadataInjector.ApplyToOcrFieldList(fields, ocr, "scan_001.pdf")!;

        Assert.Equal("scan_001.pdf", result.Single(f => f.Name == "Filename").Value);
        Assert.Equal("INV-1", result.Single(f => f.Name == "Invoice Number").Value);
    }

    [Fact]
    public void OcrFieldList_MissingFilename_IsAdded()
    {
        var fields = new[] { Field("File Name", "FileName", 1, folder: true) };

        var result = RepositoryNamingFieldMetadataInjector.ApplyToOcrFieldList(fields, null, "report.pdf")!;

        var entry = Assert.Single(result);
        Assert.Equal("File Name", entry.Name);
        Assert.Equal("report.pdf", entry.Value);
    }

    [Fact]
    public void OcrFieldList_FilenameNotNamingField_IsStillFilled()
    {
        // Filename is a plain field; the archive naming field is "Request No" (dedicated, highest level).
        var fields = new[]
        {
            Field("Year", "Year", 1, folder: true),
            Field("filename", "filename", 2),
            Field("Request No", "RequestNo", 5),
        };

        var result = RepositoryNamingFieldMetadataInjector.ApplyToOcrFieldList(fields, new[] { new UploadIndexFieldDto("filename", "null") }, "a.pdf")!;

        Assert.Equal("a.pdf", Assert.Single(result).Value);
    }

    [Fact]
    public void OcrFieldList_NoFilenameField_IsUnchanged()
    {
        var fields = new[] { Field("Request No", "RequestNo", 1, folder: true) };
        var ocr = new[] { new UploadIndexFieldDto("Request No", "R-9") };

        var result = RepositoryNamingFieldMetadataInjector.ApplyToOcrFieldList(fields, ocr, "a.pdf");

        Assert.Same(ocr, result);
    }

    [Fact]
    public void Metadata_FilenameNotNamingField_IsFilledAndNamingFieldUntouched()
    {
        var fields = new[]
        {
            Field("Year", "Year", 1, folder: true),
            Field("Request No", "RequestNo", 2, folder: true),
            Field("File Name", "File_Name", 0),
        };
        var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["RequestNo"] = "R-1",
            ["File Name"] = "garbage from OCR",
        };

        RepositoryNamingFieldMetadataInjector.InjectFromOriginalFileName(fields, metadata, "upload.pdf");

        Assert.Equal("upload.pdf", metadata["File_Name"]);
        Assert.False(metadata.ContainsKey("File Name"));
        Assert.Equal("R-1", metadata["RequestNo"]);
    }

    [Fact]
    public void Metadata_NamingFieldNotFilename_IsNeverOverwritten()
    {
        var fields = new[] { Field("Request No", "RequestNo", 1, folder: true) };
        var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        RepositoryNamingFieldMetadataInjector.InjectFromOriginalFileName(fields, metadata, "upload.pdf");

        Assert.Empty(metadata);
    }

    [Theory]
    [InlineData("EMP-001", "EMP-001")]
    [InlineData("", "REQ-2")]
    public void TicketReference_FillsNamingFieldOnlyWhenEmpty(string current, string expected)
    {
        // The file is named after Employee ID, so the value matching the file name is normal.
        var fields = new[] { Field("Employee", "Employee", 1, folder: true), Field("Employee ID", "EmployeeId", 2, folder: true) };
        var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { ["EmployeeId"] = current };

        RepositoryNamingFieldMetadataInjector.ApplyFallbackIfMissing(fields, metadata, "REQ-2");

        Assert.Equal(expected, metadata["EmployeeId"]);
    }
}
