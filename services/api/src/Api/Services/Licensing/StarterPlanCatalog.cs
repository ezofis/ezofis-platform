using System.Globalization;
using Microsoft.Extensions.Options;
using Stripe;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>
/// The Starter plan as Stripe holds it. Amounts are in the smallest currency unit (cents).
/// The monthly and yearly Prices are per user: Checkout charges them with quantity = <see cref="Users"/>
/// (e.g. $21 × 10 = $210/month). The setup fee is one flat charge. Annual is null when no yearly price is set up.
/// </summary>
public sealed record StarterPlan(
    string Name,
    string Currency,
    long MonthlyPerUser,
    string MonthlyPriceId,
    long? AnnualPerUser,
    string? AnnualPriceId,
    long SetupFee,
    string SetupPriceId,
    int Users,
    int? Credits)
{
    /// <summary>What the workspace pays every month: per-user price × users.</summary>
    public long MonthlyAmount => MonthlyPerUser * Users;
    /// <summary>What the workspace pays every year: per-user yearly price × users.</summary>
    public long? AnnualAmount => AnnualPerUser * Users;
}

/// <summary>
/// Reads the Starter plan from Stripe by Price lookup key (Stripe:StarterMonthlyLookupKey, …), so a price change is an
/// edit in Stripe only: create the new Price there and move the lookup key to it. Cached for Stripe:PlanCacheSeconds.
/// The number of users (the Checkout quantity) and AI credits come from the monthly Price's Product metadata
/// ("users", "credits"): changing "users" from 10 to 12 makes Starter 12 × the per-user price.
/// </summary>
public sealed class StarterPlanCatalog(
    IOptions<StripeBillingOptions> options,
    TimeProvider clock,
    ILogger<StarterPlanCatalog> logger)
{
    private readonly StripeBillingOptions _o = options.Value;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private StarterPlan? _plan;
    private DateTimeOffset _loadedAt;

    /// <summary>The plan, from the cache or Stripe. Throws <see cref="StripeBillingException"/> when it cannot be read.</summary>
    public async Task<StarterPlan> GetAsync(CancellationToken ct)
    {
        if (Fresh() is { } cached) return cached;
        await _gate.WaitAsync(ct);
        try
        {
            if (Fresh() is { } again) return again;
            _plan = await LoadAsync(ct);
            _loadedAt = clock.GetUtcNow();
            return _plan;
        }
        finally { _gate.Release(); }
    }

    /// <summary>Like <see cref="GetAsync"/>, but null when Stripe is not set up or the plan cannot be read.</summary>
    public async Task<StarterPlan?> TryGetAsync(CancellationToken ct)
    {
        if (!_o.IsConfigured) return null;
        try { return await GetAsync(ct); }
        catch (StripeBillingException) { return null; }
    }

    private StarterPlan? Fresh() =>
        _plan is { } p && clock.GetUtcNow() - _loadedAt < TimeSpan.FromSeconds(Math.Max(0, _o.PlanCacheSeconds)) ? p : null;

    private async Task<StarterPlan> LoadAsync(CancellationToken ct)
    {
        if (!_o.IsConfigured)
            throw new StripeBillingException("Online payment is not set up on this server yet.", 503);
        var monthlyKey = Required(_o.StarterMonthlyLookupKey, nameof(_o.StarterMonthlyLookupKey));
        var setupKey = Required(_o.StarterSetupLookupKey, nameof(_o.StarterSetupLookupKey));
        var annualKey = string.IsNullOrWhiteSpace(_o.StarterAnnualLookupKey) ? null : _o.StarterAnnualLookupKey.Trim();

        List<Price> prices;
        try
        {
            var list = await new PriceService(new StripeClient(_o.SecretKey)).ListAsync(new PriceListOptions
            {
                LookupKeys = annualKey is null ? [monthlyKey, setupKey] : [monthlyKey, setupKey, annualKey],
                Active = true,
                Expand = ["data.product"],
                Limit = 10,
            }, cancellationToken: ct);
            prices = list.Data;
        }
        catch (StripeException ex)
        {
            logger.LogError(ex, "Starter prices could not be read from Stripe.");
            throw new StripeBillingException("The Starter plan could not be loaded from Stripe. Try again in a minute.", 503);
        }

        var monthly = Find(prices, monthlyKey, recurring: "month")!;
        var setup = Find(prices, setupKey, recurring: null)!;
        var annual = annualKey is null ? null : Find(prices, annualKey, recurring: "year", optional: true);
        if (!string.Equals(monthly.Currency, setup.Currency, StringComparison.OrdinalIgnoreCase)
            || (annual is not null && !string.Equals(monthly.Currency, annual.Currency, StringComparison.OrdinalIgnoreCase)))
            throw Misconfigured("the Starter prices in Stripe use different currencies");

        var product = monthly.Product;
        var users = MetaInt(product, "users");
        if (users is null)
            logger.LogWarning("Stripe product {ProductId} has no \"users\" metadata; using {Users}.",
                monthly.ProductId, LicensePlanLimits.StarterUsers);

        var plan = new StarterPlan(
            Name: product?.Name ?? "Starter",
            Currency: monthly.Currency.ToUpperInvariant(),
            MonthlyPerUser: monthly.UnitAmount!.Value,
            MonthlyPriceId: monthly.Id,
            AnnualPerUser: annual?.UnitAmount,
            AnnualPriceId: annual?.Id,
            SetupFee: setup.UnitAmount!.Value,
            SetupPriceId: setup.Id,
            Users: users ?? LicensePlanLimits.StarterUsers,
            Credits: MetaInt(product, "credits"));
        logger.LogInformation("Starter plan loaded from Stripe: {PerUser} {Currency} per user/month × {Users} users, setup {Setup}.",
            plan.MonthlyPerUser, plan.Currency, plan.Users, plan.SetupFee);
        return plan;
    }

    private Price? Find(List<Price> prices, string lookupKey, string? recurring, bool optional = false)
    {
        var price = prices.FirstOrDefault(p => p.LookupKey == lookupKey);
        if (price is null)
        {
            if (optional)
            {
                logger.LogWarning("Stripe has no active price with lookup key {LookupKey}; yearly billing is off.", lookupKey);
                return null;
            }
            throw Misconfigured($"Stripe has no active price with lookup key \"{lookupKey}\"");
        }
        if (price.UnitAmount is null)
            throw Misconfigured($"the Stripe price \"{lookupKey}\" has no fixed amount");
        if (price.Recurring?.Interval != recurring)
            throw Misconfigured(recurring is null
                ? $"the Stripe price \"{lookupKey}\" must be one-time"
                : $"the Stripe price \"{lookupKey}\" must recur every {recurring}");
        return price;
    }

    private static int? MetaInt(Product? product, string key) =>
        product?.Metadata?.GetValueOrDefault(key) is { } v
        && int.TryParse(v, NumberStyles.Integer, CultureInfo.InvariantCulture, out var n) && n > 0 ? n : null;

    private string Required(string? value, string name) =>
        string.IsNullOrWhiteSpace(value) ? throw Misconfigured($"Stripe:{name} is not set") : value.Trim();

    private StripeBillingException Misconfigured(string why)
    {
        logger.LogError("Starter plan is not set up correctly: {Why}.", why);
        return new StripeBillingException("The Starter plan is not set up for online payment yet.", 503);
    }
}
