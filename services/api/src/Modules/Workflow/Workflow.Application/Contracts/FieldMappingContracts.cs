using System.Text.Json;
using System.Text.Json.Serialization;

namespace SaaSApp.Workflow.Application.Contracts;

public sealed class FieldMappingRequest
{
    [JsonPropertyName("excelSheets")]
    public List<FieldMappingExcelSheet> ExcelSheets { get; set; } = [];

    [JsonPropertyName("headerFields")]
    public List<FieldMappingFormField> HeaderFields { get; set; } = [];

    [JsonPropertyName("lineItemFields")]
    public List<FieldMappingFormField> LineItemFields { get; set; } = [];
}

public sealed class FieldMappingExcelSheet
{
    [JsonPropertyName("sheetName")]
    public string SheetName { get; set; } = string.Empty;

    [JsonPropertyName("columns")]
    public List<string> Columns { get; set; } = [];
}

public sealed class FieldMappingFormField
{
    [JsonPropertyName("name")]
    public string Name { get; set; } = string.Empty;

    [JsonPropertyName("dataType")]
    public string DataType { get; set; } = string.Empty;
}

public interface IFieldMappingService
{
    /// <summary>Map source columns to form fields with the agents <c>field_map</c> intent; returns its <c>field_map_result</c>.</summary>
    Task<JsonElement> MapFieldsAsync(FieldMappingRequest request, CancellationToken cancellationToken = default);
}
