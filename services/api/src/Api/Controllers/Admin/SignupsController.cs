using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog.Persistence;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers.Admin;

/// <summary>
/// Who signed up (tenants created in the catalog) in a date range. EZOFIS staff only.
/// GET api/admin/signups?range=today|yesterday|this_week|last_week|this_month|last_month|last_7_days|last_30_days
/// or GET api/admin/signups?from=2026-11-01&amp;to=2026-11-20 (inclusive dates). Optional timezone (IANA/Windows id, default UTC).
/// </summary>
[ApiController]
[Route("api/admin/[controller]")]
[Authorize(Policy = AuthorizationPolicies.PlatformStaff)]
public sealed class SignupsController : ControllerBase
{
    private readonly IDbContextFactory<CatalogDbContext> _catalogFactory;

    public SignupsController(IDbContextFactory<CatalogDbContext> catalogFactory) => _catalogFactory = catalogFactory;

    [HttpGet]
    [ProducesResponseType(typeof(SignupsReport), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Get(
        [FromQuery] string? range = "today",
        [FromQuery] DateOnly? from = null,
        [FromQuery] DateOnly? to = null,
        [FromQuery] string? timezone = null,
        CancellationToken cancellationToken = default)
    {
        TimeZoneInfo tz;
        try { tz = string.IsNullOrWhiteSpace(timezone) ? TimeZoneInfo.Utc : TimeZoneInfo.FindSystemTimeZoneById(timezone.Trim()); }
        catch (TimeZoneNotFoundException) { return BadRequest(new { error = $"Unknown timezone '{timezone}'." }); }

        var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, tz));
        DateOnly start, endExclusive;
        string label;

        if (from.HasValue || to.HasValue)
        {
            start = from ?? to!.Value;
            endExclusive = (to ?? today).AddDays(1);
            if (endExclusive <= start) return BadRequest(new { error = "'to' must be on or after 'from'." });
            label = "custom";
        }
        else
        {
            label = (range ?? "today").Trim().ToLowerInvariant();
            var weekStart = today.AddDays(-(((int)today.DayOfWeek + 6) % 7)); // Monday
            var monthStart = new DateOnly(today.Year, today.Month, 1);
            (start, endExclusive) = label switch
            {
                "today" => (today, today.AddDays(1)),
                "yesterday" => (today.AddDays(-1), today),
                "this_week" => (weekStart, today.AddDays(1)),
                "last_week" => (weekStart.AddDays(-7), weekStart),
                "this_month" => (monthStart, today.AddDays(1)),
                "last_month" => (monthStart.AddMonths(-1), monthStart),
                "last_7_days" => (today.AddDays(-6), today.AddDays(1)),
                "last_30_days" => (today.AddDays(-29), today.AddDays(1)),
                _ => (default, default)
            };
            if (start == default)
                return BadRequest(new { error = "range must be today, yesterday, this_week, last_week, this_month, last_month, last_7_days or last_30_days (or pass from/to)." });
        }

        var startUtc = TimeZoneInfo.ConvertTimeToUtc(start.ToDateTime(TimeOnly.MinValue), tz);
        var endUtc = TimeZoneInfo.ConvertTimeToUtc(endExclusive.ToDateTime(TimeOnly.MinValue), tz);
        startUtc = DateTime.SpecifyKind(startUtc, DateTimeKind.Utc);
        endUtc = DateTime.SpecifyKind(endUtc, DateTimeKind.Utc);

        await using var catalog = await _catalogFactory.CreateDbContextAsync(cancellationToken);
        var items = await catalog.Tenants.AsNoTracking()
            .Where(t => t.CreatedAtUtc >= startUtc && t.CreatedAtUtc < endUtc)
            .OrderByDescending(t => t.CreatedAtUtc)
            .Select(t => new SignupItem(t.Id, t.Name, t.Email, t.OwnerFirstName, t.OwnerLastName, t.CreatedAtUtc, t.SignupSource, t.Platform, t.AppVersion, t.LoginType, t.IsActive, t.SubscriptionStatus, t.TrialEndsAtUtc, t.UpgradedAtUtc))
            .ToListAsync(cancellationToken);

        var perDay = items
            .GroupBy(i => DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(i.CreatedAtUtc, DateTimeKind.Utc), tz)))
            .OrderBy(g => g.Key)
            .Select(g => new SignupDayCount(g.Key, g.Count()))
            .ToList();

        return Ok(new SignupsReport(label, start, endExclusive.AddDays(-1), tz.Id, items.Count, perDay, items));
    }
}

public record SignupItem(Guid TenantId, string Name, string? Email, string? FirstName, string? LastName, DateTime CreatedAtUtc, string? SignupSource, string? Platform, string? AppVersion, string? LoginType, bool IsActive, string SubscriptionStatus, DateTime? TrialEndsAtUtc, DateTime? UpgradedAtUtc);
public record SignupDayCount(DateOnly Date, int Count);
public record SignupsReport(string Range, DateOnly From, DateOnly To, string Timezone, int Total, IReadOnlyList<SignupDayCount> PerDay, IReadOnlyList<SignupItem> Signups);
