using System.Net.Mail;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>
/// Who EZOFIS sales should contact about an upgrade request: organisation name, phone and email, as the admin typed
/// them on the Upgrade page. Stored on the request's key (la_license_keys.request_contact), outside the signed payload.
/// </summary>
public sealed partial record UpgradeContact(string OrgName, string Phone, string Email)
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    /// <summary>Trims the fields; returns the first problem as a message for the admin, or null when all is fine.</summary>
    public static (UpgradeContact? Contact, string? Error) Create(string? orgName, string? phone, string? email)
    {
        var org = (orgName ?? "").Trim();
        var tel = (phone ?? "").Trim();
        var mail = (email ?? "").Trim();
        if (org.Length == 0) return (null, "Enter your organisation name.");
        if (org.Length > 200) return (null, "The organisation name is too long.");
        if (!PhonePattern().IsMatch(tel) || tel.Count(char.IsDigit) < 6)
            return (null, "Enter a valid phone number, with the country code.");
        if (mail.Length > 256 || !MailAddress.TryCreate(mail, out var parsed) || parsed.Address != mail || !mail.Contains('.'))
            return (null, "Enter a valid email address.");
        return (new UpgradeContact(org, tel, mail), null);
    }

    public string ToJson() => JsonSerializer.Serialize(this, JsonOptions);

    public static UpgradeContact? FromJson(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try { return JsonSerializer.Deserialize<UpgradeContact>(json, JsonOptions); }
        catch (JsonException) { return null; }
    }

    [GeneratedRegex(@"^\+?[0-9(][0-9 ()\-.]{4,30}$")]
    private static partial Regex PhonePattern();
}
