namespace SaaSApp.Users.Application.Users;

/// <summary>
/// What the user session says about the tenant's saved branding. It is small on purpose: the branding itself holds the logo
/// and favicon as images, so the app loads it by name only when <see cref="UpdatedAtUtc"/> differs from what it already has.
/// </summary>
public sealed record BrandingSummary(string BrandingName, string EncryptedBrandingName, DateTime UpdatedAtUtc);
