namespace SaaSApp.Repository.Infrastructure.Options;

/// <summary>
/// Folder retention daily sweep (<c>Retention</c> section; env vars <c>Retention__Enabled</c> etc.).
/// Off and in practice mode by default: nothing runs unless <see cref="Enabled"/> is set, and nothing changes
/// unless <see cref="DryRun"/> is also turned off. Removing files for good needs <see cref="PurgeEnabled"/> as well.
/// Unlike <c>WorkflowSla:Enabled</c>, the default is OFF.
/// </summary>
public sealed class RetentionOptions
{
    public const string SectionName = "Retention";

    /// <summary>Registers the background sweep in this API process. Default false.</summary>
    public bool Enabled { get; set; }

    /// <summary>Practice mode: report what would happen (history rows marked dry run), change nothing. Default true.</summary>
    public bool DryRun { get; set; } = true;

    /// <summary>Seconds between timer ticks (minimum 60). The sweep itself runs once per tenant per UTC day.</summary>
    public int IntervalSeconds { get; set; } = 3600;

    /// <summary>The daily sweep may start once the UTC hour is at least this (0–23). Default 2 (early morning).</summary>
    public int RunHourUtc { get; set; } = 2;

    /// <summary>Documents matched per folder per query.</summary>
    public int BatchSize { get; set; } = 500;

    /// <summary>Upper bound of documents handled per tenant per day; the rest wait for the next day.</summary>
    public int MaxItemsPerTenantPerRun { get; set; } = 5000;

    /// <summary>Days a soft-deleted document stays in the bin before the purge may remove it.</summary>
    public int TrashDays { get; set; } = 30;

    /// <summary>Allows the purge (file + record removed for good). Separate switch; default false.</summary>
    public bool PurgeEnabled { get; set; }

    /// <summary>
    /// Only these tenant ids are swept. Empty = every active tenant, which is refused in Development so a laptop
    /// can never sweep shared tenant databases by accident.
    /// </summary>
    public string[] TenantAllowList { get; set; } = [];

    /// <summary>Enables <c>POST /api/retention/run</c> for admins (nonprod checks). Default false.</summary>
    public bool AllowManualRun { get; set; }

    /// <summary>A run left 'running' longer than this (a crashed instance) may be taken over.</summary>
    public int StaleRunHours { get; set; } = 6;
}
