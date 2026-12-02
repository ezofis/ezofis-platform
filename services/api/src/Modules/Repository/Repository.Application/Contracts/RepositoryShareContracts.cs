using System.Text.Json;

namespace SaaSApp.Repository.Application.Contracts;

public sealed record CreateRepositoryItemShareRequest(
    string Email,
    string? Message = null,
    /// <summary>
    /// When true (default), creates a guest <c>TenantUser</c> and document-security grants
    /// so the recipient can open this repository and see only the shared file (+ their uploads).
    /// </summary>
    bool ProvisionGuestUser = true,
    Guid? WorkflowInstanceId = null,
    /// <summary>
    /// Invite permission (same UX as workflow share): <c>0</c> = Can View, <c>1</c> = Can Edit (upload).
    /// </summary>
    int Action = 0,
    /// <summary>When the link stops working (UTC). Default: the configured share expiry. At most one year ahead.</summary>
    DateTime? ExpiresAtUtc = null,
    /// <summary>Also add the recipient to the organization's user list (uses one licence) instead of sharing as an external guest.</summary>
    bool AddToUserList = false);

/// <summary>
/// Share a live filtered view of a repository (folder access + filter only).
/// Recipient sees current matching files and any new files that match the same filters.
/// </summary>
public sealed class CreateRepositoryFilterShareRequest
{
    public string Email { get; init; } = "";

    /// <summary>JSON object, e.g. <c>{ "Supplier": "APC-T001" }</c>.</summary>
    public JsonElement? Filters { get; init; }

    /// <summary>Optional alternate when filters are sent as a JSON string.</summary>
    public string? FiltersJson { get; init; }

    public string? Message { get; init; }
    public bool ProvisionGuestUser { get; init; } = true;

    /// <summary>0 = Can View, 1 = Can Edit (upload).</summary>
    public int Action { get; init; }
}

/// <summary>
/// Share a repository dashboard with an external user.
/// Guest can open the dashboard and browse documents in that dashboard's repository (live).
/// </summary>
public sealed class CreateDashboardShareRequest
{
    public string Email { get; init; } = "";

    /// <summary>Repository scoped by the dashboard (required for document access).</summary>
    public Guid? RepositoryId { get; init; }

    /// <summary>Optional workflow-scoped dashboard.</summary>
    public Guid? WorkflowId { get; init; }

    public string? Message { get; init; }
    public bool ProvisionGuestUser { get; init; } = true;

    /// <summary>0 = Can View, 1 = Can Edit (upload).</summary>
    public int Action { get; init; }
}

/// <summary>Workflow ticket shown in the share email instead of the document details.</summary>
public sealed record WorkflowShareEmailTicket(string WorkflowName, string? RequestNo);

public sealed record CreateWorkflowInboxShareRequest(
    string Email,
    Guid RepositoryId,
    Guid ItemId,
    string? Message = null,
    /// <summary>
    /// Inbox action flag for the shared ticket: <c>1</c> (default) = show verify/approve buttons,
    /// <c>0</c> = hide action buttons in the UI.
    /// </summary>
    int Action = 1,
    /// <summary>When the link stops working (UTC). Default: the configured share expiry. At most one year ahead.</summary>
    DateTime? ExpiresAtUtc = null,
    /// <summary>Also add the recipient to the organization's user list (uses one licence).</summary>
    bool AddToUserList = false);

/// <summary>A person a file or workflow request is shared with (the "People with access" list).</summary>
public sealed record RepositoryItemShareListItemDto(
    Guid ShareId,
    string RecipientEmail,
    /// <summary>0 = View only, 1 = Can edit (file) / Can act (workflow request).</summary>
    int Action,
    string Permission,
    DateTime SharedAtUtc,
    DateTime ExpiresAtUtc,
    Guid SharedByUserId,
    /// <summary>True when the current user shared it, so they can change or remove it.</summary>
    bool CanManage,
    Guid? WorkflowInstanceId);

/// <summary>Change an active share. Fields left out stay as they are.</summary>
public sealed record UpdateRepositoryItemShareRequest(
    /// <summary>0 = View only, 1 = Can edit (file) / Can act (workflow request).</summary>
    int? Action = null,
    /// <summary>New expiry (UTC). Must be in the future and at most one year ahead.</summary>
    DateTime? ExpiresAtUtc = null);

