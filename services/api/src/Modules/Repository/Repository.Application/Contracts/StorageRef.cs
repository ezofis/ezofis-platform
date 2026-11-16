namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// Where a repository file lives: the storage provider code (EZOFIS, GCP, ONEDRIVE, GOOGLE_DRIVE, ...)
/// plus, when known, the storage binding row (<c>repository."StorageProviders"."Id"</c>) that says which
/// account / bucket / drive. EZOFIS blob needs only the code; cloud providers need the binding.
/// </summary>
public readonly record struct StorageRef(string Code, Guid? BindingId = null)
{
    public const string EzofisCode = "EZOFIS";

    /// <summary>The built-in EZOFIS storage (tenant blob container, or local disk in dev).</summary>
    public static StorageRef Ezofis { get; } = new(EzofisCode);

    /// <summary>Builds a reference from a stored provider code; a blank code means EZOFIS (existing rows).</summary>
    public static StorageRef From(string? code, Guid? bindingId = null) =>
        new(NormalizeCode(code), bindingId is { } id && id != Guid.Empty ? id : null);

    public bool IsEzofis => string.Equals(NormalizeCode(Code), EzofisCode, StringComparison.Ordinal);

    /// <summary>Upper-case provider code; ONE_DRIVE / OneDrive become ONEDRIVE; blank becomes EZOFIS.</summary>
    public static string NormalizeCode(string? code)
    {
        if (string.IsNullOrWhiteSpace(code))
            return EzofisCode;

        var upper = code.Trim().ToUpperInvariant();
        return upper switch
        {
            "ONE_DRIVE" or "ONE-DRIVE" => "ONEDRIVE",
            "GOOGLEDRIVE" or "GOOGLE-DRIVE" => "GOOGLE_DRIVE",
            _ => upper
        };
    }

    public override string ToString() =>
        BindingId is { } id ? $"{NormalizeCode(Code)}:{id:N}" : NormalizeCode(Code);
}
