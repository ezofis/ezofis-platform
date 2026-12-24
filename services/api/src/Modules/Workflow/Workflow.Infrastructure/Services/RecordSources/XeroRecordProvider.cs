using System.Globalization;
using System.Net;
using System.Text.Json;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services.RecordSources;

/// <summary>
/// Xero records (Accounting API): a purchase order by its number (PurchaseOrderNumber, e.g. PO-0008), and a supplier (a
/// Xero contact) by its name or its vendor code (the contact's Account Number). A purchase order names only its contact,
/// so that contact is read too, for the PO's vendor code and supplier address. Both answer with the standard field
/// names. Read only: GET requests, nothing is changed in Xero.
/// </summary>
public sealed class XeroRecordProvider : IConnectorRecordProvider
{
    internal const string ApiBase = "https://api.xero.com/api.xro/2.0";
    private const string HttpClientName = nameof(IConnectorProviderAdapter);

    private readonly IConnectorOAuthService _oauth;
    private readonly IHttpClientFactory _httpClientFactory;

    public XeroRecordProvider(IConnectorOAuthService oauth, IHttpClientFactory httpClientFactory)
    {
        _oauth = oauth;
        _httpClientFactory = httpClientFactory;
    }

    public string ProviderCode => "XERO";

    public IReadOnlyList<ConnectorRecordEntityInfo> Entities { get; } =
    [
        StandardPurchaseOrder.Info(StandardPurchaseOrder.PoNumber),
        StandardVendor.Info(StandardVendor.VendorName, StandardVendor.VendorCode),
    ];

    public async Task<IReadOnlyList<IReadOnlyDictionary<string, object?>>> LookupAsync(
        Guid connectorId,
        string entity,
        string keyField,
        string value,
        int limit,
        CancellationToken cancellationToken = default)
    {
        var accessToken = await _oauth.GetValidAccessTokenAsync(connectorId, cancellationToken);
        var tenantId = await _oauth.GetExternalAccountIdAsync(connectorId, cancellationToken)
            ?? throw new InvalidOperationException("The Xero organisation is missing. Disconnect and sign in to Xero again.");
        var term = value.Trim();

        // The service already checked entity and key field.
        if (string.Equals(entity, ConnectorRecordEntities.Vendor, StringComparison.OrdinalIgnoreCase))
        {
            var byCode = string.Equals(keyField, StandardVendor.VendorCode, StringComparison.OrdinalIgnoreCase);
            var body = await GetAsync(ContactsSearchPath(term, byCode), accessToken, tenantId, cancellationToken);
            return body is null ? [] : RankContacts(body, term, byCode).Take(Math.Max(1, limit)).Select(ContactToStandard).ToList();
        }

        var poBody = await GetAsync($"/PurchaseOrders/{Uri.EscapeDataString(term)}", accessToken, tenantId, cancellationToken);
        var po = poBody is null ? null : FirstPurchaseOrder(poBody, term);
        if (po is null)
            return [];

        JsonElement? contact = null;
        if (ContactId(po.Value) is { } contactId)
        {
            var contactBody = await GetAsync($"/Contacts/{Uri.EscapeDataString(contactId)}", accessToken, tenantId, cancellationToken);
            contact = contactBody is null ? null : First(contactBody, "Contacts");
        }
        return [PurchaseOrderToStandard(po.Value, contact)];
    }

