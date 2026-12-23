using System.Text.Json;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services.RecordSources;

/// <summary>
/// QuickBooks Online records: a purchase order by its PO Number (QuickBooks DocNumber), and a vendor by its name
/// (DisplayName, then CompanyName) or its vendor code (the QuickBooks vendor Id, the same code a PO gives as its
/// "Vendor Code"). The PO reuses the lookup the old AP Agent uses (<see cref="QuickBooksPurchaseOrderMapper"/>). Both
/// answer with the standard field names. Read only.
/// </summary>
public sealed class QuickBooksRecordProvider : IConnectorRecordProvider
{
    private readonly IConnectorOAuthService _oauth;

    public QuickBooksRecordProvider(IConnectorOAuthService oauth) => _oauth = oauth;

    public string ProviderCode => "QUICKBOOKS";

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
        // The service already checked entity and key field.
        if (string.Equals(entity, ConnectorRecordEntities.Vendor, StringComparison.OrdinalIgnoreCase))
        {
            var field = string.Equals(keyField, StandardVendor.VendorCode, StringComparison.OrdinalIgnoreCase) ? "Id" : "Name";
            var vendors = await _oauth.FindQuickBooksVendorsAsync(connectorId, field, value, limit, cancellationToken);
            return vendors.Select(VendorToStandard).ToList();
        }

        var found = await _oauth.LookupQuickBooksPurchaseOrderAsync(connectorId, value, cancellationToken);
        return found.Found && found.PurchaseOrder is not null ? [ToStandard(found.PurchaseOrder)] : [];
    }

    /// <summary>A QuickBooks purchase order with the standard purchase-order field names.</summary>
    public static IReadOnlyDictionary<string, object?> ToStandard(ConnectorQuickBooksPurchaseOrderDto po) =>
        new Dictionary<string, object?>
        {
            [StandardPurchaseOrder.PoNumber] = po.PoNumber,
            [StandardPurchaseOrder.Supplier] = po.VendorName,
            [StandardPurchaseOrder.VendorCode] = po.Vendor,
            [StandardPurchaseOrder.SupplierAddress] = po.VendorAddress,
            [StandardPurchaseOrder.ShipToAddress] = po.ShipToAddress,
            [StandardPurchaseOrder.PoDate] = po.PoDate,
            [StandardPurchaseOrder.Terms] = po.Terms,
            [StandardPurchaseOrder.Buyer] = po.Buyer,
            [StandardPurchaseOrder.PoAmount] = po.PoAmount,
            [StandardPurchaseOrder.Currency] = po.Currency,
            [StandardPurchaseOrder.PoStatus] = po.PoStatus,
            [StandardPurchaseOrder.Notes] = po.Notes,
            [StandardPurchaseOrder.Lines] = po.PoLineItem.Select(ToStandardLine).ToList(),
        };

    /// <summary>A QuickBooks vendor (its raw JSON) with the standard vendor field names; missing values are null.</summary>
    public static IReadOnlyDictionary<string, object?> VendorToStandard(string rawJson)
    {
        using var doc = JsonDocument.Parse(rawJson);
        var v = doc.RootElement;
        var active = !v.TryGetProperty("Active", out var act) || act.ValueKind != JsonValueKind.False;
        return new Dictionary<string, object?>
        {
            [StandardVendor.VendorName] = Text(v, "DisplayName") ?? Text(v, "CompanyName"),
            [StandardVendor.VendorCode] = Text(v, "Id"),
            [StandardVendor.CompanyName] = Text(v, "CompanyName"),
            [StandardVendor.TaxId] = Text(v, "TaxIdentifier"),
            [StandardVendor.Address] = Address(v),
            [StandardVendor.Email] = Text(v, "PrimaryEmailAddr", "Address"),
            [StandardVendor.Phone] = Text(v, "PrimaryPhone", "FreeFormNumber"),
            [StandardVendor.Terms] = Text(v, "TermRef", "name"),
            [StandardVendor.Currency] = Text(v, "CurrencyRef", "value"),
            [StandardVendor.Status] = active ? "Active" : "Inactive",
        };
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

    /// <summary>The billing address on one line: street lines, city, region, postcode, country.</summary>
    private static string? Address(JsonElement v)
    {
        if (!v.TryGetProperty("BillAddr", out var a))
            return null;
        var parts = new[] { "Line1", "Line2", "Line3", "Line4", "Line5", "City", "CountrySubDivisionCode", "PostalCode", "Country" }
            .Select(p => Text(a, p))
            .Where(p => p is not null);
        var line = string.Join(", ", parts);
        return line.Length == 0 ? null : line;
    }

    private static IReadOnlyDictionary<string, object?> ToStandardLine(ConnectorQuickBooksPoLineDto line) =>
        new Dictionary<string, object?>
        {
            [StandardPurchaseOrder.LineNo] = line.LineNo,
            [StandardPurchaseOrder.PartNumber] = line.ItemNo,
            [StandardPurchaseOrder.Description] = line.Description,
            [StandardPurchaseOrder.Uom] = line.Uom,
            [StandardPurchaseOrder.Quantity] = line.Quantity,
            [StandardPurchaseOrder.UnitCost] = line.Rate,
            [StandardPurchaseOrder.Extended] = line.LineAmount,
        };
}
