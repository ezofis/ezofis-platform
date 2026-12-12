using System.Reflection;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Services.Files;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Api.Tests;

/// <summary>The upload target data_table_import: what it hands to the table service, and what it refuses.</summary>
public sealed class DataTableImportTargetTests
{
    private static readonly Guid Tenant = Guid.NewGuid();
    private static readonly Guid TableId = Guid.NewGuid();
    private static readonly FilesCaller Caller = new(Tenant, "conn", Guid.NewGuid(), null, false, null);

    private static DataTableDto Table() => new(
        TableId, "Prices", null,
        [new("code", "Code", "TEXT", true), new("amount", "Amount", "NUMBER", false), new("note", "Note", "TEXT", false)],
        new DataTableSourceDto(DataTableSourceTypes.Manual, null, null, null, null, 0), [], 0, null, null,
        DateTime.UtcNow, null, null, DateTime.UtcNow, null, new DataTablePermissionsDto(true, true, true, true, true));

    public class FakeTables : DispatchProxy
    {
        public string[] Headings { get; set; } = ["code", "AMOUNT", "Other"];
        public Exception? Fail { get; set; }
        public List<DataTableFieldMapDto>? Mapping { get; private set; }
        public string? Mode { get; private set; }
        public string? Sheet { get; private set; }
        public int ImportedBytes { get; private set; }

        protected override object? Invoke(MethodInfo? method, object?[]? args)
        {
            switch (method!.Name)
            {
                case nameof(IDataTableService.GetAsync):
                    return Task.FromResult<DataTableDto?>(Table());
                case nameof(IDataTableService.PreviewFileAsync):
                    ((Stream)args![0]!).Dispose(); // the real reader closes the stream it is given
                    return Task.FromResult(new DataTableSourcePreviewDto(Headings.Select(h => new DataTableSourceFieldDto(h, "TEXT", null)).ToList(), 3));
                case nameof(IDataTableService.ImportFileAsync):
                    if (Fail is not null)
                        return Task.FromException<DataTableImportResultDto?>(Fail);
                    ImportedBytes = (int)((Stream)args![3]!).Length;
                    Sheet = (string?)args[5];
                    Mapping = ((IReadOnlyList<DataTableFieldMapDto>)args[6]!).ToList();
                    Mode = (string?)args[7];
                    return Task.FromResult<DataTableImportResultDto?>(new DataTableImportResultDto(3, 1, Mode!, false));
                default:
                    throw new NotSupportedException(method.Name);
            }
        }
    }

    private static (UploadTargetFinisher Finisher, FakeTables Tables) Make()
    {
        var tables = DispatchProxy.Create<IDataTableService, FakeTables>();
        var services = new ServiceCollection().AddSingleton(tables).BuildServiceProvider();
        return (new UploadTargetFinisher(services, NullLogger<UploadTargetFinisher>.Instance), (FakeTables)(object)tables);
    }

    private static UploadedFile File() =>
        new(Guid.NewGuid(), "prices.csv", "text/csv", 12, new MemoryStream("code,amount\nA,1\n"u8.ToArray()));

    private static JsonElement Target(object value) => JsonSerializer.SerializeToElement(value);

    [Fact]
    public async Task Headings_are_matched_to_columns_by_name_and_rows_are_added_by_default()
    {
        var (finisher, tables) = Make();
        var result = await finisher.FinishAsync(Caller, "data_table_import", Target(new { kind = "data_table_import", table_id = TableId }), File(), default);

        Assert.Null(result.Refusal);
        Assert.Equal([("code", "code"), ("amount", "AMOUNT")], tables.Mapping!.Select(m => (m.ColumnKey, m.SourceField)));
        Assert.Equal("APPEND", tables.Mode);
        Assert.Equal(3, result.Body!["imported"]);
        Assert.Equal(1, result.Body["skipped"]);
        Assert.True(tables.ImportedBytes > 0);
    }

    [Fact]
    public async Task A_given_mapping_and_mode_are_used_as_they_are()
    {
        var (finisher, tables) = Make();
        var target = Target(new
        {
            kind = "data_table_import", table_id = TableId, mode = "replace", sheet_name = "Sheet2",
            mapping = new[] { new { column_key = "note", source_field = "Other" } },
        });
        var result = await finisher.FinishAsync(Caller, "data_table_import", target, File(), default);

        Assert.Null(result.Refusal);
        Assert.Equal([("note", "Other")], tables.Mapping!.Select(m => (m.ColumnKey, m.SourceField)));
        Assert.Equal(("REPLACE", "Sheet2"), (tables.Mode, tables.Sheet));
    }

    [Fact]
    public async Task A_file_with_no_matching_heading_is_refused_and_names_its_headings()
    {
        var (finisher, tables) = Make();
        tables.Headings = ["Item", "Cost"];
        var result = await finisher.FinishAsync(Caller, "data_table_import", Target(new { kind = "data_table_import", table_id = TableId }), File(), default);

        Assert.Equal(422, result.Refusal!.Status);
        Assert.Contains("Item, Cost", System.Text.Json.JsonSerializer.Serialize(result.Refusal.Body));
        Assert.Null(tables.Mapping);
    }

    [Fact]
    public async Task The_table_id_is_needed_and_a_refusal_of_the_table_is_passed_on()
    {
        var (finisher, tables) = Make();
        var missing = await finisher.FinishAsync(Caller, "data_table_import", Target(new { kind = "data_table_import" }), File(), default);
        Assert.Equal(422, missing.Refusal!.Status);

        tables.Fail = new DataTableForbiddenException("You don't have permission to add rows to this table.");
        var forbidden = await finisher.FinishAsync(Caller, "data_table_import", Target(new { kind = "data_table_import", table_id = TableId }), File(), default);
        Assert.Equal(403, forbidden.Refusal!.Status);

        tables.Fail = new ArgumentException("This table is already loading rows.");
        var busy = await finisher.FinishAsync(Caller, "data_table_import", Target(new { kind = "data_table_import", table_id = TableId }), File(), default);
        Assert.Equal(422, busy.Refusal!.Status);
    }
}
