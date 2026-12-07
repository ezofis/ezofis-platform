using MediatR;
using SaaSApp.Billing.Application.Contracts;
using SaaSApp.Billing.Application.Credits.Commands.UpdateCredit;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Api.Services;

/// <summary>
/// Charges through the same ledger as <c>POST /api/billing/credits/update</c>: 1 credit per 2,000 tokens the AI used
/// (<see cref="ActivityCreditTypes.CreditsForTokens"/>), with the tokens saved on the ledger row. Failures are logged
/// and reported as <c>false</c>, never thrown, so the action that earned the charge still succeeds.
/// </summary>
public sealed class ActivityCreditCharger : IActivityCreditCharger
{
    private readonly IMediator _mediator;
    private readonly ILogger<ActivityCreditCharger> _logger;

    public ActivityCreditCharger(IMediator mediator, ILogger<ActivityCreditCharger> logger)
    {
        _mediator = mediator;
        _logger = logger;
    }

    public async Task<bool> TryConsumeAsync(
        Guid tenantId,
        Guid? userId,
        string activityType,
        string subActivity,
        string remarks,
        AiTokenUsage? usage,
        string? identify = null,
        CancellationToken cancellationToken = default)
    {
        var credit = ActivityCreditTypes.CreditsForTokens(usage);
        try
        {
            var result = await _mediator.Send(
                new UpdateCreditCommand(
                    tenantId,
                    userId,
                    new CreditUpdateRequest(
                        activityType,
                        subActivity,
                        identify ?? "repository.items",
                        0,
                        remarks,
                        credit,
                        InputTokens: usage?.InputTokens,
                        OutputTokens: usage?.OutputTokens,
                        TotalTokens: usage?.Tokens)),
                cancellationToken);
            if (result.Status != CreditUpdateStatus.Success)
            {
                _logger.LogWarning(
                    "{ActivityType} credit not consumed for tenant {TenantId}: {Status} {Message}",
                    activityType,
                    tenantId,
                    result.Status,
                    result.Message);
            }

            return result.Status == CreditUpdateStatus.Success;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "{ActivityType} credit could not be consumed for tenant {TenantId}", activityType, tenantId);
            return false;
        }
    }
}
