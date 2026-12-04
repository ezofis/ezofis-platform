using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SaaSApp.Api.Helpers;

/// <summary>
/// Reads an optional date: an empty or blank string means "not set" (null) instead of a 400 error.
/// The web form sends "" for a date field the user left empty.
/// </summary>
public sealed class OptionalDateTimeJsonConverter : JsonConverter<DateTime?>
{
    public override DateTime? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        if (reader.TokenType == JsonTokenType.Null)
            return null;

        if (reader.TokenType != JsonTokenType.String)
            throw new JsonException("Expected a date string.");

        if (reader.TryGetDateTime(out var exact))
            return exact;

        var text = reader.GetString();
        if (string.IsNullOrWhiteSpace(text))
            return null;

        if (DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var parsed))
            return parsed;

        throw new JsonException($"'{text}' is not a valid date.");
    }

    public override void Write(Utf8JsonWriter writer, DateTime? value, JsonSerializerOptions options)
    {
        if (value is { } date)
            writer.WriteStringValue(date);
        else
            writer.WriteNullValue();
    }
}
