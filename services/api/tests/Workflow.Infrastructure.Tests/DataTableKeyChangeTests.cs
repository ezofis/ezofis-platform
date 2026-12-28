using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Infrastructure.Services.Tables;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class DataTableKeyChangeTests
{
    private static DataTableColumnDto Column(string key, bool isKey, string type = "SHORT_TEXT") =>
        new(key, key, type, isKey, null, null, isKey);

    [Fact]
    public void Turning_Unique_on_is_a_change() =>
        Assert.True(DataTableService.KeysChanged([Column("code", false)], [Column("code", true)]));

    [Fact]
    public void Dropping_one_of_two_Unique_columns_is_a_change() =>
        Assert.True(DataTableService.KeysChanged(
            [Column("code", true), Column("site", true)], [Column("code", true), Column("site", false)]));

    [Fact]
    public void Editing_other_things_is_not_a_change() =>
        Assert.False(DataTableService.KeysChanged(
            [Column("code", true), Column("name", false)], [Column("name", false), Column("code", true)]));
}
