namespace SaaSApp.Repository.Application.Contracts;

public interface IRepositoryAiSummaryService
{
    Task<AiSummaryResult> GetOrGenerateAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        CancellationToken cancellationToken = default);
}

/// <param name="Usage">Tokens the summary agent used (only when <paramref name="WasGenerated"/>), for the credit charge.</param>
public sealed record AiSummaryResult(string Output, bool WasGenerated, AiTokenUsage? Usage = null);
