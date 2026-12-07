namespace SaaSApp.Workflow.Application.Forms.Design;

/// <summary>The field types the design API can add, with the settings each accepts. Other types on existing forms are kept as they are.</summary>
public sealed record FormFieldType(string Type, string Title, IReadOnlyList<string> Settings, bool CanBeLookup = false, bool CanHaveFormula = false)
{
    private static readonly string[] Common = ["help", "width", "read_only", "hidden"];

    private static FormFieldType T(string type, string title, params string[] extra) => new(type, title, [.. Common, .. extra]);

    private static FormFieldType Choice(string type, string title) =>
        new(type, title, [.. Common, "default", "options", "lookup"], CanBeLookup: true);

    public static readonly IReadOnlyList<FormFieldType> All =
    [
        T("SHORT_TEXT", "Short text", "placeholder", "default", "pattern", "min", "max"),
        T("LONG_TEXT", "Long text", "placeholder", "default"),
        T("NUMBER", "Number", "placeholder", "default", "min", "max"),
        T("CURRENCY_AMOUNT", "Currency amount", "placeholder", "default", "min", "max"),
        T("DATE", "Date"),
        T("DATE_TIME", "Date and time"),
        T("TIME", "Time"),
        T("EMAIL", "Email address", "placeholder", "default"),
        T("PHONE_NUMBER", "Phone number", "placeholder"),
        T("URL", "Web address", "placeholder", "default"),
        Choice("SINGLE_SELECT", "Drop-down (one choice)"),
        Choice("MULTI_SELECT", "Drop-down (several choices)"),
        Choice("SINGLE_CHOICE", "Radio buttons"),
        Choice("MULTIPLE_CHOICE", "Check boxes"),
        T("YES_NO_TOGGLE", "Yes / No switch", "default"),
        T("FILE_UPLOAD", "File upload"),
        T("IMAGE_UPLOAD", "Image upload"),
        T("SIGNATURE", "Signature"),
        new("CALCULATED", "Calculated value", [.. Common, "formula"], CanHaveFormula: true),
        T("TABLE", "Table", "columns"),
        T("PARAGRAPH", "Paragraph (text on the form, holds no value)", "text"),
        T("DIVIDER", "Divider line"),
    ];

    public static readonly IReadOnlyList<string> ColumnTypes = ["SHORT_TEXT", "LONG_TEXT", "NUMBER", "DATE", "TIME", "SINGLE_SELECT"];

    /// <summary>Types that hold no value: no entry column, cannot be required.</summary>
    public static bool IsStatic(string? type) => type?.ToUpperInvariant() is "PARAGRAPH" or "DIVIDER" or "LABEL" or "HEADING";

    public static FormFieldType? Find(string? type) => All.FirstOrDefault(t => string.Equals(t.Type, type?.Trim(), StringComparison.OrdinalIgnoreCase));
}