    /// <summary>The answer's JSON, or null when Xero has no such record (404).</summary>
    private async Task<string?> GetAsync(string path, string accessToken, string tenantId, CancellationToken cancellationToken)
    {
        using var client = _httpClientFactory.CreateClient(HttpClientName);
        using var request = new HttpRequestMessage(HttpMethod.Get, ApiBase + path);
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", accessToken);
        request.Headers.Add("xero-tenant-id", tenantId);
        request.Headers.Accept.ParseAdd("application/json");
        using var response = await client.SendAsync(request, cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
            return null;
        var body = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException($"Xero answered {(int)response.StatusCode} for {path.Split('?')[0]}.");
        return body;
    }

    /// <summary>
    /// The contacts query: by vendor code an exact Account Number match; by name Xero's searchTerm (it matches part of the
    /// name, case ignored), ranked afterwards so an exact name comes first.
    /// </summary>
    internal static string ContactsSearchPath(string value, bool byCode)
    {
        var clean = value.Replace("\"", string.Empty, StringComparison.Ordinal).Trim();
        return byCode
            ? "/Contacts?where=" + Uri.EscapeDataString($"AccountNumber==\"{clean}\"")
            : "/Contacts?searchTerm=" + Uri.EscapeDataString(clean);
    }

    /// <summary>The contacts of an answer, best first: by code only exact codes; by name the exact name, then the rest.</summary>
    internal static IReadOnlyList<JsonElement> RankContacts(string body, string value, bool byCode)
    {
        using var doc = JsonDocument.Parse(body);
        if (!doc.RootElement.TryGetProperty("Contacts", out var list) || list.ValueKind != JsonValueKind.Array)
            return [];
        var all = list.EnumerateArray().Select(c => c.Clone()).ToList();
        if (byCode)
            return all.Where(c => string.Equals(Text(c, "AccountNumber"), value, StringComparison.OrdinalIgnoreCase)).ToList();
        return all
            .OrderBy(c => string.Equals(Text(c, "Name"), value, StringComparison.OrdinalIgnoreCase) ? 0 : 1)
            .ToList();
    }

    /// <summary>The purchase order of a /PurchaseOrders answer whose number is <paramref name="number"/> (case ignored).</summary>
    internal static JsonElement? FirstPurchaseOrder(string body, string number)
    {
        using var doc = JsonDocument.Parse(body);
        if (!doc.RootElement.TryGetProperty("PurchaseOrders", out var list) || list.ValueKind != JsonValueKind.Array)
            return null;
        foreach (var po in list.EnumerateArray())
        {
            if (string.Equals(Text(po, "PurchaseOrderNumber"), number, StringComparison.OrdinalIgnoreCase))
                return po.Clone();
        }
        return null;
    }

    /// <summary>A Xero purchase order (and its contact, when read) with the standard purchase-order field names.</summary>
    internal static IReadOnlyDictionary<string, object?> PurchaseOrderToStandard(JsonElement po, JsonElement? contact)
    {
        var lines = po.TryGetProperty("LineItems", out var items) && items.ValueKind == JsonValueKind.Array
            ? items.EnumerateArray().Select((l, i) => LineToStandard(l, i + 1)).ToList()
            : [];
        return new Dictionary<string, object?>
        {
            [StandardPurchaseOrder.PoNumber] = Text(po, "PurchaseOrderNumber"),
            [StandardPurchaseOrder.Supplier] = Text(po, "Contact", "Name") ?? (contact is { } c1 ? Text(c1, "Name") : null),
            [StandardPurchaseOrder.VendorCode] = contact is { } c2 ? Text(c2, "AccountNumber") : null,
            [StandardPurchaseOrder.SupplierAddress] = contact is { } c3 ? Address(c3) : null,
            [StandardPurchaseOrder.ShipToAddress] = Text(po, "DeliveryAddress"),
            [StandardPurchaseOrder.PoDate] = DateOnlyText(Text(po, "DateString")),
            [StandardPurchaseOrder.Terms] = null,
            [StandardPurchaseOrder.Buyer] = Text(po, "AttentionTo"),
            [StandardPurchaseOrder.PoAmount] = Number(po, "Total"),
            [StandardPurchaseOrder.Currency] = Text(po, "CurrencyCode"),
            [StandardPurchaseOrder.PoStatus] = Text(po, "Status"),
            [StandardPurchaseOrder.Notes] = Text(po, "DeliveryInstructions") ?? Text(po, "Reference"),
            [StandardPurchaseOrder.Lines] = lines,
        };
    }

    /// <summary>A Xero contact with the standard vendor field names; missing values are null. Archived contacts are Inactive.</summary>
    internal static IReadOnlyDictionary<string, object?> ContactToStandard(JsonElement c)
    {
        var status = Text(c, "ContactStatus");
        var phone = c.TryGetProperty("Phones", out var phones) && phones.ValueKind == JsonValueKind.Array
            ? phones.EnumerateArray()
                .Select(p => string.Join(" ", new[] { Text(p, "PhoneCountryCode"), Text(p, "PhoneAreaCode"), Text(p, "PhoneNumber") }
                    .Where(x => x is not null)))
                .FirstOrDefault(p => p.Length > 0 && p.Any(char.IsDigit))
            : null;
        return new Dictionary<string, object?>
        {
            [StandardVendor.VendorName] = Text(c, "Name"),
            [StandardVendor.VendorCode] = Text(c, "AccountNumber"),
            [StandardVendor.CompanyName] = Text(c, "Name"),
            [StandardVendor.TaxId] = Text(c, "TaxNumber"),
            [StandardVendor.Address] = Address(c),
            [StandardVendor.Email] = Text(c, "EmailAddress"),
            [StandardVendor.Phone] = string.IsNullOrWhiteSpace(phone) ? null : phone,
            [StandardVendor.Terms] = null,
            [StandardVendor.Currency] = Text(c, "DefaultCurrency"),
            [StandardVendor.Status] = status is null || string.Equals(status, "ACTIVE", StringComparison.OrdinalIgnoreCase) ? "Active" : "Inactive",
        };
    }

    private static IReadOnlyDictionary<string, object?> LineToStandard(JsonElement line, int number) =>
        new Dictionary<string, object?>
        {
            [StandardPurchaseOrder.LineNo] = number,
            [StandardPurchaseOrder.PartNumber] = Text(line, "ItemCode"),
            [StandardPurchaseOrder.Description] = Text(line, "Description"),
            [StandardPurchaseOrder.Uom] = null,
            [StandardPurchaseOrder.Quantity] = Number(line, "Quantity"),
            [StandardPurchaseOrder.UnitCost] = Number(line, "UnitAmount"),
            [StandardPurchaseOrder.Extended] = Number(line, "LineAmount"),
        };

    /// <summary>
    /// The contact's address on one line: the postal (billing) address when it has anything, else the street address.
    /// Street lines, city, region, postcode, country.
    /// </summary>
    private static string? Address(JsonElement c)
    {
        if (!c.TryGetProperty("Addresses", out var list) || list.ValueKind != JsonValueKind.Array)
            return null;
        var lines = list.EnumerateArray()
            .OrderBy(a => string.Equals(Text(a, "AddressType"), "POBOX", StringComparison.OrdinalIgnoreCase) ? 0 : 1)
            .Select(a => string.Join(", ", new[] { "AddressLine1", "AddressLine2", "AddressLine3", "AddressLine4", "City", "Region", "PostalCode", "Country" }
                .Select(p => Text(a, p))
                .Where(p => p is not null)));
        return lines.FirstOrDefault(l => l.Length > 0);
    }

    private static string? ContactId(JsonElement po) => Text(po, "Contact", "ContactID");

    private static JsonElement? First(string body, string listName)
    {
        using var doc = JsonDocument.Parse(body);
        return doc.RootElement.TryGetProperty(listName, out var list) && list.ValueKind == JsonValueKind.Array && list.GetArrayLength() > 0
            ? list[0].Clone()
            : null;
    }

    /// <summary>"2026-12-24T00:00:00" → "2026-12-24".</summary>
    private static string? DateOnlyText(string? dateString) =>
        dateString is { Length: >= 10 } ? dateString[..10] : dateString;

    private static decimal? Number(JsonElement el, string name)
    {
        if (!el.TryGetProperty(name, out var v))
            return null;
        if (v.ValueKind == JsonValueKind.Number && v.TryGetDecimal(out var d))
            return d;
        return v.ValueKind == JsonValueKind.String && decimal.TryParse(v.GetString(), NumberStyles.Number, CultureInfo.InvariantCulture, out var s)
            ? s
            : null;
    }

    private static string? Text(JsonElement el, params string[] path)
    {
        foreach (var name in path)
        {
            if (el.ValueKind != JsonValueKind.Object || !el.TryGetProperty(name, out el))
                return null;
        }

        var text = el.ValueKind == JsonValueKind.String ? el.GetString() : el.ValueKind == JsonValueKind.Number ? el.GetRawText() : null;
        return string.IsNullOrWhiteSpace(text) ? null : text.Trim();
    }
}
