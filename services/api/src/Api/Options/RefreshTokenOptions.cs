namespace SaaSApp.Api.Options;

/// <summary>
/// Refresh tokens for mobile sign-ins (<c>loggedFrom: "MOBILE"</c>), so the EZOFIS mobile app can stay signed in
/// longer than one access token without asking for the password again. Off until <see cref="Enabled"/> is true:
/// then sign-in responses and the endpoints stay exactly as before (the refresh endpoints return 404).
/// Env vars: <c>EzofisAuth__RefreshTokens__Enabled</c>, <c>…__SlidingDays</c>, <c>…__AbsoluteDays</c>.
/// </summary>
public sealed class RefreshTokenOptions
{
    public const string SectionName = "EzofisAuth:RefreshTokens";

    public bool Enabled { get; set; }

    /// <summary>Each refresh keeps the user signed in for this many more days.</summary>
    public int SlidingDays { get; set; } = 30;

    /// <summary>Hard limit from the first sign-in; after this a full sign-in is needed.</summary>
    public int AbsoluteDays { get; set; } = 90;

    /// <summary>
    /// A token presented again within this many seconds of being rotated is treated as a duplicate request from the
    /// same app (a retry), not as theft: the call fails but the chain is not revoked.
    /// </summary>
    public int ReuseGraceSeconds { get; set; } = 30;
}
