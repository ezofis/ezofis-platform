using SaaSApp.Reporting.Application.Contracts;
using SaaSApp.Users.Application.Roles.Queries.GetRoleById;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services;

/// <summary>What each object's ETag is made of (see <see cref="ContentEtag"/>).</summary>
public static class ContentEtagViews
{
    public static string Of(PdfTemplateDto t) => ContentEtag.Of(new { t.Name, t.Description, t.TemplateJson });

    // Secrets in ConfigJson are masked in the answer; token refreshes change status and times, not what a person edits.
    public static string Of(ConnectorDto c) => ContentEtag.Of(new { c.Name, c.ProviderCode, c.ConfigJson, c.IsDefault });

    public static string Of(GetRoleByIdQueryResult r) => ContentEtag.Of(new
    {
        r.RoleName,
        r.Description,
        Users = r.Users.OrderBy(u => u).ToArray(),
        r.PermissionKeys,
        Actions = r.Actions?.OrderBy(a => a.Key, StringComparer.Ordinal)
            .Select(a => new { a.Key, Values = a.Value.OrderBy(v => v, StringComparer.Ordinal).ToArray() }).ToArray(),
    });

    public static string Of(ReportBuilderConfig r) => ContentEtag.Of(new
    {
        r.Name, r.Description, r.Domain, r.SourceType, r.SourceForm, r.SourceFormId, r.WorkflowId, r.SourceId, r.Fields,
        r.FieldSettings, r.Filters, r.CustomFields, r.Schedule, r.Scheduled, r.SharedGroups, r.SharedUsers, r.Status, r.Visibility,
    });
}