public sealed record CreateRepositoryItemShareResult(
    Guid ShareId,
    string ShareToken,
    Guid SourceRepositoryId,
    Guid? SourceItemId,
    string RecipientEmail,
    DateTime ExpiresAtUtc,
    /// <summary>
    /// Invite link (same as workflow share): <c>/sign-in?shareToken=...&amp;email=...&amp;isnew=true|false</c>.
    /// Email is also sent with this URL.
    /// </summary>
    string ShareUrl,
    /// <summary>Guest tenant user id when auto-provisioned; otherwise null.</summary>
    Guid? GuestUserId = null,
    /// <summary>0 = Can View, 1 = Can Edit (upload).</summary>
    int Action = 0,
    /// <summary>True when recipient still needs first-time password / social setup (<c>isnew=true</c> in ShareUrl).</summary>
    bool IsNew = false,
    /// <summary>Same as preview — what the sign-in page should show for this email.</summary>
    bool RequiresPasswordSetup = false,
    IReadOnlyList<string>? AllowedAuthMethods = null,
    Guid? SourceTenantId = null,
    /// <summary>UI label: <c>Can View</c> or <c>Can Edit</c>.</summary>
    string Permission = "Can View",
    /// <summary><c>Item</c>, <c>Filter</c>, or <c>Dashboard</c>.</summary>
    string ShareKind = "Item",
    /// <summary>Stored filters for filter shares (same JSON as create request).</summary>
    string? FiltersJson = null,
    Guid? SourceDashboardId = null,
    Guid? SourceWorkflowId = null);

/// <summary>How a share invite recipient should authenticate.</summary>
public sealed record ShareInviteAuthInfo(
    bool UserExists,
    /// <summary>True when recipient may set a first-time EZOFIS password.</summary>
    bool RequiresPasswordSetup,
    /// <summary>When set, account is locked to this provider only (<c>google</c> or <c>microsoft</c>).</summary>
    string? RequiredSocialProvider,
    /// <summary>
    /// What the sign-in page may offer: <c>password_setup</c>, <c>google</c>, <c>microsoft</c>, <c>password_login</c>.
    /// For new share guests (auth not chosen yet), all three first-time options are returned.
    /// </summary>
    IReadOnlyList<string> AllowedAuthMethods,
    string? LoginType);

/// <summary>Invite email matched and OTP accepted. Caller issues the API access token.</summary>
public sealed record ExternalInviteVerifiedDto(Guid TenantId, string Email);

public sealed record RepositoryItemSharePreviewDto(
    string ShareToken,
    Guid SourceTenantId,
    Guid SourceRepositoryId,
    Guid? SourceItemId,
    string? FileName,
    string? SourceOrganizationName,
    string RecipientEmail,
    DateTime ExpiresAtUtc,
    bool RequiresLogin,
    bool RequiresPasswordSetup,
    /// <summary>When set, account already uses this provider only.</summary>
    string? RequiredSocialProvider,
    /// <summary>Options to show on sign-in. New guests get password_setup + google + microsoft.</summary>
    IReadOnlyList<string> AllowedAuthMethods,
    string? LoginType,
    bool AutoProvisionGuest,
    Guid? WorkflowInstanceId,
    /// <summary>0 = Can View, 1 = Can Edit (upload).</summary>
    int Action = 0,
    /// <summary>UI label: <c>Can View</c> or <c>Can Edit</c>.</summary>
    string Permission = "Can View",
    /// <summary><c>Item</c>, <c>Filter</c>, or <c>Dashboard</c>.</summary>
    string ShareKind = "Item",
    /// <summary>Live filters for filter shares.</summary>
    string? FiltersJson = null,
    string? RepositoryName = null,
    Guid? SourceDashboardId = null,
    Guid? SourceWorkflowId = null,
    /// <summary>Display name of the user who shared it.</summary>
    string? SharedByName = null,
    /// <summary>Email of the user who shared it.</summary>
    string? SharedByEmail = null);

/// <summary>A file that was shared with the logged-in user (for the "Shared with me" list).</summary>
public sealed record SharedWithMeItemDto(
    Guid ShareId,
    string ShareToken,
    Guid SourceRepositoryId,
    Guid? SourceItemId,
    string? FileName,
    string? SourceOrganizationName,
    DateTime SharedAtUtc,
    DateTime ExpiresAtUtc,
    /// <summary>0 = Can View, 1 = Can Edit (upload).</summary>
    int Action = 0,
    /// <summary>UI label: <c>Can View</c> or <c>Can Edit</c>.</summary>
    string Permission = "Can View",
    string ShareKind = "Item",
    string? FiltersJson = null,
    Guid? SourceDashboardId = null,
    Guid? SourceWorkflowId = null);

