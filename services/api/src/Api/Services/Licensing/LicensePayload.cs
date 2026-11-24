using System.Text.Json;
using System.Text.Json.Serialization;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>
/// Signed body of an EZOFIS V6 license key (spec section 4.2). The same payload is carried by
/// the activation code (looked up online) and the .lic file. Unknown fields are ignored so newer
/// keys still verify on older builds.
/// </summary>
public sealed record LicensePayload
{
    [JsonPropertyName("key_id")] public string KeyId { get; init; } = null!;
    [JsonPropertyName("type")] public string Type { get; init; } = null!;
    [JsonPropertyName("product")] public string Product { get; init; } = LicenseFormat.Product;
    [JsonPropertyName("major_version")] public int MajorVersion { get; init; } = LicenseFormat.MajorVersion;
    [JsonPropertyName("customer_id")] public string CustomerId { get; init; } = null!;
    [JsonPropertyName("entity_id")] public string EntityId { get; init; } = null!;
    [JsonPropertyName("binding")] public LicenseBinding Binding { get; init; } = null!;
    [JsonPropertyName("plan")] public string? Plan { get; init; }
    /// <summary>PLAN_ACTIVATION / UPGRADE / RENEWAL: total named users. ADDON_USERS: users added.</summary>
    [JsonPropertyName("users")] public int? Users { get; init; }
    [JsonPropertyName("credits")] public LicenseCredits? Credits { get; init; }
    [JsonPropertyName("features")] public IReadOnlyList<LicenseFeatureQty> Features { get; init; } = [];
    [JsonPropertyName("term")] public LicenseTerm? Term { get; init; }
    [JsonPropertyName("grace_days")] public int GraceDays { get; init; } = 15;
    [JsonPropertyName("order_ref")] public string? OrderRef { get; init; }
    /// <summary>Last day the key can be applied (activation window).</summary>
    [JsonPropertyName("activate_by")] public DateOnly? ActivateBy { get; init; }
    [JsonPropertyName("issued_at")] public DateTime IssuedAt { get; init; }
    [JsonPropertyName("issued_by")] public string IssuedBy { get; init; } = null!;
    [JsonPropertyName("approved_by")] public string? ApprovedBy { get; init; }
}

public sealed record LicenseBinding
{
    /// <summary>CLOUD or ONPREM.</summary>
    [JsonPropertyName("mode")] public string Mode { get; init; } = "CLOUD";
    [JsonPropertyName("tenant_id")] public Guid? TenantId { get; init; }
    [JsonPropertyName("installation_id")] public string? InstallationId { get; init; }
    [JsonPropertyName("fingerprint_hash")] public string? FingerprintHash { get; init; }
}

public sealed record LicenseCredits
{
    /// <summary>Credits per cycle; null with FAIR_USAGE.</summary>
    [JsonPropertyName("amount")] public int? Amount { get; init; }
    /// <summary>METERED or FAIR_USAGE.</summary>
    [JsonPropertyName("mode")] public string Mode { get; init; } = "METERED";
    /// <summary>ONE_OFF, MONTHLY or YEARLY.</summary>
    [JsonPropertyName("cycle")] public string Cycle { get; init; } = "YEARLY";
    [JsonPropertyName("expires")] public DateOnly? Expires { get; init; }
}

public sealed record LicenseFeatureQty
{
    [JsonPropertyName("code")] public string Code { get; init; } = null!;
    [JsonPropertyName("qty")] public int Qty { get; init; } = 1;
}

public sealed record LicenseTerm
{
    [JsonPropertyName("start")] public DateOnly Start { get; init; }
    [JsonPropertyName("end")] public DateOnly End { get; init; }
    [JsonPropertyName("coterm")] public bool Coterm { get; init; }
}

public static class LicenseFormat
{
    public const string Product = "EZOFIS";
    public const int MajorVersion = 6;
    public const string TokenType = "EZLIC";
    public const string Algorithm = "EdDSA";

    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };
}
