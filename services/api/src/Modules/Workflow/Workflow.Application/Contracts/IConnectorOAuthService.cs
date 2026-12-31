using SaaSApp.Workflow.Application.Connectors;

namespace SaaSApp.Workflow.Application.Contracts;

public interface IConnectorOAuthService
{
    Task<IReadOnlyList<ConnectorProviderPublicDto>> ListProvidersAsync(CancellationToken cancellationToken = default);

    Task<ConnectorOAuthAuthorizeResponse> BeginAuthorizeAsync(
        ConnectorOAuthAuthorizeRequest request,
        CancellationToken cancellationToken = default);

    Task<string> CompleteCallbackAsync(
        string? code,
        string? state,
        string? error,
        string? realmId = null,
        CancellationToken cancellationToken = default);

    Task<ConnectorOAuthStatusDto?> RefreshAsync(Guid connectorId, CancellationToken cancellationToken = default);

    Task<ConnectorOAuthStatusDto?> DisconnectAsync(Guid connectorId, CancellationToken cancellationToken = default);

    Task<ConnectorOAuthStatusDto?> GetStatusAsync(Guid connectorId, CancellationToken cancellationToken = default);

    Task EnsureValidAccessTokenAsync(Guid connectorId, CancellationToken cancellationToken = default);

    /// <summary>Valid (refreshed when needed) access token for a connected OAuth connector.</summary>
    Task<string> GetValidAccessTokenAsync(Guid connectorId, CancellationToken cancellationToken = default);

    Task<ConnectorFileListResponse> ListFilesAsync(Guid connectorId, string? path, CancellationToken cancellationToken = default);

    Task UploadFileAsync(
        Guid connectorId,
        string path,
        string fileName,
        Stream content,
        string? contentType,
        CancellationToken cancellationToken = default);

    Task<(Stream Content, string ContentType, string FileName)> DownloadFileAsync(
        Guid connectorId,
        string path,
        CancellationToken cancellationToken = default);

    Task<ConnectorMailSummaryDto> GetMailSummaryAsync(
        Guid connectorId,
        CancellationToken cancellationToken = default);

    Task<ConnectorGmailMessageListResponse> ListGmailMessagesAsync(
        Guid connectorId,
        int maxResults,
        string? query,
        bool unreadOnly = false,
        CancellationToken cancellationToken = default);

    Task<ConnectorGmailMessageDto> GetMailMessageAsync(
        Guid connectorId,
        string messageId,
        CancellationToken cancellationToken = default);

    Task<ConnectorGmailMessageDto?> GetTopMailMessageAsync(
        Guid connectorId,
        bool unreadOnly = true,
        string? query = null,
        CancellationToken cancellationToken = default);

    /// <summary>The whole email of an IMAP mailbox as .eml bytes.</summary>
    Task<byte[]> GetImapMessageRawAsync(
        Guid connectorId,
        string messageId,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Signs in to an IMAP mailbox and saves it as a connected connector (the password encrypted). The same address
    /// connected again updates its connector. Returns the connector id.
    /// </summary>
    Task<Guid> ConnectImapAsync(
        string email,
        string username,
        string password,
        string host,
        int port,
        bool privateToOwner = false,
        CancellationToken cancellationToken = default);

    Task MarkMailMessageReadAsync(
        Guid connectorId,
        string messageId,
        CancellationToken cancellationToken = default);

    Task<(Stream Content, string ContentType, string FileName)> DownloadGmailAttachmentAsync(
        Guid connectorId,
        string messageId,
        string attachmentId,
        CancellationToken cancellationToken = default);

    Task<(string HistoryId, DateTime? ExpirationUtc)> WatchGmailAsync(
        Guid connectorId,
        string topicName,
        CancellationToken cancellationToken = default);

    Task<ConnectorQuickBooksMasterListResponse> ListQuickBooksMastersAsync(
        Guid connectorId,
        string masterType,
        int maxResults,
        CancellationToken cancellationToken = default,
        int startPosition = 1);

    /// <summary>The account id the provider gave at sign-in (QuickBooks: the company's realmId), or null.</summary>
    Task<string?> GetExternalAccountIdAsync(Guid connectorId, CancellationToken cancellationToken = default);

    Task<ConnectorQuickBooksDocumentListResponse> ListQuickBooksDocumentsAsync(
        Guid connectorId,
        string documentType,
        int maxResults,
        CancellationToken cancellationToken = default,
        int startPosition = 1);

    Task<(Stream Content, string ContentType, string FileName)> DownloadQuickBooksDocumentPdfAsync(
        Guid connectorId,
        string documentType,
        string documentId,
        CancellationToken cancellationToken = default);

    /// <summary>Look up full Purchase Order by PO Number (QBO DocNumber) for AP Agent invoice matching.</summary>
    Task<ConnectorQuickBooksPoLookupResponse> LookupQuickBooksPurchaseOrderAsync(
        Guid connectorId,
        string poNumber,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// QuickBooks vendors (active and inactive) whose <paramref name="field"/> equals <paramref name="value"/>, as QuickBooks'
    /// raw JSON, at most <paramref name="limit"/>. Field: "Name" (DisplayName, then CompanyName) or "Id". Read only.
    /// </summary>
    Task<IReadOnlyList<string>> FindQuickBooksVendorsAsync(
        Guid connectorId,
        string field,
        string value,
        int limit,
        CancellationToken cancellationToken = default);

    /// <summary>Look up SAP S/4 Purchase Order by PO number using connected XSUAA token.</summary>
    Task<ConnectorSapXsuaaPoLookupResponse> LookupSapPurchaseOrderAsync(
        Guid connectorId,
        ConnectorSapXsuaaPoLookupRequest request,
        CancellationToken cancellationToken = default);

    /// <summary>Fetch a small sample of SAP purchase orders ($top, max 10) for connectivity checks.</summary>
    Task<ConnectorSapPoSampleResponse> SampleSapPurchaseOrdersAsync(
        Guid connectorId,
        ConnectorSapPoSampleRequest request,
        CancellationToken cancellationToken = default);

    /// <summary>One page of the SAP purchase orders, in number order (at most 1,000 a page).</summary>
    Task<IReadOnlyList<ConnectorSapXsuaaPurchaseOrderDto>> ListSapPurchaseOrdersAsync(
        Guid connectorId,
        int skip,
        int top,
        CancellationToken cancellationToken = default);
}
