namespace SaaSApp.Billing.Application.Contracts;

public interface ICreditService
{
    Task<CreditUpdateResult> UpdateCreditAsync(
        Guid tenantId,
        Guid? userId,
        CreditUpdateRequest request,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Credits left this month in the allocation a general charge would use (the same row
    /// <see cref="UpdateCreditAsync"/> picks). Null when the tenant has no allocation row for the month.
    /// </summary>
    Task<int?> GetAvailableCreditAsync(Guid tenantId, CancellationToken cancellationToken = default);

    Task<CreditMasterDto?> GetCreditMasterAsync(
        Guid tenantId,
        int? allocationMonth = null,
        int? allocationYear = null,
        string? creditType = null,
        CancellationToken cancellationToken = default);

    /// <summary>All creditMaster rows for a year with calculated monthlyBalance (IST year when omitted).</summary>
    Task<IReadOnlyList<CreditMonthlyBalanceDto>> GetCreditMonthlyBalancesAsync(
        Guid tenantId,
        int? year = null,
        string? creditType = null,
        CancellationToken cancellationToken = default);

    Task<CreditUsageResult> GetCreditUsageAsync(
        Guid tenantId,
        CreditUsagePeriod period,
        CancellationToken cancellationToken = default);

    Task<CreditUsageDashboardResult> GetCreditUsageDashboardAsync(
        Guid tenantId,
        CreditUsageReportRequest request,
        CancellationToken cancellationToken = default);
}
