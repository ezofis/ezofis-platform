using SaaSApp.Api.Services.Mcp;

namespace SaaSApp.Api.Swagger;

/// <summary>
/// The public API beyond the <see cref="PublicApiAttribute"/> endpoints: the important calls of every area (Workflows,
/// Workflow builder, Folders, Forms, Integrations, Reports, E-sign, Portals, AI agents), picked by tool name (<see cref="Tools"/>) from the MCP route catalogue (contracts/mcp/toolsets/*.yaml,
/// already reviewed for outside callers). Their title and description name the endpoint in the API Playground, and their
/// toolset groups it. Builder, admin, retention, security and other app-only calls stay private.
/// A read-only key may call a route whose safety is <c>read</c>, even a POST (a search).
/// </summary>
public static class PublicApiRoutes
{
    public const string GroupExtension = "x-ezofis-group";

    /// <summary>The public calls, by catalogue tool name. Adding one here makes it public: review it like a [PublicApi] endpoint.</summary>
    public static readonly IReadOnlySet<string> Tools = new HashSet<string>(StringComparer.Ordinal)
    {
        // Workflows: requests, My Inbox, actions
        "workflows_list", "workflow_get", "workflows_search", "workflow_filter_fields",
        "requests_list", "requests_filter", "request_get", "request_start", "request_start_from_document",
        "request_inbox_all", "request_inbox", "request_inbox_counts", "request_move_next", "requests_move_next_bulk",
        "request_next", "request_history", "request_comments", "request_comment_add",
        "request_attachments", "request_attachment_link_add", "requests_sent", "requests_completed",
        // Folders: repositories and documents
        "repositories_list", "repository_get", "docs_list", "doc_get", "docs_query", "doc_filter_fields", "doc_facets",
        "docs_in_folder", "doc_folder_children", "doc_search", "doc_create", "doc_metadata_update", "doc_trash",
        "doc_versions", "doc_comments", "doc_comment_add", "doc_index_all", "doc_index", "doc_ocr_extract",
        // Forms: forms and entries
        "forms_list", "forms_search", "form_get", "form_fields", "form_entries", "form_entries_by_column",
        "form_entry_get", "form_entry_save", "form_entry_upsert", "form_entry_delete",
        // Integrations: connectors and email intake
        "connectors_list", "connector_get", "connector_status", "connector_providers", "connector_files",
        "connector_mail_messages", "connector_mail_message", "mailboxes_list", "mailbox_get", "mailbox_poll", "email_activity",
        // Workflow builder: create, change and publish workflows
        "workflow_create", "workflow_update", "workflow_publish", "workflow_delete", "workflow_design_get",
        "workflow_validate", "workflow_step_types", "workflow_sla_set", "sla_preview",
        // Reports: reports, AI reports, dashboards, PDFs
        "reports_list", "report_get", "report_run", "report_data", "report_create", "report_publish",
        "ai_reports_list", "ai_report_run", "dashboard_data_get", "pdf_templates_list", "pdf_template_generate",
        // E-sign: signature requests
        "sign_requests_pending_for_me", "sign_requests_for_doc", "sign_request_create", "sign_request_get",
        "sign_request_cancel", "sign_request_decline",
        // Portals: list, create, publish
        "portals_list", "portal_get", "portal_create", "portal_publish", "portal_unpublish", "portal_preview_link",
        // AI agents: agents, their runs, templates
        "agents_overview", "agent_get", "agent_versions", "agent_where_used", "agent_run_history", "agent_run_get",
        "agent_try", "agent_activity_workflows", "agent_activity_runs", "agent_activity_retry", "templates_list", "template_install"
    };

    private static readonly Lazy<McpRouteCatalog> Catalog = new(McpRouteCatalog.LoadEmbedded);

    /// <summary>The public catalogue route for a method and route template, or null.</summary>
    public static McpRoute? Find(string? method, string? template)
    {
        if (string.IsNullOrEmpty(method) || string.IsNullOrEmpty(template))
            return null;
        var route = Catalog.Value.Find(method, template);
        return route is not null && route.Tools.Any(Tools.Contains) ? route : null;
    }

    /// <summary>The public catalogue route of a matched endpoint, or null.</summary>
    public static McpRoute? Find(string? method, Endpoint? endpoint) =>
        Find(method, (endpoint as RouteEndpoint)?.RoutePattern.RawText);

    /// <summary>True when a read-only key may call it: the catalogue says it only reads.</summary>
    public static bool ReadsOnly(string? method, Endpoint? endpoint) =>
        string.Equals(Find(method, endpoint)?.Safety, McpSafety.Read, StringComparison.OrdinalIgnoreCase);
}
