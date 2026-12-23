using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services.RecordSources;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class ConnectorRecordSourceTests
{
    private static readonly Guid QuickBooksId = Guid.NewGuid();
    private static readonly Guid SlackId = Guid.NewGuid();
    private static readonly Guid DeletedId = Guid.NewGuid();

    private static ConnectorDto Connector(Guid id, string providerCode, bool deleted = false) =>
        new(id, Guid.NewGuid(), "c", providerCode, null, "connected", null, null, false,
            DateTime.UtcNow, null, Guid.Empty, null, deleted);

    private static (ConnectorRecordSourceService Service, FakeProvider Provider) Build()
    {
        var connectors = new FakeConnectorService();
        connectors.Add(Connector(QuickBooksId, "QUICKBOOKS"));
        connectors.Add(Connector(SlackId, "SLACK"));
        connectors.Add(Connector(DeletedId, "QUICKBOOKS", deleted: true));
        var provider = new FakeProvider();
        return (new ConnectorRecordSourceService(connectors, [provider]), provider);
    }

    private static ConnectorRecordLookupRequest Po(string value, string keyField = "PO Number", int? limit = null) =>
        new(ConnectorRecordEntities.PurchaseOrder, keyField, value, limit);

    [Fact]
    public async Task Describe_lists_the_providers_entities_with_standard_fields()
    {
        var (service, _) = Build();
        var caps = await service.DescribeAsync(QuickBooksId);
        Assert.Equal("QUICKBOOKS", caps.ProviderCode);
        var po = Assert.Single(caps.Entities);
        Assert.Equal("purchase_order", po.Entity);
        Assert.Equal(["PO Number"], po.KeyFields);
        Assert.Contains("Supplier", po.Fields);
        Assert.Contains("PO Line Item", po.Fields);
        Assert.Contains("Unit Cost", po.LineFields);
    }

    [Fact]
    public async Task Describe_is_empty_for_a_system_without_a_provider()
    {
        var (service, _) = Build();
        var caps = await service.DescribeAsync(SlackId);
        Assert.Equal("SLACK", caps.ProviderCode);
        Assert.Empty(caps.Entities);
    }

    [Fact]
    public async Task Missing_or_deleted_connection_is_not_found()
    {
        var (service, _) = Build();
        await Assert.ThrowsAsync<ConnectorRecordSourceNotFoundException>(() => service.DescribeAsync(Guid.NewGuid()));
        await Assert.ThrowsAsync<ConnectorRecordSourceNotFoundException>(() => service.LookupAsync(DeletedId, Po("1001")));
    }

    [Fact]
    public async Task Lookup_trims_the_value_matches_names_case_insensitively_and_returns_records()
    {
        var (service, provider) = Build();
        var result = await service.LookupAsync(QuickBooksId, new ConnectorRecordLookupRequest("Purchase_Order", "po number", "  1001 "));
        Assert.True(result.Found);
        Assert.Equal(1, result.Count);
        Assert.Equal("purchase_order", result.Entity);
        Assert.Equal("1001", result.Records[0]["PO Number"]);
        var call = Assert.Single(provider.Calls);
        Assert.Equal(("purchase_order", "PO Number", "1001", ConnectorRecordSourceService.DefaultLimit), (call.Entity, call.KeyField, call.Value, call.Limit));
    }

    [Fact]
    public async Task Lookup_with_no_match_is_not_found_with_zero_records()
    {
        var (service, _) = Build();
        var result = await service.LookupAsync(QuickBooksId, Po("missing"));
        Assert.False(result.Found);
        Assert.Equal(0, result.Count);
        Assert.Empty(result.Records);
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(500, ConnectorRecordSourceService.MaxLimit)]
    public async Task Lookup_clamps_the_limit_and_never_returns_more(int asked, int expected)
    {
        var (service, provider) = Build();
        provider.ExtraRecords = 50;
        var result = await service.LookupAsync(QuickBooksId, Po("1001", limit: asked));
        Assert.Equal(expected, provider.Calls[0].Limit);
        Assert.Equal(expected, result.Count);
    }

    [Theory]
    [InlineData("", "1001", "entity is required")]
    [InlineData("purchase_order", " ", "value is required")]
    public async Task Lookup_needs_entity_and_value(string entity, string value, string message)
    {
        var (service, provider) = Build();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(
            () => service.LookupAsync(QuickBooksId, new ConnectorRecordLookupRequest(entity, "PO Number", value)));
        Assert.Contains(message, ex.Message);
        Assert.Empty(provider.Calls);
    }

    [Fact]
    public async Task Lookup_refuses_a_too_long_value()
    {
        var (service, _) = Build();
        await Assert.ThrowsAsync<InvalidOperationException>(
            () => service.LookupAsync(QuickBooksId, Po(new string('x', ConnectorRecordSourceService.MaxValueLength + 1))));
    }

    [Fact]
    public async Task Lookup_refuses_an_unknown_key_field_and_names_the_allowed_ones()
    {
        var (service, provider) = Build();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => service.LookupAsync(QuickBooksId, Po("1001", keyField: "Supplier")));
        Assert.Contains("PO Number", ex.Message);
        Assert.Empty(provider.Calls);
    }

    [Fact]
    public async Task Lookup_refuses_an_unknown_entity_or_a_system_without_a_provider()
    {
        var (service, _) = Build();
        await Assert.ThrowsAsync<NotSupportedException>(
            () => service.LookupAsync(QuickBooksId, new ConnectorRecordLookupRequest("invoice", "Number", "1")));
        var ex = await Assert.ThrowsAsync<NotSupportedException>(() => service.LookupAsync(SlackId, Po("1001")));
        Assert.Contains("SLACK", ex.Message);
    }

    [Fact]
    public void QuickBooks_purchase_order_maps_to_the_standard_field_names()
    {
        var po = new ConnectorQuickBooksPurchaseOrderDto
        {
            PoNumber = "1001",
            VendorName = "Acme Supplies",
            Vendor = "56",
            VendorAddress = "1 Main St",
            ShipToAddress = "2 Dock Rd",
            PoDate = "2026-11-30",
            PoAmount = 125.50m,
            Currency = "USD",
            Terms = "Net 30",
            Buyer = "buyer@example.com",
            PoStatus = "Open",
            Notes = "Rush",
            PoLineItem =
            [
                new ConnectorQuickBooksPoLineDto
                {
                    LineNo = 1, ItemNo = "BOLT-10", Description = "Bolts", Quantity = 10m, Uom = "EA", Rate = 12.55m, LineAmount = 125.50m,
                },
            ],
        };

        var record = QuickBooksRecordProvider.ToStandard(po);

        Assert.Equal("1001", record["PO Number"]);
        Assert.Equal("Acme Supplies", record["Supplier"]);
        Assert.Equal("56", record["Vendor Code"]);
        Assert.Equal("1 Main St", record["Supplier Address"]);
        Assert.Equal("2 Dock Rd", record["Ship To Address"]);
        Assert.Equal("2026-11-30", record["PO Date"]);
        Assert.Equal(125.50m, record["PO Amount"]);
        Assert.Equal("USD", record["Currency"]);
        Assert.Equal("Net 30", record["Terms"]);
        Assert.Equal("Open", record["PO Status"]);
        Assert.All(StandardPurchaseOrder.Fields, f => Assert.True(record.ContainsKey(f), f));

        var lines = Assert.IsAssignableFrom<IEnumerable<IReadOnlyDictionary<string, object?>>>(record["PO Line Item"]);
        var line = Assert.Single(lines);
        Assert.Equal(1, line["Line"]);
        Assert.Equal("BOLT-10", line["Part Number"]);
        Assert.Equal(12.55m, line["Unit Cost"]);
        Assert.Equal(125.50m, line["Extended"]);
        Assert.All(StandardPurchaseOrder.LineFields, f => Assert.True(line.ContainsKey(f), f));
    }

    [Fact]
    public async Task QuickBooks_provider_uses_the_existing_lookup_and_returns_nothing_when_not_found()
    {
        var (oauth, stub) = StubProxy<IConnectorOAuthService>.Create();
        stub.Handlers[nameof(IConnectorOAuthService.LookupQuickBooksPurchaseOrderAsync)] = args =>
        {
            var number = (string)args[1]!;
            return Task.FromResult(number == "1001"
                ? new ConnectorQuickBooksPoLookupResponse(true, number, new ConnectorQuickBooksPurchaseOrderDto { PoNumber = number })
                : new ConnectorQuickBooksPoLookupResponse(false, number, null));
        };
        var provider = new QuickBooksRecordProvider(oauth);

        var found = await provider.LookupAsync(QuickBooksId, "purchase_order", "PO Number", "1001", 5);
        var missing = await provider.LookupAsync(QuickBooksId, "purchase_order", "PO Number", "9999", 5);

        Assert.Equal("1001", Assert.Single(found)["PO Number"]);
        Assert.Empty(missing);
        Assert.Equal(QuickBooksId, stub.Calls[0].Args[0]);
    }

    private const string HicksJson = """
        {"Id":"41","DisplayName":"Hicks Hardware","CompanyName":"Hicks Hardware Inc","Active":true,"TaxIdentifier":"XXXXXX1234",
         "PrimaryEmailAddr":{"Address":"ap@example.com"},"PrimaryPhone":{"FreeFormNumber":"(650) 555-0100"},
         "BillAddr":{"Line1":"42 Main St","City":"Middlefield","CountrySubDivisionCode":"CA","PostalCode":"94303"},
         "TermRef":{"value":"3","name":"Net 30"},"CurrencyRef":{"value":"USD"}}
        """;

    [Fact]
    public void QuickBooks_vendor_maps_to_the_standard_vendor_fields()
    {
        var record = QuickBooksRecordProvider.VendorToStandard(HicksJson);

        Assert.Equal("Hicks Hardware", record["Vendor Name"]);
        Assert.Equal("41", record["Vendor Code"]);
        Assert.Equal("Hicks Hardware Inc", record["Company Name"]);
        Assert.Equal("XXXXXX1234", record["Tax ID"]);
        Assert.Equal("42 Main St, Middlefield, CA, 94303", record["Address"]);
        Assert.Equal("ap@example.com", record["Email"]);
        Assert.Equal("Net 30", record["Terms"]);
        Assert.Equal("USD", record["Currency"]);
        Assert.Equal("Active", record["Status"]);
        Assert.All(StandardVendor.Fields, f => Assert.True(record.ContainsKey(f), f));
    }

    [Fact]
    public void QuickBooks_inactive_vendor_without_details_maps_with_nulls()
    {
        var record = QuickBooksRecordProvider.VendorToStandard("""{"Id":"7","CompanyName":"Old Co","Active":false}""");

        Assert.Equal("Old Co", record["Vendor Name"]);
        Assert.Equal("Inactive", record["Status"]);
        Assert.Null(record["Address"]);
        Assert.Null(record["Tax ID"]);
    }

    [Theory]
    [InlineData("Vendor Name", "Hicks Hardware", "Name")]
    [InlineData("Vendor Code", "41", "Id")]
    public async Task QuickBooks_provider_finds_a_vendor_by_name_or_code(string keyField, string value, string expectedField)
    {
        var (oauth, stub) = StubProxy<IConnectorOAuthService>.Create();
        stub.Handlers[nameof(IConnectorOAuthService.FindQuickBooksVendorsAsync)] = args =>
            Task.FromResult<IReadOnlyList<string>>((string)args[2]! == value ? [HicksJson] : []);
        var provider = new QuickBooksRecordProvider(oauth);

        var found = await provider.LookupAsync(QuickBooksId, "vendor", keyField, value, 5);
        var missing = await provider.LookupAsync(QuickBooksId, "vendor", keyField, "nobody", 5);

        Assert.Equal("Hicks Hardware", Assert.Single(found)["Vendor Name"]);
        Assert.Empty(missing);
        Assert.Equal(expectedField, stub.Calls[0].Args[1]);
    }

    [Fact]
    public void QuickBooks_provider_supplies_purchase_orders_and_vendors()
    {
        var provider = new QuickBooksRecordProvider(StubProxy<IConnectorOAuthService>.Create().Instance);

        Assert.Equal(["purchase_order", "vendor"], provider.Entities.Select(e => e.Entity));
        Assert.Equal(["Vendor Name", "Vendor Code"], provider.Entities[1].KeyFields);
    }

    private sealed class FakeProvider : IConnectorRecordProvider
    {
        public List<(string Entity, string KeyField, string Value, int Limit)> Calls { get; } = [];
        public int ExtraRecords { get; set; }

        public string ProviderCode => "QuickBooks";

        public IReadOnlyList<ConnectorRecordEntityInfo> Entities { get; } = [StandardPurchaseOrder.Info(StandardPurchaseOrder.PoNumber)];

        public Task<IReadOnlyList<IReadOnlyDictionary<string, object?>>> LookupAsync(
            Guid connectorId, string entity, string keyField, string value, int limit, CancellationToken cancellationToken = default)
        {
            Calls.Add((entity, keyField, value, limit));
            if (value == "missing")
                return Task.FromResult<IReadOnlyList<IReadOnlyDictionary<string, object?>>>([]);
            var records = Enumerable.Range(0, 1 + ExtraRecords)
                .Select(_ => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?> { [StandardPurchaseOrder.PoNumber] = value })
                .ToList();
            return Task.FromResult<IReadOnlyList<IReadOnlyDictionary<string, object?>>>(records);
        }
    }

    private sealed class FakeConnectorService : IConnectorService
    {
        private readonly Dictionary<Guid, ConnectorDto> _byId = new();

        public void Add(ConnectorDto dto) => _byId[dto.Id] = dto;

        public Task<ConnectorDto> CreateAsync(ConnectorUpsertRequest request, CancellationToken cancellationToken = default)
            => throw new NotSupportedException();

        public Task<ConnectorDto?> UpdateAsync(Guid id, ConnectorUpsertRequest request, CancellationToken cancellationToken = default)
            => throw new NotSupportedException();

        public Task<IReadOnlyList<ConnectorDto>> ListAsync(ConnectorListRequest request, CancellationToken cancellationToken = default)
            => throw new NotSupportedException();

        public Task<ConnectorDto?> GetByIdAsync(Guid id, CancellationToken cancellationToken = default)
            => Task.FromResult(_byId.TryGetValue(id, out var dto) ? dto : null);
    }
}
