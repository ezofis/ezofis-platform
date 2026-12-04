using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Forms.Design;

namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>A workflow that uses a form, with its stored definition.</summary>
public sealed record FormDesignWorkflow(Guid WorkflowId, string Name, bool Published, string? FormId, string Json);

/// <summary>A report built on a form, with its stored definition.</summary>
public sealed record FormDesignReport(Guid ReportId, string Name, string Json);

/// <summary>What the design service reads and locks in the organization's database.</summary>
public interface IFormDesignStore
{
    /// <summary>One writer per form at a time, across instances, so an ETag check and its save cannot interleave.</summary>
    Task<IAsyncDisposable> LockAsync(string formId, CancellationToken cancellationToken = default);

    Task<IReadOnlyList<FormDesignWorkflow>> WorkflowsUsingAsync(string formId, CancellationToken cancellationToken = default);

    Task<IReadOnlyList<FormDesignReport>> ReportsUsingAsync(string formId, CancellationToken cancellationToken = default);
}

/// <summary>Field-level form design (contracts/forms/design-api.md). Refusals throw <see cref="FormDesignException"/>.</summary>
public interface IFormDesignService
{
    Task<JsonObject> CreateAsync(FormDesignCreateRequest request, CancellationToken cancellationToken = default);
    Task<JsonObject> GetAsync(string formId, CancellationToken cancellationToken = default);
    Task<JsonObject> ChangeAsync(string formId, string? ifMatch, FormDesignChange change, CancellationToken cancellationToken = default);
    Task<JsonObject> ValidateAsync(string formId, FormDesignValidateRequest request, CancellationToken cancellationToken = default);
    Task<JsonObject> PreviewAsync(string formId, FormDesignPreviewRequest request, CancellationToken cancellationToken = default);
}
