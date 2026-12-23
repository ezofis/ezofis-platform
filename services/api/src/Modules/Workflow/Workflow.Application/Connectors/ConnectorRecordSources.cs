namespace SaaSApp.Workflow.Application.Connectors;

/*
 * Record sources: one standard way to read business records (a purchase order, later a vendor, ...) from any connected
 * system. The caller (an Agent Builder agent, through the agents service) asks for an entity by a key field and always
 * gets the same standard field names, whatever the system behind the connection. Each system is one
 * IConnectorRecordProvider (QuickBooks first); a new system is a new provider, with no change for the callers.
 *
 * The standard field names are the EZOFIS PO Master form's labels, so a record read from a connection looks like an
 * entry of that form and an agent reads both the same way.
 */

/// <summary>The standard record types (entities) a connection can supply.</summary>
public static class ConnectorRecordEntities
{
    public const string PurchaseOrder = "purchase_order";
    public const string Vendor = "vendor";
}

/// <summary>The standard fields of a purchase order (the EZOFIS PO Master form's labels).</summary>
public static class StandardPurchaseOrder
{
    public const string PoNumber = "PO Number";
    public const string Supplier = "Supplier";
    public const string VendorCode = "Vendor Code";
    public const string SupplierAddress = "Supplier Address";
    public const string ShipToAddress = "Ship To Address";
    public const string PoDate = "PO Date";
    public const string Terms = "Terms";
    public const string Buyer = "Buyer";
    public const string PoAmount = "PO Amount";
    public const string Currency = "Currency";
    public const string PoStatus = "PO Status";
    public const string Notes = "Notes";

    /// <summary>The order lines: a list of records with the <see cref="LineFields"/>.</summary>
    public const string Lines = "PO Line Item";

    public const string LineNo = "Line";
    public const string PartNumber = "Part Number";
    public const string Description = "Description";
    public const string Uom = "UOM";
    public const string Quantity = "Quantity";
    public const string UnitCost = "Unit Cost";
    public const string Extended = "Extended";

    public static readonly IReadOnlyList<string> Fields =
    [
        PoNumber, Supplier, VendorCode, SupplierAddress, ShipToAddress, PoDate, Terms, Buyer, PoAmount, Currency, PoStatus, Notes, Lines,
    ];

    public static readonly IReadOnlyList<string> LineFields = [LineNo, PartNumber, Description, Uom, Quantity, UnitCost, Extended];

    /// <summary>What a purchase order can be looked up by, with the key fields one provider supports.</summary>
    public static ConnectorRecordEntityInfo Info(params string[] keyFields) =>
        new(ConnectorRecordEntities.PurchaseOrder, "Purchase order", keyFields, Fields, LineFields);
}

/// <summary>The standard fields of a vendor (the names the AP agent's vendor check reads: "Vendor Code", "Tax ID", "Vendor Name").</summary>
public static class StandardVendor
{
    public const string VendorName = "Vendor Name";
    public const string VendorCode = "Vendor Code";
    public const string CompanyName = "Company Name";
    public const string TaxId = "Tax ID";
    public const string Address = "Address";
    public const string Email = "Email";
    public const string Phone = "Phone";
    public const string Terms = "Terms";
    public const string Currency = "Currency";
    public const string Status = "Status";

    public static readonly IReadOnlyList<string> Fields =
    [
        VendorName, VendorCode, CompanyName, TaxId, Address, Email, Phone, Terms, Currency, Status,
    ];

    /// <summary>What a vendor can be looked up by, with the key fields one provider supports.</summary>
    public static ConnectorRecordEntityInfo Info(params string[] keyFields) =>
        new(ConnectorRecordEntities.Vendor, "Vendor", keyFields, Fields, []);
}

/// <summary>One record type a connection supplies: what it can be looked up by and the standard fields it returns.</summary>
public sealed record ConnectorRecordEntityInfo(
    string Entity,
    string Title,
    IReadOnlyList<string> KeyFields,
    IReadOnlyList<string> Fields,
    IReadOnlyList<string> LineFields);

/// <summary>The record types a connection can supply (empty when its system has no provider yet).</summary>
public sealed record ConnectorRecordCapabilities(
    Guid ConnectorId,
    string ProviderCode,
    IReadOnlyList<ConnectorRecordEntityInfo> Entities);

/// <summary>Look up records of <paramref name="Entity"/> whose <paramref name="KeyField"/> equals <paramref name="Value"/>.</summary>
public sealed record ConnectorRecordLookupRequest(string Entity, string KeyField, string Value, int? Limit = null);

/// <summary>The records found, each with the entity's standard field names (lines as a list of records).</summary>
public sealed record ConnectorRecordLookupResponse(
    string Entity,
    bool Found,
    int Count,
    IReadOnlyList<IReadOnlyDictionary<string, object?>> Records);

/// <summary>Reads standard records from one kind of connected system (its connector ProviderCode).</summary>
public interface IConnectorRecordProvider
{
    /// <summary>The connector ProviderCode this provider reads (for example QUICKBOOKS).</summary>
    string ProviderCode { get; }

    IReadOnlyList<ConnectorRecordEntityInfo> Entities { get; }

    /// <summary>
    /// The records of <paramref name="entity"/> whose <paramref name="keyField"/> equals <paramref name="value"/>, at most
    /// <paramref name="limit"/>. Entity and key field are already checked against <see cref="Entities"/>.
    /// </summary>
    Task<IReadOnlyList<IReadOnlyDictionary<string, object?>>> LookupAsync(
        Guid connectorId,
        string entity,
        string keyField,
        string value,
        int limit,
        CancellationToken cancellationToken = default);
}

/// <summary>Picks the provider for a connection and checks the request; what the controller and callers use.</summary>
public interface IConnectorRecordSourceService
{
    Task<ConnectorRecordCapabilities> DescribeAsync(Guid connectorId, CancellationToken cancellationToken = default);

    Task<ConnectorRecordLookupResponse> LookupAsync(
        Guid connectorId,
        ConnectorRecordLookupRequest request,
        CancellationToken cancellationToken = default);
}

/// <summary>The connection does not exist in this tenant.</summary>
public sealed class ConnectorRecordSourceNotFoundException(string message) : Exception(message);
