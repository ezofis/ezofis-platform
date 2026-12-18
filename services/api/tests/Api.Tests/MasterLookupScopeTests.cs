using System.Text.Json;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Forms;

namespace SaaSApp.Api.Tests;

/// <summary>What a person without rights on a table reads of it through a form.</summary>
public sealed class MasterLookupScopeTests
{
    private static readonly FormFieldLabel[] Fields =
    [
        new("po_number", "PO Number", "SHORT_TEXT", "po_number"),
        new("vendor", "Vendor", "SHORT_TEXT", "vendor"),
        new("portal_password", "Portal password", "SHORT_TEXT", "portal_password"),
    ];

    [Fact]
    public void Only_the_columns_forms_use_are_shown()
    {
        var scope = PortalMasterLookupScope.ForColumns(Fields, new HashSet<string>(["PO Number", "portal_password"], StringComparer.OrdinalIgnoreCase))!;

        Assert.True(scope.Allows("po_number"));
        Assert.False(scope.Allows("vendor"));
        Assert.False(scope.Allows("portal_password"));

        var json = JsonSerializer.SerializeToElement(new { panels = new[] { new { fields = Fields.Select(f => new { id = f.JsonId }) } } });
        var kept = scope.TrimFields(json)!.Value.GetProperty("panels")[0].GetProperty("fields").EnumerateArray().Select(f => f.GetProperty("id").GetString());
        Assert.Equal(["po_number"], kept);

        var row = Assert.Single(scope.Trim([new() { ["po_number"] = "PO-1", ["vendor"] = "Acme", ["item_id"] = 1 }]));
        Assert.Equal(["item_id", "po_number"], row.Keys.Order());
    }

    [Fact]
    public void Nothing_is_shown_when_no_form_reads_the_table() =>
        Assert.Null(PortalMasterLookupScope.ForColumns(Fields, new HashSet<string>()));
}