public interface IRepositoryItemShareService
{
    Task<CreateRepositoryItemShareResult> CreateShareAsync(
        Guid sourceTenantId,
        Guid repositoryId,
        Guid itemId,
        Guid sharedByUserId,
        CreateRepositoryItemShareRequest request,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Share a repository filtered view with an external user. Access is limited to that folder
    /// and the stored filters; new matching files appear automatically.
    /// </summary>
    Task<CreateRepositoryItemShareResult> CreateFilterShareAsync(
        Guid sourceTenantId,
        Guid repositoryId,
        Guid sharedByUserId,
        CreateRepositoryFilterShareRequest request,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Share a dashboard (and its repository documents) with an external user.
    /// Guest can view the dashboard and browse documents in that repository.
    /// </summary>
    Task<CreateRepositoryItemShareResult> CreateDashboardShareAsync(
        Guid sourceTenantId,
        Guid sharedByUserId,
        CreateDashboardShareRequest request,
        Guid dashboardId,
        Guid repositoryId,
        Guid? workflowId,
        CancellationToken cancellationToken = default);

    /// <summary>Workflow inbox share: provisions guest user in tenant and creates read-only file share.</summary>
    Task<CreateRepositoryItemShareResult> CreateWorkflowInboxShareAsync(
        Guid sourceTenantId,
        Guid workflowInstanceId,
        Guid repositoryId,
        Guid itemId,
        Guid sharedByUserId,
        CreateWorkflowInboxShareRequest request,
        WorkflowShareEmailTicket? ticket = null,
        CancellationToken cancellationToken = default);

    /// <summary>Whether the share recipient still needs to set their first password.</summary>
    Task<bool> RecipientRequiresPasswordSetupAsync(
        string shareToken,
        CancellationToken cancellationToken = default);

    Task<RepositoryItemSharePreviewDto?> GetPreviewAsync(
        string shareToken,
        CancellationToken cancellationToken = default);

    /// <summary>Send an OTP only when <paramref name="email"/> is the share recipient.</summary>
    Task RequestShareOtpAsync(string shareToken, string email, CancellationToken cancellationToken = default);

    /// <summary>Verify the share OTP. Returns the tenant and email for API token issuance.</summary>
    Task<ExternalInviteVerifiedDto> VerifyShareOtpAsync(
        string shareToken,
        string email,
        string otp,
        CancellationToken cancellationToken = default);

    /// <summary>Active shares for a logged-in recipient (so they can reopen without the email link).</summary>
    Task<IReadOnlyList<SharedWithMeItemDto>> ListSharesForRecipientAsync(
        string recipientEmail,
        CancellationToken cancellationToken = default);

    /// <summary>Validate share token + viewer email for existing repository API routes.</summary>
    Task<RepositoryShareAccess?> ResolveShareAccessAsync(
        string shareToken,
        string viewerEmail,
        Guid? repositoryId = null,
        Guid? itemId = null,
        CancellationToken cancellationToken = default);

    /// <summary>Active shares of one file (single-file shares, including workflow request shares of that file).</summary>
    Task<IReadOnlyList<RepositoryItemShareListItemDto>> ListSharesForItemAsync(
        Guid sourceTenantId,
        Guid repositoryId,
        Guid itemId,
        Guid currentUserId,
        CancellationToken cancellationToken = default);

    /// <summary>Active shares of one workflow request.</summary>
    Task<IReadOnlyList<RepositoryItemShareListItemDto>> ListSharesForWorkflowInstanceAsync(
        Guid sourceTenantId,
        Guid workflowInstanceId,
        Guid currentUserId,
        CancellationToken cancellationToken = default);

    /// <summary>An active share the user created (sharer only), or null.</summary>
    Task<RepositoryItemShareListItemDto?> GetManageableShareAsync(
        Guid shareId,
        Guid sourceTenantId,
        Guid userId,
        CancellationToken cancellationToken = default);

    /// <summary>Change access and/or expiry of an active share (sharer only). Null when not found.</summary>
    Task<RepositoryItemShareListItemDto?> UpdateShareAsync(
        Guid shareId,
        Guid sourceTenantId,
        Guid userId,
        UpdateRepositoryItemShareRequest request,
        CancellationToken cancellationToken = default);

    Task<bool> RevokeShareAsync(
        Guid shareId,
        Guid sourceTenantId,
        Guid userId,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Active workflow inbox share owner for an instance, if any.
    /// Used to keep the sharer on inbox while the guest holds the task, and to return the next step to the owner.
    /// </summary>
    Task<Guid?> GetActiveWorkflowShareOwnerUserIdAsync(
        Guid workflowInstanceId,
        CancellationToken cancellationToken = default);
}
