using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// QuickBooks webhooks for synced tables. Intuit posts the changed record types per company (realmId),
/// signed with the app's verifier token; each tenant registered for that company syncs its tables that
/// read those record types and add new records automatically.
/// </summary>
public sealed class DataTableWebhookService : IDataTableWebhookService
{
    private readonly IOptions<DataTableWebhookOptions> _options;
    private readonly DataTableWebhookRegistry _registry;
    private readonly ITenantConnectionStringResolver _connectionStrings;
    private readonly IServiceScopeFactory _scopes;
    private readonly ILogger<DataTableWebhookService> _logger;

    public DataTableWebhookService(
        IOptions<DataTableWebhookOptions> options,
        DataTableWebhookRegistry registry,
        ITenantConnectionStringResolver connectionStrings,
        IServiceScopeFactory scopes,
        ILogger<DataTableWebhookService> logger)
    {
        _options = options;
        _registry = registry;
        _connectionStrings = connectionStrings;
        _scopes = scopes;
        _logger = logger;
    }

    public bool QuickBooksEnabled => !string.IsNullOrWhiteSpace(_options.Value.QuickBooksVerifierToken);

    public bool VerifyQuickBooks(string body, string? signature)
    {
        var token = _options.Value.QuickBooksVerifierToken?.Trim();
        return !string.IsNullOrWhiteSpace(token) && SignatureMatches(body, signature, token);
    }

    public async Task HandleQuickBooksAsync(string body, string? signature, CancellationToken cancellationToken = default)
    {
        if (!VerifyQuickBooks(body, signature))
            throw new UnauthorizedAccessException("QuickBooks webhook signature is invalid.");

        foreach (var (realmId, entities) in ParseQuickBooksEvents(body))
        {
            var tenants = await _registry.FindTenantsAsync(DataTableSourceTypes.QuickBooks, realmId, cancellationToken);
            if (tenants.Count == 0)
            {
                _logger.LogInformation("QuickBooks webhook for realm {RealmId}: no tenant has a table on it.", realmId);
                continue;
            }

            foreach (var tenantId in tenants)
            {
                try
                {
                    var synced = await SyncTenantAsync(tenantId, realmId, entities, cancellationToken);
                    _logger.LogInformation(
                        "QuickBooks webhook for realm {RealmId} ({Entities}) synced {Count} table(s) in tenant {TenantId}.",
                        realmId, string.Join(", ", entities), synced, tenantId);
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "QuickBooks webhook sync failed for tenant {TenantId}.", tenantId);
                }
            }
        }
    }

    private async Task<int> SyncTenantAsync(
        Guid tenantId, string realmId, IReadOnlyCollection<string> entities, CancellationToken cancellationToken)
    {
        var connectionString = await _connectionStrings.GetConnectionStringAsync(tenantId, cancellationToken);
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException("Tenant connection string not resolved for the QuickBooks webhook.");

        using var scope = _scopes.CreateScope();
        var services = scope.ServiceProvider;
        services.GetRequiredService<ITenantConnectionProvider>().SetConnectionString(connectionString);
        services.GetRequiredService<JobExecutionContext>().Set(tenantId, EmailIngestActorResolver.SystemUserId);
        return await services.GetRequiredService<IDataTableService>().SyncFromSourceEventAsync(
            tenantId, DataTableSourceTypes.QuickBooks, realmId, entities, cancellationToken);
    }

    /// <summary>Intuit signs the raw body: base64(HMAC-SHA256(verifier token, body)).</summary>
    internal static bool SignatureMatches(string body, string? signature, string token)
    {
        if (string.IsNullOrWhiteSpace(signature))
            return false;
        byte[] given;
        try
        {
            given = Convert.FromBase64String(signature.Trim());
        }
        catch (FormatException)
        {
            return false;
        }

        var expected = HMACSHA256.HashData(Encoding.UTF8.GetBytes(token), Encoding.UTF8.GetBytes(body));
        return CryptographicOperations.FixedTimeEquals(expected, given);
    }

    /// <summary>
    /// Changed record types per company. Reads both Intuit formats: the classic
    /// <c>{"eventNotifications":[{"realmId","dataChangeEvent":{"entities":[{"name"}]}}]}</c> and the
    /// CloudEvents array <c>[{"intuitaccountid","type":"qbo.customer.created.v1"}]</c>.
    /// </summary>
    internal static IReadOnlyDictionary<string, IReadOnlyCollection<string>> ParseQuickBooksEvents(string body)
    {
        var result = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        void Add(string? realm, string? entity)
        {
            if (string.IsNullOrWhiteSpace(realm) || string.IsNullOrWhiteSpace(entity))
                return;
            if (!result.TryGetValue(realm.Trim(), out var set))
                result[realm.Trim()] = set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            set.Add(entity.Trim());
        }

        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement;
        if (root.ValueKind == JsonValueKind.Object
            && root.TryGetProperty("eventNotifications", out var notifications)
            && notifications.ValueKind == JsonValueKind.Array)
        {
            foreach (var notification in notifications.EnumerateArray())
            {
                var realm = notification.TryGetProperty("realmId", out var r) ? r.GetString() : null;
                if (!notification.TryGetProperty("dataChangeEvent", out var change)
                    || !change.TryGetProperty("entities", out var items)
                    || items.ValueKind != JsonValueKind.Array)
                    continue;
                foreach (var item in items.EnumerateArray())
                    Add(realm, item.TryGetProperty("name", out var n) ? n.GetString() : null);
            }
        }
        else if (root.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in root.EnumerateArray())
            {
                var realm = item.TryGetProperty("intuitaccountid", out var r) ? r.GetString() : null;
                var type = item.TryGetProperty("type", out var t) ? t.GetString() : null;
                // "qbo.purchaseorder.created.v1" → "purchaseorder"
                var parts = type?.Split('.');
                Add(realm, parts is { Length: >= 2 } ? parts[1] : null);
            }
        }

        return result.ToDictionary(p => p.Key, p => (IReadOnlyCollection<string>)p.Value.ToList(), StringComparer.Ordinal);
    }
}
