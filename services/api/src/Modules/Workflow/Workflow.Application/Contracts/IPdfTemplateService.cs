namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>A saved PDF template in the tenant's template library (list view, without the JSON).</summary>
public sealed record PdfTemplateSummaryDto(
    Guid Id,
    string Name,
    string? Description,
    int PageCount,
    int ElementCount,
    DateTime CreatedAtUtc,
    string? CreatedBy,
    DateTime ModifiedAtUtc,
    string? ModifiedBy);

/// <summary>A saved PDF template with its designer JSON (same format the Document Generator renders).</summary>
public sealed record PdfTemplateDto(
    Guid Id,
    string Name,
    string? Description,
    string TemplateJson,
    int PageCount,
    int ElementCount,
    DateTime CreatedAtUtc,
    string? CreatedBy,
    DateTime ModifiedAtUtc,
    string? ModifiedBy);

public sealed record PdfTemplateUpsertDto(
    string Name,
    string? Description,
    string TemplateJson);

/// <summary>
/// Tenant library of PDF templates for the Document Generator block: built in
/// Settings → PDF Templates or saved from a workflow, then picked in any workflow.
/// </summary>
public interface IPdfTemplateService
{
    Task<IReadOnlyList<PdfTemplateSummaryDto>> ListAsync(Guid tenantId, CancellationToken cancellationToken = default);

    Task<PdfTemplateDto?> GetAsync(Guid tenantId, Guid id, CancellationToken cancellationToken = default);

    /// <exception cref="ArgumentException">Name missing or taken, or the JSON is not a template.</exception>
    Task<PdfTemplateDto> CreateAsync(Guid tenantId, string? userName, PdfTemplateUpsertDto request, CancellationToken cancellationToken = default);

    /// <exception cref="ArgumentException">Name missing or taken, or the JSON is not a template.</exception>
    Task<PdfTemplateDto?> UpdateAsync(Guid tenantId, Guid id, string? userName, PdfTemplateUpsertDto request, CancellationToken cancellationToken = default);

    Task<bool> DeleteAsync(Guid tenantId, Guid id, CancellationToken cancellationToken = default);
}
