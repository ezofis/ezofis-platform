using Npgsql;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using System.Text.Json.Nodes;
using System.Text.Json;
using SaaSApp.Catalog;
using SaaSApp.Catalog.Entities;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Workflow.Infrastructure.Services;

public sealed class ConnectorOAuthService : IConnectorOAuthService
{
    private readonly IConnectorProviderCatalog _providerCatalog;
    private readonly IEnumerable<IConnectorProviderAdapter> _adapters;
    private readonly ITenantContext _tenantContext;
    private readonly ICurrentUserProvider _currentUserProvider;
    private readonly ITenantConnectionStringResolver _connectionResolver;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IConnectorService _connectorService;
    private readonly ConnectorOAuthOptions _options;
    private readonly IConfiguration _configuration;
    private readonly ILogger<ConnectorOAuthService> _logger;
    private readonly ConnectorSecretProtector _secrets;

    public ConnectorOAuthService(
        IConnectorProviderCatalog providerCatalog,
        IEnumerable<IConnectorProviderAdapter> adapters,
        ITenantContext tenantContext,
        ICurrentUserProvider currentUserProvider,
        ITenantConnectionStringResolver connectionResolver,
        ITenantConnectionProvider connectionProvider,
        IConnectorService connectorService,
        IOptions<ConnectorOAuthOptions> options,
        IConfiguration configuration,
        ILogger<ConnectorOAuthService> logger,
        ConnectorSecretProtector secrets)
    {
        _providerCatalog = providerCatalog;
        _adapters = adapters;
        _tenantContext = tenantContext;
        _currentUserProvider = currentUserProvider;
        _connectionResolver = connectionResolver;
        _connectionProvider = connectionProvider;
        _connectorService = connectorService;
        _options = options.Value;
        _configuration = configuration;
        _logger = logger;
        _secrets = secrets;
    }

    public async Task<IReadOnlyList<ConnectorProviderPublicDto>> ListProvidersAsync(CancellationToken cancellationToken = default)
    {
        var providers = await _providerCatalog.ListActiveAsync(cancellationToken);
        var adapterMap = _adapters.ToDictionary(a => a.ProviderCode, StringComparer.OrdinalIgnoreCase);
        return providers.Select(p =>
        {
            adapterMap.TryGetValue(p.ProviderCode, out var adapter);
            return new ConnectorProviderPublicDto(
                p.ProviderCode,
                p.DisplayName,
                !string.IsNullOrWhiteSpace(p.ClientId) && !string.IsNullOrWhiteSpace(p.RedirectUri),
                adapter?.SupportsFiles ?? false,
                adapter?.SupportsGmail ?? false,
                adapter?.SupportsQuickBooks ?? false);
        }).ToList();
    }

    public async Task<ConnectorOAuthAuthorizeResponse> BeginAuthorizeAsync(
        ConnectorOAuthAuthorizeRequest request,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(request.ProviderCode))
            throw new InvalidOperationException("providerCode is required.");

        var emailIntake = IsEmailIntake(request.Purpose);
        var provider = emailIntake
            ? await RequireEmailIntakeProviderAsync(request.ProviderCode, cancellationToken)
            : await RequireProviderAsync(request.ProviderCode, cancellationToken);
        var adapter = RequireAdapter(provider.ProviderCode);
        ValidateProviderConfigured(provider, emailIntake);
        // MailOwl connections are marked, so a later token refresh uses the same provider table.
        var configJson = string.Equals(request.Purpose, UserMailbox.Purpose, StringComparison.OrdinalIgnoreCase)
            ? UserMailboxMarkerJson
            : emailIntake && string.IsNullOrWhiteSpace(request.ConfigJson)
                ? EmailIntakeMarkerJson
                : request.ConfigJson;

        var tenantId = RequireTenantId();
        var userId = _currentUserProvider.GetUserId()
            ?? throw new InvalidOperationException("User context is required.");

        Guid connectorId;
        if (request.ConnectorId is { } existing && existing != Guid.Empty)
        {
            var current = await _connectorService.GetByIdAsync(existing, cancellationToken)
                ?? throw new InvalidOperationException("Connector not found.");
            connectorId = current.Id;
            await UpdateOAuthStatusAsync(connectorId, "Pending", cancellationToken);
            if (!string.IsNullOrWhiteSpace(configJson))
            {
                await _connectorService.UpdateAsync(connectorId, new ConnectorUpsertRequest(
                    current.Name,
                    provider.ProviderCode,
                    configJson,
                    current.IsDefault), cancellationToken);
            }
        }
        else
        {
            var created = await _connectorService.CreateAsync(new ConnectorUpsertRequest(
                request.Name ?? provider.DisplayName,
                provider.ProviderCode,
                configJson,
                false), cancellationToken);
            connectorId = created.Id;
            await UpdateOAuthStatusAsync(connectorId, "Pending", cancellationToken);
        }

        var state = ConnectorOAuthStateHelper.Create(new ConnectorOAuthStatePayload
        {
            TenantId = tenantId,
            UserId = userId,
            ConnectorId = connectorId,
            ProviderCode = provider.ProviderCode,
            SuccessRedirectUrl = request.SuccessRedirectUrl ?? _options.DefaultSuccessRedirectUrl,
            Purpose = emailIntake ? EmailIntakePurpose : null,
            Exp = DateTimeOffset.UtcNow.AddMinutes(Math.Max(1, _options.StateTtlMinutes)).ToUnixTimeSeconds()
        }, ResolveSigningKey());

