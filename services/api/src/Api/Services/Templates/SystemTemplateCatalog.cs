namespace SaaSApp.Api.Services.Templates;

/// <summary>The modules that offer system templates. The route segment is the module name.</summary>
public static class TemplateModules
{
    public const string Workflows = "workflows";
    public const string Agents = "agents";
    public const string Folders = "folders";
    public const string Forms = "forms";
    public const string Tables = "tables";

    public static readonly IReadOnlyList<string> All = [Workflows, Agents, Folders, Forms, Tables];

    public static bool IsKnown(string? module) =>
        module != null && All.Contains(module, StringComparer.OrdinalIgnoreCase);
}

/// <summary>
/// One read-only, system-defined template. <c>Strip</c> is the one-line flow, folder structure or column list shown on the card;
/// <c>Badge</c> is a small count such as "12 test cases" or "9 fields".
/// </summary>
public sealed record SystemTemplate(
    string Id,
    string Module,
    string Title,
    string Description,
    string Category,
    string Icon,
    string? Strip,
    IReadOnlyList<string> Tags,
    string? Badge = null);

/// <summary>The six templates of every module. They are never changed: using one makes a new, editable copy.</summary>
public static class SystemTemplateCatalog
{
    private static readonly IReadOnlyList<SystemTemplate> Items =
    [
        // Workflows
        new("ap", TemplateModules.Workflows, "Accounts Payable", "Extract invoice lines, run 3-way PO matching, and route exceptions for approval.", "Finance", "receipt_long",
            "Email / Upload → Invoice Agent → PO Master → Approver", ["Invoice Agent", "PO Master Table", "Approval Policy"]),
        new("pr", TemplateModules.Workflows, "Purchase Request", "Collect team spend requests, check budget thresholds, and issue approved POs.", "Procurement", "shopping_cart_checkout",
            "Intake Form → Budget Policy → Manager → PO Issue", ["PR Form", "Policy Matrix", "Vendor Lookup"]),
        new("vendor", TemplateModules.Workflows, "Vendor Onboarding", "Verify tax IDs, insurance certificates, and bank details before activating suppliers.", "Procurement", "storefront",
            "Vendor Portal → KYC Agent → Compliance → Vendor Master", ["Portal Form", "Vendor Agent", "Vendor Details Table"]),
        new("sales", TemplateModules.Workflows, "Sales Order Processing", "Capture customer POs, validate SKU pricing, and push confirmed orders to fulfillment.", "Sales & Ops", "inventory_2",
            "Customer Email → Order Agent → Price Lookup → ERP Sync", ["Order Agent", "Rate Card Table", "CRM Sync"]),
        new("enquiries", TemplateModules.Workflows, "Enquiries & RFQ Triage", "Qualify incoming RFQs, extract technical specs, and prepare estimator-ready summaries.", "Sales & Ops", "mark_email_read",
            "Inbox → Enquiries Agent → Spec Check → Quote Prep", ["Qualifier Agent", "RFQ Fields Table", "Quote Folder"]),
        new("expense", TemplateModules.Workflows, "Expense Reimbursement", "Scan employee receipts, verify policy limits, and batch approved claims for payout.", "Finance", "credit_card",
            "Receipt Form → Policy Check → Manager → Finance Payout", ["Expense Form", "Spend Policy", "Audit Folder"]),

        // Agents
        new("inv", TemplateModules.Agents, "Invoice Processing Agent", "Extracts header & line-item totals from PDFs and matches them against PO Master.", "Accounts Payable", "receipt",
            null, ["Invoice Fields", "PO Master Lookup"], "12 test cases"),
        new("enq", TemplateModules.Agents, "Enquiries Qualifier", "Reads incoming emails and attachments, flags missing specs, and summarizes urgency.", "Customer Intake", "support_agent",
            null, ["RFQ Fields", "Service Region Lookup"], "8 test cases"),
        new("quote", TemplateModules.Agents, "Quote Estimator", "Calculates priced estimates using approved SKU rate cards and discount policy rules.", "Sales & Pricing", "calculate",
            null, ["Rate Card Lookup", "Discount Policy"], "10 test cases"),
        new("vendor", TemplateModules.Agents, "Vendor Evaluation Agent", "Checks W-9, insurance expiry, and sanctions lists before approving new suppliers.", "Compliance & Risk", "verified_user",
            null, ["Vendor Fields", "Risk Policy Matrix"], "9 test cases"),
        new("pr", TemplateModules.Agents, "Purchase Request Reviewer", "Validates cost center codes, checks spend limits, and recommends auto-approval or escalation.", "Procurement", "fact_check",
            null, ["PR Fields", "Approval Policy"], "7 test cases"),
        new("contract", TemplateModules.Agents, "Contract Clause Extractor", "Pulls renewal dates, payment terms, and liability caps from signed MSAs and SOWs.", "Legal & Ops", "gavel",
            null, ["Contract Fields", "Clause Policy"], "6 test cases"),

        // Folders
        new("ap-archive", TemplateModules.Folders, "Accounts Payable Archive", "Organizes invoices by Supplier, PO Number, and Document Type with matched-status badges.", "Auto-filed by Supplier", "folder_special",
            "By Supplier / By PO / By Month", []),
        new("kyc-vault", TemplateModules.Folders, "Vendor Onboarding & KYC Vault", "Stores W-9s, insurance certificates, and bank letters with automatic expiry reminders.", "Compliance Ready", "verified_user",
            "Vendor Name / Tax & Legal / Bank", []),
        new("rfq-lib", TemplateModules.Folders, "RFQ & Proposals Library", "Keeps incoming customer specs, CAD drawings, and generated quote packages together.", "Sales & Engineering", "description",
            "Project / Specs / Quotes", []),
        new("po-receipts", TemplateModules.Folders, "Purchase Orders & Receipts", "Links issued POs with packing slips and delivery confirmations for 3-way matching.", "Procurement", "inventory",
            "Open POs / Matched / Closed", []),
        new("audit", TemplateModules.Folders, "Audit & Compliance Records", "Tamper-evident archive for approval trails, signed documents, and regulatory exports.", "7-Year Retention", "policy",
            "Fiscal Year / Audit Logs", []),
        new("contracts", TemplateModules.Folders, "Contracts & MSAs", "Tracks active vendor agreements, SOWs, and renewal windows in one searchable space.", "Legal", "handshake",
            "Active / Renewing Soon / Expired", []),

        // Forms
        new("pr-form", TemplateModules.Forms, "Purchase Request Form", "Captures item details, cost center, and vendor quote with live budget policy checks.", "Internal Staff", "shopping_bag",
            null, [], "9 fields · Policy linked"),
        new("vendor-form", TemplateModules.Forms, "Vendor Onboarding Portal Form", "Self-service supplier registration with tax ID validation, bank details, and W-9 upload.", "External Portal", "domain_add",
            null, [], "12 fields · KYC Table"),
        new("rfq-form", TemplateModules.Forms, "Customer Enquiry & RFQ Intake", "Structured intake for project specs, delivery deadlines, and site drawings.", "External Portal", "request_quote",
            null, [], "8 fields · RFQ Table"),
        new("expense-form", TemplateModules.Forms, "Expense Claim Submission", "Mobile-friendly receipt upload with automatic currency conversion and category rules.", "Internal Staff", "receipt_long",
            null, [], "7 fields · Spend Policy"),
        new("sku-form", TemplateModules.Forms, "New Item / SKU Request", "Standardizes part numbers, unit of measure, and preferred supplier mapping.", "Operations", "qr_code_2",
            null, [], "10 fields · Item Master"),
        new("access-form", TemplateModules.Forms, "IT Access & Software Request", "Collects role, system access level, and manager sign-off for compliance.", "Internal Staff", "badge",
            null, [], "6 fields · Approval Table"),

        // Tables
        new("vendor-details", TemplateModules.Tables, "Vendor Details", "Master supplier directory with vendor codes, payment terms, tax IDs, and status.", "Lookup", "storefront",
            "Supplier Code · Name · Terms · Status", []),
        new("po-master", TemplateModules.Tables, "PO Master", "Live purchase order ledger synced from ERP for 3-way invoice matching.", "Active Data", "receipt_long",
            "PO Number · Vendor · Amount · Balance", []),
        new("doc-fields", TemplateModules.Tables, "Invoice & RFQ Extraction Fields", "Standard field schema and extraction prompts for AP invoices and RFQ packages.", "Field", "view_column",
            "Field Key · Group · Type · Prompt", []),
        new("approval-policy", TemplateModules.Tables, "Approval Policy Matrix", "Department spend limits and required approver roles for automated routing.", "Policy", "gavel",
            "Department · Limit · Approver · SLA", []),
        new("gl-codes", TemplateModules.Tables, "GL Account & Cost Center Map", "Maps expense categories and departments to ERP general ledger codes.", "Lookup", "account_balance",
            "Cost Center · GL Code · Category", []),
        new("sla-rules", TemplateModules.Tables, "SLA & Escalation Rules", "Defines response targets and escalation owners by request priority.", "Policy", "schedule",
            "Priority · Target Hours · Escalate To", []),
    ];

    public static IReadOnlyList<SystemTemplate> ForModule(string module) =>
        Items.Where(t => string.Equals(t.Module, module, StringComparison.OrdinalIgnoreCase)).ToList();

    public static SystemTemplate? Find(string module, string id) =>
        Items.FirstOrDefault(t =>
            string.Equals(t.Module, module, StringComparison.OrdinalIgnoreCase) &&
            string.Equals(t.Id, id, StringComparison.OrdinalIgnoreCase));
}
