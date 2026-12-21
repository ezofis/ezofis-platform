using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services.RecordSources;

/// <summary>
/// QuickBooks Online records: a purchase order by its PO Number (QuickBooks DocNumber). Reuses the lookup the old AP
/// Agent uses (sign-in refresh, sandbox/production, <see cref="QuickBooksPurchaseOrderMapper"/>) and maps its answer to
/// the standard purchase-order fields.
/// </summary>
public sealed class QuickBooksRecordProvider : IConnectorRecordProvider
{
    private readonly IConnectorOAuthService _oauth;

    public QuickBooksRecordProvider(IConnectorOAuthService oauth) => _oauth = oauth;

    public string ProviderCode => "QUICKBOOKS";

    public IReadOnlyList<ConnectorRecordEntityInfo> Entities { get; } = [StandardPurchaseOrder.Info(StandardPurchaseOrder.PoNumber)];

    public async Task<IReadOnlyList<IReadOnlyDictionary<string, object?>>> LookupAsync(
        Guid connectorId,
        string entity,
        string keyField,
        string value,
        int limit,
        CancellationToken cancellationToken = default)
    {
        // The service already checked entity and key field; only one combination exists for QuickBooks today.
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
