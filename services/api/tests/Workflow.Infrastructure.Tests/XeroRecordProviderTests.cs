using System.Net;
using System.Reflection;
using System.Text;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services.ConnectorAdapters;
using SaaSApp.Workflow.Infrastructure.Services.RecordSources;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class XeroRecordProviderTests
{
    private const string TenantId = "tenant-1";

    private const string PoJson = """
        {"PurchaseOrders":[{"PurchaseOrderNumber":"PO-0008","DateString":"2026-12-24T00:00:00","Status":"AUTHORISED",
          "CurrencyCode":"USD","Total":330.00,"DeliveryAddress":"23 Main Street, Central City","Reference":"",
          "Contact":{"ContactID":"c-58","Name":"Rose burg"},
          "LineItems":[{"Description":"Printer paper","Quantity":10.0,"UnitAmount":25.00,"LineAmount":250.00},
                       {"Description":"Ink cartridge","Quantity":2.0,"UnitAmount":40.00,"LineAmount":80.00,"ItemCode":"INK"}]}]}
        """;

    private const string ContactJson = """
        {"Contacts":[{"ContactID":"c-58","Name":"Rose burg","AccountNumber":"58","ContactStatus":"ACTIVE",
          "EmailAddress":"billing@example.com","DefaultCurrency":"USD",
          "Addresses":[{"AddressType":"STREET"},
                       {"AddressType":"POBOX","AddressLine1":"120 Sample Street","City":"Springfield","Region":"CA","PostalCode":"94301","Country":"United States"}],
          "Phones":[{"PhoneType":"DEFAULT"}]}]}
        """;

    [Fact]
    public async Task A_purchase_order_comes_back_with_standard_fields_and_its_contacts_code_and_address()
    {
        var http = new FakeHttp(req => req.RequestUri!.AbsolutePath switch
        {
            "/api.xro/2.0/PurchaseOrders/PO-0008" => (HttpStatusCode.OK, PoJson),
            "/api.xro/2.0/Contacts/c-58" => (HttpStatusCode.OK, ContactJson),
            _ => (HttpStatusCode.NotFound, ""),
        });
        var provider = new XeroRecordProvider(FakeOAuth.Create(), http);

        var records = await provider.LookupAsync(Guid.NewGuid(), ConnectorRecordEntities.PurchaseOrder, "PO Number", " PO-0008 ", 5);

        var po = Assert.Single(records);
        Assert.Equal("PO-0008", po[StandardPurchaseOrder.PoNumber]);
        Assert.Equal("Rose burg", po[StandardPurchaseOrder.Supplier]);
        Assert.Equal("58", po[StandardPurchaseOrder.VendorCode]);
        Assert.Equal("120 Sample Street, Springfield, CA, 94301, United States", po[StandardPurchaseOrder.SupplierAddress]);
        Assert.Equal("2026-12-24", po[StandardPurchaseOrder.PoDate]);
        Assert.Equal(330.00m, po[StandardPurchaseOrder.PoAmount]);
        Assert.Equal("AUTHORISED", po[StandardPurchaseOrder.PoStatus]);
        var lines = Assert.IsAssignableFrom<IReadOnlyList<IReadOnlyDictionary<string, object?>>>(po[StandardPurchaseOrder.Lines]);
        Assert.Equal(2, lines.Count);
        Assert.Equal("Ink cartridge", lines[1][StandardPurchaseOrder.Description]);
        Assert.Equal(2.0m, lines[1][StandardPurchaseOrder.Quantity]);
        Assert.Equal(40.00m, lines[1][StandardPurchaseOrder.UnitCost]);
        Assert.Equal("INK", lines[1][StandardPurchaseOrder.PartNumber]);
        Assert.Equal(2, lines[1][StandardPurchaseOrder.LineNo]);

        // Every call is a GET with the token and the organisation.
        Assert.All(http.Requests, r =>
        {
            Assert.Equal(HttpMethod.Get, r.Method);
            Assert.Equal("Bearer", r.Headers.Authorization?.Scheme);
            Assert.Equal(TenantId, Assert.Single(r.Headers.GetValues("xero-tenant-id")));
        });
    }

    [Fact]
    public async Task An_unknown_purchase_order_is_no_record()
    {
        var provider = new XeroRecordProvider(FakeOAuth.Create(), new FakeHttp(_ => (HttpStatusCode.NotFound, "")));

        var records = await provider.LookupAsync(Guid.NewGuid(), ConnectorRecordEntities.PurchaseOrder, "PO Number", "PO-9999", 5);

        Assert.Empty(records);
    }

    [Fact]
    public async Task A_vendor_by_code_searches_the_account_number_exactly()
    {
        var http = new FakeHttp(_ => (HttpStatusCode.OK, ContactJson));
        var provider = new XeroRecordProvider(FakeOAuth.Create(), http);

        var records = await provider.LookupAsync(Guid.NewGuid(), ConnectorRecordEntities.Vendor, "Vendor Code", "58", 5);

        var v = Assert.Single(records);
        Assert.Equal("Rose burg", v[StandardVendor.VendorName]);
        Assert.Equal("58", v[StandardVendor.VendorCode]);
        Assert.Equal("billing@example.com", v[StandardVendor.Email]);
        Assert.Equal("Active", v[StandardVendor.Status]);
        Assert.Null(v[StandardVendor.Phone]);
        Assert.Contains("where=AccountNumber%3D%3D%2258%22", Assert.Single(http.Requests).RequestUri!.Query);
    }

    [Fact]
    public async Task A_vendor_by_name_uses_search_and_puts_the_exact_name_first()
    {
        const string two = """
            {"Contacts":[{"Name":"Rose burg Supplies","ContactStatus":"ARCHIVED"},{"Name":"rose BURG","AccountNumber":"58"}]}
            """;
        var http = new FakeHttp(_ => (HttpStatusCode.OK, two));
        var provider = new XeroRecordProvider(FakeOAuth.Create(), http);

        var records = await provider.LookupAsync(Guid.NewGuid(), ConnectorRecordEntities.Vendor, "Vendor Name", "Rose burg", 5);

        Assert.Equal(["rose BURG", "Rose burg Supplies"], records.Select(r => (string?)r[StandardVendor.VendorName]));
        Assert.Equal("Inactive", records[1][StandardVendor.Status]);
        Assert.Contains("searchTerm=Rose%20burg", Assert.Single(http.Requests).RequestUri!.Query);
    }

    [Fact]
    public void A_vendor_code_with_quotes_cannot_break_the_filter()
    {
        var path = XeroRecordProvider.ContactsSearchPath("58\" OR Name!=\"", byCode: true);

        Assert.Equal("/Contacts?where=" + Uri.EscapeDataString("AccountNumber==\"58 OR Name!=\""), path);
    }

    [Fact]
    public async Task A_Xero_error_is_reported_without_its_body()
    {
        var provider = new XeroRecordProvider(FakeOAuth.Create(), new FakeHttp(_ => (HttpStatusCode.Unauthorized, "secret detail")));

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            provider.LookupAsync(Guid.NewGuid(), ConnectorRecordEntities.Vendor, "Vendor Code", "58", 5));

        Assert.Contains("401", ex.Message);
        Assert.DoesNotContain("secret detail", ex.Message);
    }

    [Fact]
    public void The_sign_in_keeps_the_first_organisation()
    {
        const string connections = """
            [{"tenantId":"practice-1","tenantType":"PRACTICEMANAGER"},{"tenantId":"org-1","tenantType":"ORGANISATION"}]
            """;

        Assert.Equal("org-1", XeroConnectorAdapter.FirstOrganisationTenantId(connections));
        Assert.Null(XeroConnectorAdapter.FirstOrganisationTenantId("[]"));
    }

    [Fact]
    public void The_token_answer_is_read_and_the_keys_go_as_basic_auth()
    {
        var token = XeroConnectorAdapter.ParseToken("""{"access_token":"a","refresh_token":"r","expires_in":1800}""");
        var basic = XeroConnectorAdapter.BasicAuth("id", "secret");

        Assert.Equal("a", token.AccessToken);
        Assert.Equal("r", token.RefreshToken);
        Assert.NotNull(token.ExpiresAtUtc);
        Assert.Equal("Basic", basic.Scheme);
        Assert.Equal("id:secret", Encoding.UTF8.GetString(Convert.FromBase64String(basic.Parameter!)));
    }

    [Fact]
    public void The_authorize_link_asks_for_the_configured_scopes()
    {
        var adapter = new XeroConnectorAdapter(new FakeHttp(_ => (HttpStatusCode.OK, "")));
        var config = new ConnectorProviderConfig("XERO", "id", "secret", "https://login.xero.com/identity/connect/authorize",
            "https://identity.xero.com/connect/token", "openid offline_access accounting.contacts.read", "https://example.com/cb", null);

        var url = adapter.BuildAuthorizeUrl(config, "s1");

        Assert.StartsWith("https://login.xero.com/identity/connect/authorize?", url);
        Assert.Contains("scope=openid%20offline_access%20accounting.contacts.read", url);
        Assert.Contains("state=s1", url);
        Assert.DoesNotContain("access_type", url);
    }

    private sealed class FakeHttp(Func<HttpRequestMessage, (HttpStatusCode Status, string Body)> answer)
        : HttpMessageHandler, IHttpClientFactory
    {
        public List<HttpRequestMessage> Requests { get; } = [];

        public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Requests.Add(request);
            var (status, body) = answer(request);
            return Task.FromResult(new HttpResponseMessage(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") });
        }
    }

    /// <summary>An <see cref="IConnectorOAuthService"/> that only answers the token and the organisation.</summary>
    public class FakeOAuth : DispatchProxy
    {
        public static IConnectorOAuthService Create() => Create<IConnectorOAuthService, FakeOAuth>();

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) => targetMethod?.Name switch
        {
            nameof(IConnectorOAuthService.GetValidAccessTokenAsync) => Task.FromResult("token-1"),
            nameof(IConnectorOAuthService.GetExternalAccountIdAsync) => Task.FromResult<string?>(TenantId),
            _ => throw new NotSupportedException(targetMethod?.Name),
        };
    }
}