        var config = ToConfig(provider);
        var url = adapter.BuildAuthorizeUrl(config, state);
        return new ConnectorOAuthAuthorizeResponse(connectorId, url, state);
    }

    public async Task<string> CompleteCallbackAsync(
        string? code,
        string? state,
        string? error,
        string? realmId = null,
        CancellationToken cancellationToken = default)
    {
        // If SAP/provider rejected authorize (e.g. invalid_scope), surface that even when state is bad.
        if (!ConnectorOAuthStateHelper.TryParse(state, ResolveSigningKey(), out var payload, out var stateError))
        {
            if (!string.IsNullOrWhiteSpace(error))
            {
                var fallback = _options.DefaultSuccessRedirectUrl ?? "https://cloud.ezofis.com/";
                return AppendQuery(fallback, new Dictionary<string, string>
                {
                    ["connectorOAuth"] = "error",
                    ["error"] = error,
                    ["error_description"] = "Provider rejected authorize (check scopes / redirect URI)."
                });
            }

            throw new InvalidOperationException(stateError ?? "OAuth state is invalid.");
        }

        var redirectBase = string.IsNullOrWhiteSpace(payload!.SuccessRedirectUrl)
            ? (_options.DefaultSuccessRedirectUrl ?? "/")
            : payload.SuccessRedirectUrl!;

        if (!string.IsNullOrWhiteSpace(error))
            return AppendQuery(redirectBase, new Dictionary<string, string>
            {
                ["connectorOAuth"] = "error",
                ["error"] = error,
                ["connectorId"] = payload.ConnectorId.ToString("D")
            });

        if (string.IsNullOrWhiteSpace(code))
            return AppendQuery(redirectBase, new Dictionary<string, string>
            {
                ["connectorOAuth"] = "error",
                ["error"] = "missing_code",
                ["connectorId"] = payload.ConnectorId.ToString("D")
            });

        var connectionString = await _connectionResolver.GetConnectionStringAsync(payload.TenantId, cancellationToken)
            ?? throw new InvalidOperationException("Tenant not found for OAuth callback.");
        _connectionProvider.SetConnectionString(connectionString);

        try
        {
            var emailIntake = IsEmailIntake(payload.Purpose);
            var provider = emailIntake
                ? await RequireEmailIntakeProviderAsync(payload.ProviderCode, cancellationToken)
                : await RequireProviderAsync(payload.ProviderCode, cancellationToken);
            var adapter = RequireAdapter(provider.ProviderCode);
            ValidateProviderConfigured(provider, emailIntake);

            var token = await adapter.ExchangeCodeAsync(ToConfig(provider), code, cancellationToken);
            if (!string.IsNullOrWhiteSpace(realmId) && string.IsNullOrWhiteSpace(token.ExternalAccountId))
                token = token with { ExternalAccountId = realmId.Trim() };

            await SaveTokensAsync(
                payload.ConnectorId,
                token,
                "Connected",
                cancellationToken);

            _logger.LogInformation(
                "OAuth connected connector {ConnectorId} provider {Provider} tenant {TenantId}",
                payload.ConnectorId, payload.ProviderCode, payload.TenantId);

            return AppendQuery(redirectBase, new Dictionary<string, string>
            {
                ["connectorOAuth"] = "success",
                ["connectorId"] = payload.ConnectorId.ToString("D"),
                ["provider"] = payload.ProviderCode
            });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "OAuth callback failed for connector {ConnectorId}", payload.ConnectorId);
            try
            {
                await UpdateOAuthStatusAsync(payload.ConnectorId, "Expired", cancellationToken);
            }
            catch
            {
                // ignore secondary failure
            }

            return AppendQuery(redirectBase, new Dictionary<string, string>
            {
                ["connectorOAuth"] = "error",
                ["error"] = "token_exchange_failed",
                ["connectorId"] = payload.ConnectorId.ToString("D")
            });
        }
    }

    public Task<ConnectorOAuthStatusDto?> RefreshAsync(Guid connectorId, CancellationToken cancellationToken = default) =>
        RefreshCoreAsync(connectorId, onlyIfExpiring: false, cancellationToken);

    /// <summary>
    /// Refreshes the access token while holding a per-connector Postgres advisory lock, so only one request
    /// (on any API or worker instance) refreshes at a time. Providers such as Microsoft rotate the refresh
    /// token on every use; two parallel refreshes would spend it twice and break the connector.
    /// With <paramref name="onlyIfExpiring"/>, a caller that waited for the lock skips the refresh when
    /// the other caller already renewed the token.
    /// </summary>
    private async Task<ConnectorOAuthStatusDto?> RefreshCoreAsync(
        Guid connectorId,
        bool onlyIfExpiring,
        CancellationToken cancellationToken)
    {
        await using (var connection = await OpenTenantConnectionAsync(cancellationToken))
        {
            await EnsureOAuthColumnsAsync(connection, cancellationToken);
            await using var tx = await connection.BeginTransactionAsync(cancellationToken);

            await using (var lockCmd = new NpgsqlCommand(
                "SELECT pg_advisory_xact_lock(hashtextextended(@Key, 0));", connection, tx))
            {
                lockCmd.Parameters.AddWithValue("@Key", $"connector-token-refresh:{connectorId:N}");
                await lockCmd.ExecuteNonQueryAsync(cancellationToken);
            }

            var row = await LoadTokenRowCoreAsync(connection, tx, connectorId, cancellationToken);
            if (row == null)
                return null;

            if (!onlyIfExpiring || IsExpiring(row))
            {
                if (string.IsNullOrWhiteSpace(row.RefreshToken))
                    throw new InvalidOperationException(onlyIfExpiring
                        ? "Access token expired and no refresh token is available. Re-authorize the connector."
                        : "No refresh token stored for this connector.");

                var provider = IsEmailIntakeConnector(row.ConfigJson)
                    ? await RequireEmailIntakeProviderAsync(row.ProviderCode ?? string.Empty, cancellationToken)
                    : await RequireProviderAsync(row.ProviderCode ?? string.Empty, cancellationToken);
                var adapter = RequireAdapter(provider.ProviderCode);
                ConnectorOAuthTokenResult token;
                try
                {
                    token = await adapter.RefreshTokenAsync(ToConfig(provider), row.RefreshToken, cancellationToken);
                }
                catch (InvalidOperationException ex) when (IsRevokedGrant(ex))
                {
                    // Consent revoked or refresh token expired: only a new sign-in helps. Say so on the row
                    // so the UI can offer Reconnect, then let the caller fail.
                    await using (var mark = new NpgsqlCommand(
                        """UPDATE dbo."connector" SET "OAuthStatus" = 'NeedsReauth', "ModifiedAtUtc" = @Now WHERE "Id" = @Id;""",
                        connection, tx))
                    {
                        mark.Parameters.AddWithValue("@Id", connectorId);
                        mark.Parameters.AddWithValue("@Now", DateTime.UtcNow);
                        await mark.ExecuteNonQueryAsync(cancellationToken);
                    }
                    await tx.CommitAsync(cancellationToken);
                    _logger.LogWarning("Connector {ConnectorId} needs to be reconnected: the provider refused its refresh token.", connectorId);
                    throw new InvalidOperationException("The connector's sign-in has expired or was revoked. Reconnect it.", ex);
                }

                await SaveTokensCoreAsync(connection, tx, connectorId, token, "Connected", cancellationToken);
            }

            await tx.CommitAsync(cancellationToken);
        }

        return await GetStatusAsync(connectorId, cancellationToken);
    }

    private static bool IsRevokedGrant(InvalidOperationException ex) =>
        ex.Message.Contains("invalid_grant", StringComparison.OrdinalIgnoreCase)
        || ex.Message.Contains("interaction_required", StringComparison.OrdinalIgnoreCase);

    public async Task<string> GetValidAccessTokenAsync(Guid connectorId, CancellationToken cancellationToken = default)
    {
        await EnsureValidAccessTokenAsync(connectorId, cancellationToken);
        var row = await LoadTokenRowAsync(connectorId, cancellationToken)
            ?? throw new InvalidOperationException("Connector not found.");
        return string.IsNullOrWhiteSpace(row.AccessToken)
            ? throw new InvalidOperationException("Connector is not connected. Complete OAuth first.")
            : row.AccessToken;
    }

    private bool IsExpiring(TokenRow row)
    {
        var skew = TimeSpan.FromMinutes(Math.Max(0, _options.RefreshSkewMinutes));
        return row.TokenExpiresAtUtc is { } expires && expires <= DateTime.UtcNow.Add(skew);
    }

    public async Task<ConnectorOAuthStatusDto?> DisconnectAsync(Guid connectorId, CancellationToken cancellationToken = default)
    {
        int updated;
        // Closed before GetStatusAsync opens its own: a tenant pool is small, and holding one while
        // waiting for another can exhaust it.
        await using (var connection = await OpenTenantConnectionAsync(cancellationToken))
        {
            await EnsureOAuthColumnsAsync(connection, cancellationToken);
            const string sql = """
                UPDATE dbo."connector"
                SET "AccessToken" = NULL,
                    "RefreshToken" = NULL,
                    "TokenExpiresAtUtc" = NULL,
                    "OAuthStatus" = 'Revoked',
                    "ModifiedAtUtc" = @Now
                WHERE "Id" = @Id AND "IsDeleted" = false;
                """;
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@Id", connectorId);
            cmd.Parameters.AddWithValue("@Now", DateTime.UtcNow);
            updated = await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        return updated == 0 ? null : await GetStatusAsync(connectorId, cancellationToken);
    }

    public async Task<ConnectorOAuthStatusDto?> GetStatusAsync(Guid connectorId, CancellationToken cancellationToken = default)
    {
        var row = await LoadTokenRowAsync(connectorId, cancellationToken);
        if (row == null)
            return null;
        var connected = string.Equals(row.OAuthStatus, "Connected", StringComparison.OrdinalIgnoreCase)
            && !string.IsNullOrWhiteSpace(row.AccessToken);
        return new ConnectorOAuthStatusDto(
            connectorId,
            row.ProviderCode,
            row.OAuthStatus ?? "Pending",
            row.ExternalAccountEmail,
            row.TokenExpiresAtUtc,
            connected);
    }

    public async Task EnsureValidAccessTokenAsync(Guid connectorId, CancellationToken cancellationToken = default)
    {
        var row = await LoadTokenRowAsync(connectorId, cancellationToken)
            ?? throw new InvalidOperationException("Connector not found.");
        if (string.IsNullOrWhiteSpace(row.AccessToken))
            throw new InvalidOperationException("Connector is not connected. Complete OAuth first.");

        if (!IsExpiring(row))
            return;

        if (string.IsNullOrWhiteSpace(row.RefreshToken))
            throw new InvalidOperationException("Access token expired and no refresh token is available. Re-authorize the connector.");

        await RefreshCoreAsync(connectorId, onlyIfExpiring: true, cancellationToken);
    }

    public async Task<ConnectorFileListResponse> ListFilesAsync(Guid connectorId, string? path, CancellationToken cancellationToken = default)
    {
        var (adapter, accessToken, credentialJson) = await PrepareOpsAsync(connectorId, files: true, gmail: false, quickBooks: false, cancellationToken);
        var items = await adapter.ListFilesAsync(accessToken, path, credentialJson, cancellationToken);
        return new ConnectorFileListResponse(items.Select(i =>
            new ConnectorFileEntryDto(i.Path, i.Name, i.IsFolder, i.SizeBytes, i.ModifiedAtUtc)).ToList());
    }

    public async Task UploadFileAsync(
        Guid connectorId, string path, string fileName, Stream content, string? contentType, CancellationToken cancellationToken = default)
    {
        var (adapter, accessToken, credentialJson) = await PrepareOpsAsync(connectorId, files: true, gmail: false, quickBooks: false, cancellationToken);
        await adapter.UploadFileAsync(accessToken, path, fileName, content, contentType, credentialJson, cancellationToken);
    }

    public async Task<(Stream Content, string ContentType, string FileName)> DownloadFileAsync(
        Guid connectorId, string path, CancellationToken cancellationToken = default)
    {
        var (adapter, accessToken, credentialJson) = await PrepareOpsAsync(connectorId, files: true, gmail: false, quickBooks: false, cancellationToken);
        return await adapter.DownloadFileAsync(accessToken, path, credentialJson, cancellationToken);
    }

    public async Task<ConnectorMailSummaryDto> GetMailSummaryAsync(
        Guid connectorId, CancellationToken cancellationToken = default)
    {
        var (adapter, accessToken, _) = await PrepareOpsAsync(connectorId, files: false, gmail: true, quickBooks: false, cancellationToken);
        var (total, unread) = await adapter.GetMailSummaryAsync(accessToken, cancellationToken);
        return new ConnectorMailSummaryDto(total, unread);
    }

    public async Task<ConnectorGmailMessageListResponse> ListGmailMessagesAsync(
        Guid connectorId, int maxResults, string? query, bool unreadOnly = false, CancellationToken cancellationToken = default)
    {
        if (await LoadImapSettingsAsync(connectorId, cancellationToken) is { } imap)
        {
            // IMAP has no provider search syntax: the caller filters by date.
            var found = await ImapMailboxClient.ListAsync(imap, maxResults, unreadOnly, cancellationToken);
            return new ConnectorGmailMessageListResponse(found.Select(m => new ConnectorGmailMessageDto(
                m.Id, m.Id, m.Subject, m.From, string.Empty, m.ReceivedAtUtc,
                new List<ConnectorGmailAttachmentDto>(), m.IsUnread)).ToList());
        }

        var (adapter, accessToken, _) = await PrepareOpsAsync(connectorId, files: false, gmail: true, quickBooks: false, cancellationToken);
        var items = await adapter.ListGmailMessagesAsync(accessToken, maxResults, query, unreadOnly, cancellationToken);
        return new ConnectorGmailMessageListResponse(items.Select(m =>
            new ConnectorGmailMessageDto(
                m.Id,
                m.ThreadId,
                m.Subject,
                m.From,
                m.Snippet,
                m.ReceivedAtUtc,
                m.Attachments.Select(a => new ConnectorGmailAttachmentDto(a.Id, a.FileName, a.MimeType, a.SizeBytes)).ToList(),
                m.IsUnread)).ToList());
    }

    public async Task<ConnectorGmailMessageDto> GetMailMessageAsync(
        Guid connectorId, string messageId, CancellationToken cancellationToken = default)
    {
        var (adapter, accessToken, _) = await PrepareOpsAsync(connectorId, files: false, gmail: true, quickBooks: false, cancellationToken);
        var m = await adapter.GetMailMessageAsync(accessToken, messageId, cancellationToken);
        return new ConnectorGmailMessageDto(
            m.Id,
            m.ThreadId,
            m.Subject,
            m.From,
            m.Snippet,
            m.ReceivedAtUtc,
            m.Attachments.Select(a => new ConnectorGmailAttachmentDto(a.Id, a.FileName, a.MimeType, a.SizeBytes)).ToList(),
            m.IsUnread,
            m.BodyText,
            m.BodyHtml);
    }

    public async Task<ConnectorGmailMessageDto?> GetTopMailMessageAsync(
        Guid connectorId, bool unreadOnly = true, string? query = null, CancellationToken cancellationToken = default)
    {
        var list = await ListGmailMessagesAsync(connectorId, 1, query, unreadOnly, cancellationToken);
        var top = list.Items.FirstOrDefault();
        if (top == null)
            return null;
        return await GetMailMessageAsync(connectorId, top.Id, cancellationToken);
    }

    public async Task MarkMailMessageReadAsync(
        Guid connectorId, string messageId, CancellationToken cancellationToken = default)
    {
        if (await LoadImapSettingsAsync(connectorId, cancellationToken) is { } imap)
        {
            await ImapMailboxClient.MarkReadAsync(imap, messageId, cancellationToken);
            return;
        }

        var (adapter, accessToken, _) = await PrepareOpsAsync(connectorId, files: false, gmail: true, quickBooks: false, cancellationToken);
        await adapter.MarkMailMessageReadAsync(accessToken, messageId, cancellationToken);
    }

    public async Task<(Stream Content, string ContentType, string FileName)> DownloadGmailAttachmentAsync(
        Guid connectorId, string messageId, string attachmentId, CancellationToken cancellationToken = default)
    {
        var (adapter, accessToken, _) = await PrepareOpsAsync(connectorId, files: false, gmail: true, quickBooks: false, cancellationToken);
        return await adapter.DownloadGmailAttachmentAsync(accessToken, messageId, attachmentId, cancellationToken);
    }

    public async Task<(string HistoryId, DateTime? ExpirationUtc)> WatchGmailAsync(
        Guid connectorId, string topicName, CancellationToken cancellationToken = default)
    {
        var (adapter, accessToken, _) = await PrepareOpsAsync(connectorId, files: false, gmail: true, quickBooks: false, cancellationToken);
        return await adapter.WatchGmailAsync(accessToken, topicName, cancellationToken);
    }

    public async Task<ConnectorQuickBooksMasterListResponse> ListQuickBooksMastersAsync(
        Guid connectorId, string masterType, int maxResults, CancellationToken cancellationToken = default, int startPosition = 1)
    {
        var (adapter, accessToken, configJson, realmId) = await PrepareQuickBooksAsync(connectorId, cancellationToken);
        var items = await adapter.ListQuickBooksMastersAsync(accessToken, realmId, masterType, maxResults, configJson, cancellationToken, startPosition);
        return new ConnectorQuickBooksMasterListResponse(
            masterType,
            items.Select(i => new ConnectorQuickBooksMasterDto(i.Id, i.Type, i.DisplayName, i.Email, i.Active, i.RawJson)).ToList());
    }

    public async Task<ConnectorQuickBooksDocumentListResponse> ListQuickBooksDocumentsAsync(
        Guid connectorId, string documentType, int maxResults, CancellationToken cancellationToken = default, int startPosition = 1)
    {
        var (adapter, accessToken, configJson, realmId) = await PrepareQuickBooksAsync(connectorId, cancellationToken);
        var items = await adapter.ListQuickBooksDocumentsAsync(accessToken, realmId, documentType, maxResults, configJson, cancellationToken, startPosition);
        return new ConnectorQuickBooksDocumentListResponse(
            documentType,
            items.Select(i => new ConnectorQuickBooksDocumentDto(
                i.Id, i.Type, i.DocNumber, i.TxnDate, i.TotalAmount, i.PartyName, i.Status, i.RawJson)).ToList());
    }

    public async Task<(Stream Content, string ContentType, string FileName)> DownloadQuickBooksDocumentPdfAsync(
        Guid connectorId, string documentType, string documentId, CancellationToken cancellationToken = default)
    {
        var (adapter, accessToken, configJson, realmId) = await PrepareQuickBooksAsync(connectorId, cancellationToken);
        return await adapter.DownloadQuickBooksDocumentPdfAsync(accessToken, realmId, documentType, documentId, configJson, cancellationToken);
    }

    public async Task<ConnectorQuickBooksPoLookupResponse> LookupQuickBooksPurchaseOrderAsync(
        Guid connectorId, string poNumber, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(poNumber))
            throw new InvalidOperationException("poNumber is required.");

        var normalized = poNumber.Trim();
        var (adapter, accessToken, configJson, realmId) = await PrepareQuickBooksAsync(connectorId, cancellationToken);
        var raw = await adapter.GetQuickBooksPurchaseOrderRawByDocNumberAsync(
            accessToken, realmId, normalized, configJson, cancellationToken);

        if (string.IsNullOrWhiteSpace(raw))
            return new ConnectorQuickBooksPoLookupResponse(false, normalized, null);

        return new ConnectorQuickBooksPoLookupResponse(
            true,
            normalized,
            QuickBooksPurchaseOrderMapper.FromRawJson(raw));
    }

    public async Task<IReadOnlyList<string>> FindQuickBooksVendorsAsync(
        Guid connectorId, string field, string value, int limit, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(value))
            throw new InvalidOperationException("value is required.");

        var (adapter, accessToken, configJson, realmId) = await PrepareQuickBooksAsync(connectorId, cancellationToken);
        return await adapter.FindQuickBooksVendorsRawAsync(accessToken, realmId, field, value.Trim(), limit, configJson, cancellationToken);
    }

    public async Task<ConnectorSapXsuaaPoLookupResponse> LookupSapPurchaseOrderAsync(
        Guid connectorId,
        ConnectorSapXsuaaPoLookupRequest request,
        CancellationToken cancellationToken = default)
    {
        if (request is null || string.IsNullOrWhiteSpace(request.PoNumber))
            throw new InvalidOperationException("poNumber is required.");

        var normalized = request.PoNumber.Trim();
        var (adapter, accessToken, configJson) = await PrepareSapAsync(connectorId, cancellationToken);

        if (!string.IsNullOrWhiteSpace(request.ApiBaseUrl)
            || !string.IsNullOrWhiteSpace(request.OdataService)
            || !string.IsNullOrWhiteSpace(request.SapClient))
        {
            configJson = MergeSapConfigJson(configJson, request.ApiBaseUrl, request.OdataService, request.SapClient);
            await PersistConnectorConfigJsonAsync(connectorId, configJson, cancellationToken);
        }

        var raw = await adapter.GetSapPurchaseOrderRawByNumberAsync(
            accessToken, normalized, configJson, cancellationToken);

        if (string.IsNullOrWhiteSpace(raw))
            return new ConnectorSapXsuaaPoLookupResponse(false, normalized, null);

        return new ConnectorSapXsuaaPoLookupResponse(
            true,
            normalized,
            SapPurchaseOrderMapper.FromRawJson(raw));
    }

    public async Task<ConnectorSapPoSampleResponse> SampleSapPurchaseOrdersAsync(
        Guid connectorId,
        ConnectorSapPoSampleRequest request,
        CancellationToken cancellationToken = default)
    {
        request ??= new ConnectorSapPoSampleRequest();
        var top = request.Top <= 0 ? 2 : request.Top;

        var (adapter, accessToken, configJson) = await PrepareSapAsync(connectorId, cancellationToken);

        if (!string.IsNullOrWhiteSpace(request.ApiBaseUrl)
            || !string.IsNullOrWhiteSpace(request.OdataService)
            || !string.IsNullOrWhiteSpace(request.SapClient))
        {
            configJson = MergeSapConfigJson(configJson, request.ApiBaseUrl, request.OdataService, request.SapClient);
            await PersistConnectorConfigJsonAsync(connectorId, configJson, cancellationToken);
        }

        var raw = await adapter.ListSapPurchaseOrdersRawAsync(accessToken, top, configJson, cancellationToken);
        var items = SapPurchaseOrderMapper.FromListRawJson(raw);
        return new ConnectorSapPoSampleResponse(items.Count, items);
    }

    public async Task<IReadOnlyList<ConnectorSapXsuaaPurchaseOrderDto>> ListSapPurchaseOrdersAsync(
        Guid connectorId, int skip, int top, CancellationToken cancellationToken = default)
    {
        var (adapter, accessToken, configJson) = await PrepareSapAsync(connectorId, cancellationToken);
        return SapPurchaseOrderMapper.FromListRawJson(
            await adapter.ListSapPurchaseOrdersRawAsync(accessToken, top, configJson, cancellationToken, skip));
    }

    private async Task<(IConnectorProviderAdapter Adapter, string AccessToken, string? ConfigJson)> PrepareOpsAsync(
        Guid connectorId, bool files, bool gmail, bool quickBooks, CancellationToken cancellationToken)
        => await PrepareOpsAsync(connectorId, files, gmail, quickBooks, sap: false, cancellationToken);

    private async Task<(IConnectorProviderAdapter Adapter, string AccessToken, string? ConfigJson)> PrepareOpsAsync(
        Guid connectorId, bool files, bool gmail, bool quickBooks, bool sap, CancellationToken cancellationToken)
    {
        await EnsureValidAccessTokenAsync(connectorId, cancellationToken);
        var row = await LoadTokenRowAsync(connectorId, cancellationToken)
            ?? throw new InvalidOperationException("Connector not found.");
        var adapter = RequireAdapter(row.ProviderCode ?? string.Empty);
        if (files && !adapter.SupportsFiles)
            throw new InvalidOperationException($"{adapter.ProviderCode} does not support file operations.");
        if (gmail && !adapter.SupportsGmail)
            throw new InvalidOperationException($"{adapter.ProviderCode} does not support mail operations.");
        if (quickBooks && !adapter.SupportsQuickBooks)
            throw new InvalidOperationException($"{adapter.ProviderCode} does not support QuickBooks operations.");
        if (sap && !adapter.SupportsSap)
            throw new InvalidOperationException($"{adapter.ProviderCode} does not support SAP operations.");
        return (adapter, row.AccessToken!, row.ConfigJson);
    }

    private async Task<(IConnectorProviderAdapter Adapter, string AccessToken, string? ConfigJson)> PrepareSapAsync(
        Guid connectorId, CancellationToken cancellationToken)
    {
        return await PrepareOpsAsync(connectorId, files: false, gmail: false, quickBooks: false, sap: true, cancellationToken);
    }

    public async Task<string?> GetExternalAccountIdAsync(Guid connectorId, CancellationToken cancellationToken = default)
    {
        var row = await LoadTokenRowAsync(connectorId, cancellationToken);
        return string.IsNullOrWhiteSpace(row?.ExternalAccountId) ? null : row.ExternalAccountId.Trim();
    }

    private async Task<(IConnectorProviderAdapter Adapter, string AccessToken, string? ConfigJson, string RealmId)> PrepareQuickBooksAsync(
        Guid connectorId, CancellationToken cancellationToken)
    {
        var (adapter, accessToken, configJson) = await PrepareOpsAsync(connectorId, files: false, gmail: false, quickBooks: true, cancellationToken);
        var row = await LoadTokenRowAsync(connectorId, cancellationToken)
            ?? throw new InvalidOperationException("Connector not found.");
        if (string.IsNullOrWhiteSpace(row.ExternalAccountId))
            throw new InvalidOperationException("QuickBooks realmId is missing. Disconnect and re-authorize the connector.");
        // The sign-in stores no sandbox/production flag on the connector: fall back to the provider row, whose
        // Intuit keys decide it (Development keys only open sandbox companies).
        var provider = await RequireProviderAsync("QUICKBOOKS", cancellationToken);
        configJson = WithQuickBooksEnvironment(configJson, provider.ExtraConfigJson);
        return (adapter, accessToken, configJson, row.ExternalAccountId!);
    }

    /// <summary>
    /// The connector's config with an <c>environment</c> ("sandbox" / "production"): its own when set, otherwise the
    /// QUICKBOOKS provider row's (<c>catalog."ConnectorProviders"."ExtraConfigJson"</c>). Neither set: unchanged, so
    /// production QuickBooks is used as before.
    /// </summary>
    internal static string? WithQuickBooksEnvironment(string? connectorConfigJson, string? providerExtraConfigJson)
    {
        static string? ReadEnvironment(string? json)
        {
            if (string.IsNullOrWhiteSpace(json))
                return null;
            try
            {
                using var doc = JsonDocument.Parse(json);
                if (doc.RootElement.ValueKind != JsonValueKind.Object)
                    return null;
                foreach (var property in doc.RootElement.EnumerateObject())
                {
                    if (string.Equals(property.Name, "environment", StringComparison.OrdinalIgnoreCase)
                        && property.Value.ValueKind == JsonValueKind.String
                        && !string.IsNullOrWhiteSpace(property.Value.GetString()))
                        return property.Value.GetString()!.Trim();
                }
            }
            catch (JsonException)
            {
            }
            return null;
        }

        if (ReadEnvironment(connectorConfigJson) is not null)
            return connectorConfigJson;
        var providerEnvironment = ReadEnvironment(providerExtraConfigJson);
        if (providerEnvironment is null)
            return connectorConfigJson;

        var map = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
        if (!string.IsNullOrWhiteSpace(connectorConfigJson))
        {
            try
            {
                using var doc = JsonDocument.Parse(connectorConfigJson);
                if (doc.RootElement.ValueKind == JsonValueKind.Object)
                    foreach (var property in doc.RootElement.EnumerateObject())
                        map[property.Name] = property.Value.Clone();
            }
            catch (JsonException)
            {
            }
        }
        map["environment"] = providerEnvironment;
        return JsonSerializer.Serialize(map);
    }

    private async Task PersistConnectorConfigJsonAsync(
        Guid connectorId,
        string? configJson,
        CancellationToken cancellationToken)
    {
        await using var connection = await OpenTenantConnectionAsync(cancellationToken);
        await EnsureOAuthColumnsAsync(connection, cancellationToken);
        const string sql = """
            UPDATE dbo."connector"
            SET "ConfigJson" = @ConfigJson,
                "ModifiedAtUtc" = @Now
            WHERE "Id" = @Id AND "IsDeleted" = false;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", connectorId);
        // configJson comes from a decrypted read: encrypt its secret fields again before it is stored.
        cmd.Parameters.AddWithValue(
            "@ConfigJson",
            (object?)ConnectorConfigSecrets.ProtectForStorage(configJson, null, _secrets) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@Now", DateTime.UtcNow);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static string MergeSapConfigJson(
        string? existingJson,
        string? apiBaseUrl,
        string? odataService,
        string? sapClient)
    {
        var map = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
        if (!string.IsNullOrWhiteSpace(existingJson))
        {
            try
            {
                using var doc = JsonDocument.Parse(existingJson);
                if (doc.RootElement.ValueKind == JsonValueKind.Object)
                {
                    foreach (var p in doc.RootElement.EnumerateObject())
                    {
                        map[p.Name] = p.Value.ValueKind == JsonValueKind.String
                            ? p.Value.GetString()
                            : p.Value.GetRawText();
                    }
                }
            }
            catch (JsonException)
            {
                // ignore broken existing config
            }
        }

        if (!string.IsNullOrWhiteSpace(apiBaseUrl))
            map["apiBaseUrl"] = apiBaseUrl.Trim().TrimEnd('/');
        if (!string.IsNullOrWhiteSpace(odataService))
            map["odataService"] = odataService.Trim();
        if (!string.IsNullOrWhiteSpace(sapClient))
            map["sapClient"] = sapClient.Trim();

        return JsonSerializer.Serialize(map);
    }

    private async Task SaveTokensAsync(
        Guid connectorId,
        ConnectorOAuthTokenResult token,
        string status,
        CancellationToken cancellationToken)
    {
        await using var connection = await OpenTenantConnectionAsync(cancellationToken);
        await EnsureOAuthColumnsAsync(connection, cancellationToken);
        await SaveTokensCoreAsync(connection, null, connectorId, token, status, cancellationToken);
    }

    private async Task SaveTokensCoreAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction? transaction,
        Guid connectorId,
        ConnectorOAuthTokenResult token,
        string status,
        CancellationToken cancellationToken)
    {
        const string sql = """
            UPDATE dbo."connector"
            SET "AccessToken" = @AccessToken,
                "RefreshToken" = COALESCE(@RefreshToken, "RefreshToken"),
                "TokenExpiresAtUtc" = @Expires,
                "ExternalAccountEmail" = COALESCE(@Email, "ExternalAccountEmail"),
                "ExternalAccountId" = COALESCE(@ExternalId, "ExternalAccountId"),
                "OAuthStatus" = @Status,
                "ModifiedAtUtc" = @Now
            WHERE "Id" = @Id AND "IsDeleted" = false;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection, transaction);
        cmd.Parameters.AddWithValue("@Id", connectorId);
        cmd.Parameters.AddWithValue("@AccessToken", (object?)_secrets.Protect(token.AccessToken) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@RefreshToken", (object?)_secrets.Protect(token.RefreshToken) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@Expires", (object?)token.ExpiresAtUtc ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@Email", (object?)token.ExternalAccountEmail ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@ExternalId", (object?)token.ExternalAccountId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@Status", status);
        cmd.Parameters.AddWithValue("@Now", DateTime.UtcNow);
        var n = await cmd.ExecuteNonQueryAsync(cancellationToken);
        if (n == 0)
            throw new InvalidOperationException("Connector not found while saving OAuth tokens.");
    }

    private async Task UpdateOAuthStatusAsync(Guid connectorId, string status, CancellationToken cancellationToken)
    {
        await using var connection = await OpenTenantConnectionAsync(cancellationToken);
        await EnsureOAuthColumnsAsync(connection, cancellationToken);
        const string sql = """UPDATE dbo."connector" SET "OAuthStatus" = @Status, "ModifiedAtUtc" = @Now WHERE "Id" = @Id AND "IsDeleted" = false;""";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", connectorId);
        cmd.Parameters.AddWithValue("@Status", status);
        cmd.Parameters.AddWithValue("@Now", DateTime.UtcNow);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task<byte[]> GetImapMessageRawAsync(
        Guid connectorId, string messageId, CancellationToken cancellationToken = default)
    {
        var imap = await LoadImapSettingsAsync(connectorId, cancellationToken)
            ?? throw new InvalidOperationException("IMAP mailbox not found.");
        return await ImapMailboxClient.GetRawAsync(imap, messageId, cancellationToken);
    }

    public async Task<Guid> ConnectImapAsync(
        string email,
        string username,
        string password,
        string host,
        int port,
        bool privateToOwner = false,
        CancellationToken cancellationToken = default)
    {
        if (!_secrets.IsEnabled)
            throw new InvalidOperationException("IMAP mailboxes cannot be saved on this server: password encryption is not set up.");

        var settings = new ImapSettings(host, port, username, password);
        await ImapMailboxClient.TestAsync(settings, cancellationToken);

        await using var connection = await OpenTenantConnectionAsync(cancellationToken);
        await EnsureOAuthColumnsAsync(connection, cancellationToken);

        var userId = _currentUserProvider.GetUserId();
        Guid? existing = null;
        await using (var find = new NpgsqlCommand(
            """
            SELECT "Id", "ConfigJson"::text, "CreatedBy" FROM dbo."connector"
            WHERE "IsDeleted" = false AND "ProviderCode" = 'IMAP' AND lower("ExternalAccountEmail") = lower(@Email)
            ORDER BY "CreatedAtUtc";
            """,
            connection))
        {
            find.Parameters.AddWithValue("@Email", email);
            await using var reader = await find.ExecuteReaderAsync(cancellationToken);
            while (existing is null && await reader.ReadAsync(cancellationToken))
            {
                // A sign-in updates only its own kind: a user's mailbox never takes over a shared one, or the reverse.
                var isPrivate = !reader.IsDBNull(1) && UserMailbox.IsPrivate(reader.GetString(1));
                var mine = !reader.IsDBNull(2) && reader.GetGuid(2) == userId;
                if (isPrivate == privateToOwner && (!isPrivate || mine))
                    existing = reader.GetGuid(0);
            }
        }

        var config = settings.ToConfigJson();
        if (privateToOwner)
        {
            var marked = JsonNode.Parse(config)!.AsObject();
            marked[UserMailbox.PrivateProperty] = true;
            config = marked.ToJsonString();
        }

        var configJson = ConnectorConfigSecrets.ProtectForStorage(
            config, null, _secrets, ImapSettings.ProviderCode);
        var id = existing ?? Guid.NewGuid();
        var sql = existing is null
            ? """
              INSERT INTO dbo."connector"
                  ("Id", "Name", "ProviderCode", "ConfigJson", "OAuthStatus", "ExternalAccountEmail",
                   "IsDefault", "CreatedAtUtc", "CreatedBy", "IsDeleted")
              VALUES
                  (@Id, 'Email Intake IMAP', 'IMAP', @ConfigJson, 'Connected', @Email, false, @Now, @UserId, false);
              """
            : """
              UPDATE dbo."connector"
              SET "ConfigJson" = @ConfigJson, "OAuthStatus" = 'Connected', "ModifiedAtUtc" = @Now, "ModifiedBy" = @UserId
              WHERE "Id" = @Id;
              """;
        await using var save = new NpgsqlCommand(sql, connection);
        save.Parameters.AddWithValue("@Id", id);
        save.Parameters.AddWithValue("@ConfigJson", configJson!);
        save.Parameters.AddWithValue("@Now", DateTime.UtcNow);
        save.Parameters.AddWithValue("@UserId", (object?)_currentUserProvider.GetUserId() ?? DBNull.Value);
        if (existing is null)
            save.Parameters.AddWithValue("@Email", email);
        await save.ExecuteNonQueryAsync(cancellationToken);
        return id;
    }

    /// <summary>The sign-in details when the connector is an IMAP mailbox, otherwise null.</summary>
    private async Task<ImapSettings?> LoadImapSettingsAsync(Guid connectorId, CancellationToken cancellationToken)
    {
        var row = await LoadTokenRowAsync(connectorId, cancellationToken);
        if (!string.Equals(row?.ProviderCode, ImapSettings.ProviderCode, StringComparison.OrdinalIgnoreCase))
            return null;
        if (string.Equals(row!.OAuthStatus, "Revoked", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("This mailbox is disconnected. Add it again to read its mail.");
        return ImapSettings.Parse(row.ConfigJson)
            ?? throw new InvalidOperationException("The IMAP settings are incomplete. Add the mailbox again.");
    }

    private async Task<TokenRow?> LoadTokenRowAsync(Guid connectorId, CancellationToken cancellationToken)
    {
        await using var connection = await OpenTenantConnectionAsync(cancellationToken);
        await EnsureOAuthColumnsAsync(connection, cancellationToken);
        return await LoadTokenRowCoreAsync(connection, null, connectorId, cancellationToken);
    }

    private async Task<TokenRow?> LoadTokenRowCoreAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction? transaction,
        Guid connectorId,
        CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT "ProviderCode", "ConfigJson", "AccessToken", "RefreshToken", "TokenExpiresAtUtc",
                   "ExternalAccountEmail", "ExternalAccountId", "OAuthStatus"
            FROM dbo."connector"
            WHERE "Id" = @Id AND "IsDeleted" = false;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection, transaction);
        cmd.Parameters.AddWithValue("@Id", connectorId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        return new TokenRow(
            reader.IsDBNull(0) ? null : reader.GetString(0),
            // ConfigJson secrets (API keys, passwords, ...) are decrypted here; nothing past this point sees enc:v1: values.
            reader.IsDBNull(1) ? null : RevealConfig(reader.GetString(1)),
            reader.IsDBNull(2) ? null : _secrets.Unprotect(reader.GetString(2)),
            reader.IsDBNull(3) ? null : _secrets.Unprotect(reader.GetString(3)),
            reader.IsDBNull(4) ? null : reader.GetDateTime(4),
            reader.IsDBNull(5) ? null : reader.GetString(5),
            reader.IsDBNull(6) ? null : reader.GetString(6),
            reader.IsDBNull(7) ? "Pending" : reader.GetString(7));
    }

    /// <summary>
    /// ConfigJson with its encrypted fields decrypted. The adapters here only read non-secret settings, so a value
    /// this server cannot decrypt (key missing or changed) must not stop a token refresh or a file call: it is left as stored.
    /// </summary>
    private string? RevealConfig(string storedJson)
    {
        try
        {
            return ConnectorConfigSecrets.Reveal(storedJson, _secrets);
        }
        catch (InvalidOperationException ex)
        {
            _logger.LogWarning(ex, "A connector setting could not be decrypted; using ConfigJson as stored.");
            return storedJson;
        }
    }

    private async Task EnsureOAuthColumnsAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        if (!await TableExistsAsync(connection, cancellationToken))
        {
            throw new InvalidOperationException(
                "dbo.\"connector\" does not exist. Run scripts/postgres/Create-Connector-Table.sql on the tenant database.");
        }

        // Modern schema check
        const string check = """
            SELECT COUNT(1) FROM information_schema.columns
            WHERE table_schema = 'dbo' AND table_name = 'connector' AND column_name = 'ProviderCode';
            """;
        await using var cmd = new NpgsqlCommand(check, connection);
        var ok = Convert.ToInt64(await cmd.ExecuteScalarAsync(cancellationToken)) > 0;
        if (!ok)
        {
            throw new InvalidOperationException(
                "dbo.\"connector\" is on a legacy schema. Run scripts/postgres/Create-Connector-Table.sql to migrate.");
        }
    }

    private static async Task<bool> TableExistsAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT COUNT(1) FROM information_schema.tables
            WHERE table_schema = 'dbo' AND table_name = 'connector';
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        return Convert.ToInt64(await cmd.ExecuteScalarAsync(cancellationToken)) > 0;
    }

    private async Task<NpgsqlConnection> OpenTenantConnectionAsync(CancellationToken cancellationToken)
    {
        var cs = _tenantContext.ConnectionString
            ?? _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(cs);
        await connection.OpenAsync(cancellationToken);
        return connection;
    }

    private async Task<ConnectorProvider> RequireProviderAsync(string code, CancellationToken cancellationToken)
    {
        var provider = await _providerCatalog.GetByCodeAsync(code, cancellationToken);
        if (provider == null)
            throw new InvalidOperationException($"Unknown or inactive provider '{code}'.");
        return ApplyLocalOverride(provider);
    }

    /// <summary>
    /// Local testing only (Development): <c>ConnectorProviderOverrides:{CODE}:ClientId / ClientSecret /
    /// RedirectUri / Scopes / Environment</c> in appsettings.Development.json replace the catalog values, so a laptop can sign in
    /// with its own test OAuth app that returns to localhost. Works on a copy; the catalog row is never changed.
    /// Email intake providers (catalog.EmailIntakeProviders) read <c>EmailIntakeProviderOverrides:{CODE}</c> instead.
    /// </summary>
    private ConnectorProvider ApplyLocalOverride(
        ConnectorProvider provider,
        string sectionName = "ConnectorProviderOverrides")
    {
        var environment = _configuration["ASPNETCORE_ENVIRONMENT"] ?? _configuration["DOTNET_ENVIRONMENT"];
        if (!string.Equals(environment, "Development", StringComparison.OrdinalIgnoreCase))
            return provider;

        var section = _configuration.GetSection($"{sectionName}:{provider.ProviderCode.Trim().ToUpperInvariant()}");
        var clientId = section["ClientId"]?.Trim();
        var clientSecret = section["ClientSecret"]?.Trim();
        var redirectUri = section["RedirectUri"]?.Trim();
        var scopes = section["Scopes"]?.Trim();
        // e.g. "sandbox" for a QuickBooks sandbox company (merged into the provider's extra config).
        var apiEnvironment = section["Environment"]?.Trim();
        if (string.IsNullOrWhiteSpace(clientId) && string.IsNullOrWhiteSpace(clientSecret)
            && string.IsNullOrWhiteSpace(redirectUri) && string.IsNullOrWhiteSpace(scopes)
            && string.IsNullOrWhiteSpace(apiEnvironment))
            return provider;

        var extraConfigJson = provider.ExtraConfigJson;
        if (!string.IsNullOrWhiteSpace(apiEnvironment))
        {
            System.Text.Json.Nodes.JsonObject extra;
            try
            {
                extra = System.Text.Json.Nodes.JsonNode.Parse(string.IsNullOrWhiteSpace(extraConfigJson) ? "{}" : extraConfigJson)
                    as System.Text.Json.Nodes.JsonObject ?? new System.Text.Json.Nodes.JsonObject();
            }
            catch (System.Text.Json.JsonException)
            {
                extra = new System.Text.Json.Nodes.JsonObject();
            }
            extra.Remove("Environment");
            extra["environment"] = apiEnvironment;
            extraConfigJson = extra.ToJsonString();
        }

        _logger.LogInformation(
            "Using the local OAuth app override {Section} for provider {ProviderCode}.",
            sectionName,
            provider.ProviderCode);
        return new ConnectorProvider
        {
            Id = provider.Id,
            ProviderCode = provider.ProviderCode,
            DisplayName = provider.DisplayName,
            ClientId = string.IsNullOrWhiteSpace(clientId) ? provider.ClientId : clientId,
            ClientSecret = string.IsNullOrWhiteSpace(clientSecret) ? provider.ClientSecret : clientSecret,
            AuthUrl = provider.AuthUrl,
            TokenUrl = provider.TokenUrl,
            Scopes = string.IsNullOrWhiteSpace(scopes) ? provider.Scopes : scopes,
            RedirectUri = string.IsNullOrWhiteSpace(redirectUri) ? provider.RedirectUri : redirectUri,
            ExtraConfigJson = extraConfigJson,
            IsActive = provider.IsActive,
            CreatedAtUtc = provider.CreatedAtUtc,
            ModifiedAtUtc = provider.ModifiedAtUtc,
        };
    }

    private IConnectorProviderAdapter RequireAdapter(string code)
    {
        var adapter = _adapters.FirstOrDefault(a =>
            string.Equals(a.ProviderCode, code, StringComparison.OrdinalIgnoreCase));
        if (adapter == null)
            throw new InvalidOperationException($"No adapter registered for provider '{code}'.");
        return adapter;
    }

    private static void ValidateProviderConfigured(ConnectorProvider provider, bool emailIntake = false)
    {
        if (string.IsNullOrWhiteSpace(provider.ClientId) ||
            string.IsNullOrWhiteSpace(provider.ClientSecret) ||
            string.IsNullOrWhiteSpace(provider.RedirectUri))
        {
            var table = emailIntake ? "catalog.EmailIntakeProviders" : "catalog.ConnectorProviders";
            throw new InvalidOperationException(
                $"Provider '{provider.ProviderCode}' is not configured. Set ClientId, ClientSecret, and RedirectUri in {table}.");
        }
    }

    private const string EmailIntakePurpose = "EmailIntake";
    private const string EmailIntakeMarkerJson = "{\"oauthSource\":\"EmailIntake\"}";

    // One's own mailbox: the Email intake sign-in, kept to its owner.
    private const string UserMailboxMarkerJson = "{\"oauthSource\":\"EmailIntake\",\"privateToOwner\":true}";

    private static bool IsEmailIntake(string? purpose) =>
        string.Equals(purpose?.Trim(), EmailIntakePurpose, StringComparison.OrdinalIgnoreCase)
        || string.Equals(purpose?.Trim(), UserMailbox.Purpose, StringComparison.OrdinalIgnoreCase);

    /// <summary>A connector made by MailOwl's sign-in (marked in its ConfigJson).</summary>
    private static bool IsEmailIntakeConnector(string? configJson)
    {
        if (string.IsNullOrWhiteSpace(configJson))
            return false;
        try
        {
            using var doc = JsonDocument.Parse(configJson);
            return doc.RootElement.ValueKind == JsonValueKind.Object
                && doc.RootElement.TryGetProperty("oauthSource", out var source)
                && source.ValueKind == JsonValueKind.String
                && IsEmailIntake(source.GetString());
        }
        catch (JsonException)
        {
            return false;
        }
    }

    /// <summary>
    /// MailOwl's own Gmail / Outlook app, from catalog."EmailIntakeProviders" (kept apart from ConnectorProviders so
    /// other features are not affected). No local override: the table's values are always used.
    /// </summary>
    private async Task<ConnectorProvider> RequireEmailIntakeProviderAsync(string code, CancellationToken cancellationToken)
    {
        var raw = _configuration.GetConnectionString("DefaultConnection")
            ?? throw new InvalidOperationException("Catalog connection string is not configured.");
        await using var connection = new NpgsqlConnection(raw);
        await connection.OpenAsync(cancellationToken);
        const string sql = """
            SELECT "Id", "ProviderCode", "DisplayName", "ClientId", "ClientSecret", "AuthUrl", "TokenUrl",
                   "Scopes", "RedirectUri", "IsActive", "CreatedAtUtc", "ModifiedAtUtc"
            FROM catalog."EmailIntakeProviders"
            WHERE upper("ProviderCode") = upper(@Code) AND "IsActive" = true
            LIMIT 1;
            """;
        try
        {
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@Code", code.Trim());
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                throw new InvalidOperationException(
                    $"Email intake provider '{code}' is not set up. Add it to catalog.EmailIntakeProviders.");
            var intakeProvider = new ConnectorProvider
            {
                Id = reader.GetGuid(0),
                ProviderCode = reader.GetString(1),
                DisplayName = reader.GetString(2),
                ClientId = reader.GetString(3),
                ClientSecret = reader.GetString(4),
                AuthUrl = reader.GetString(5),
                TokenUrl = reader.GetString(6),
                Scopes = reader.GetString(7),
                RedirectUri = reader.IsDBNull(8) ? string.Empty : reader.GetString(8),
                IsActive = reader.GetBoolean(9),
                CreatedAtUtc = reader.GetDateTime(10),
                ModifiedAtUtc = reader.IsDBNull(11) ? null : reader.GetDateTime(11),
            };
            // A laptop signs in to the Email intake app through its own redirect (EmailIntakeProviderOverrides), like
            // ConnectorProviderOverrides does for the other connectors. Development only.
            return ApplyLocalOverride(intakeProvider, "EmailIntakeProviderOverrides");
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            throw new InvalidOperationException(
                "catalog.EmailIntakeProviders does not exist. Run scripts/postgres/Create-EmailIntakeProviders-Table.sql on the catalog database.");
        }
    }

    // ClientSecret may be stored encrypted (enc:v1:...) or, as before, in plain text.
    private ConnectorProviderConfig ToConfig(ConnectorProvider p) =>
        new(p.ProviderCode, p.ClientId, _secrets.Unprotect(p.ClientSecret) ?? string.Empty, p.AuthUrl, p.TokenUrl, p.Scopes, p.RedirectUri, p.ExtraConfigJson);

    private Guid RequireTenantId() =>
        _tenantContext.TenantId ?? throw new InvalidOperationException("Tenant context is required.");

    private string ResolveSigningKey()
    {
        var key = _options.StateSigningKey;
        if (string.IsNullOrWhiteSpace(key))
            key = _configuration["EzofisAuth:SigningKey"];
        if (string.IsNullOrWhiteSpace(key))
            throw new InvalidOperationException("Configure ConnectorOAuth:StateSigningKey or EzofisAuth:SigningKey.");
        return key;
    }

    private static string AppendQuery(string baseUrl, IReadOnlyDictionary<string, string> query)
    {
        var qs = string.Join("&", query.Select(kv =>
            $"{Uri.EscapeDataString(kv.Key)}={Uri.EscapeDataString(kv.Value)}"));
        if (string.IsNullOrWhiteSpace(baseUrl))
            return "?" + qs;
        return baseUrl.Contains('?', StringComparison.Ordinal) ? $"{baseUrl}&{qs}" : $"{baseUrl}?{qs}";
    }

    private sealed record TokenRow(
        string? ProviderCode,
        string? ConfigJson,
        string? AccessToken,
        string? RefreshToken,
        DateTime? TokenExpiresAtUtc,
        string? ExternalAccountEmail,
        string? ExternalAccountId,
        string? OAuthStatus);
}
