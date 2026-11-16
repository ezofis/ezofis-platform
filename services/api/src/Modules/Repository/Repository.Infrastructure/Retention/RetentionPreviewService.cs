using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>
/// "What would the next run do?" for one folder. Read-only: changes no document, approval or history.
/// Uses <see cref="RetentionEvaluator"/>, the same code the daily sweep runs.
/// </summary>
public sealed class RetentionPreviewService : IRetentionPreviewService
{
    /// <summary>Stands in for the id of a policy that is not saved yet.</summary>
    internal static readonly Guid DraftPolicyId = Guid.Empty;

    private readonly Func<Guid, Guid, CancellationToken, Task<RepositoryDetailDto?>> _loadRepository;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly TimeProvider _clock;

    public RetentionPreviewService(IStaticRepositoryProvisioner provisioner, ITenantConnectionProvider connectionProvider, TimeProvider clock)
        : this(provisioner.GetRepositoryAsync, connectionProvider, clock)
    {
    }

    internal RetentionPreviewService(
        Func<Guid, Guid, CancellationToken, Task<RepositoryDetailDto?>> loadRepository,
        ITenantConnectionProvider connectionProvider,
        TimeProvider clock)
    {
        _loadRepository = loadRepository;
        _connectionProvider = connectionProvider;
        _clock = clock;
    }

    public async Task<RetentionPreviewResult> PreviewAsync(
        Guid repositoryId, Guid tenantId, RetentionPreviewRequest request, CancellationToken cancellationToken = default)
    {
        var repository = await _loadRepository(repositoryId, tenantId, cancellationToken)
            ?? throw new InvalidOperationException("Repository not found.");
        var today = DateOnly.FromDateTime(_clock.GetUtcNow().UtcDateTime);

        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await RetentionSchema.EnsureTablesAsync(connection, cancellationToken);

        var saved = await RetentionPolicyService.ListAsync(connection, null, repositoryId, tenantId, cancellationToken);
        var rules = saved.Where(p => p.IsEnabled).Select(RetentionRule.From).ToList();

        Guid? onlyPolicy = null;
        if (request.Policy != null)
        {
            var draft = RetentionPolicyValidator.Validate(request.Policy, repository);
            var draftId = request.PolicyId ?? DraftPolicyId;
            var draftRule = new RetentionRule(draftId, draft.Name, draft.TriggerSource, draft.DurationValue, draft.DurationUnit,
                draft.Action, draft.MatchType, draft.Conditions ?? Array.Empty<RetentionConditionDto>(), draft.RequireApproval);

            // Put the draft where it will run: in place of the policy being edited, else at the bottom.
            rules = saved
                .Where(p => p.IsEnabled || p.Id == request.PolicyId)
                .Select(p => p.Id == request.PolicyId ? draftRule : RetentionRule.From(p))
                .ToList();
            if (request.PolicyId == null || saved.All(p => p.Id != request.PolicyId))
                rules.Add(draftRule);
            onlyPolicy = draftId;
        }
        else if (request.PolicyId is { } policyId)
        {
            if (saved.All(p => p.Id != policyId))
                throw new InvalidOperationException("Retention policy not found.");
            onlyPolicy = policyId;
        }

        var limit = Math.Clamp(request.Limit, 1, RetentionSqlBuilder.MaxLimit);
        int? onlyIndex = null;
        if (onlyPolicy is { } only)
        {
            // Rules below the one asked about cannot change what it claims, so stop there.
            var position = rules.FindIndex(r => r.PolicyId == only);
            if (position < 0)
                return new RetentionPreviewResult(today, 0, Array.Empty<RetentionPreviewRow>(),
                    new[] { "This policy is turned off, so the next run would not use it." });
            rules = rules.Take(position + 1).ToList();
            onlyIndex = position;
        }

        var evaluation = await RetentionEvaluator.EvaluateAsync(
            connection, tenantId, repository, rules, today, limit, onlyRuleIndex: onlyIndex, cancellationToken: cancellationToken);

        var rows = evaluation.Matches.Select(m => new RetentionPreviewRow(
            m.ItemId, m.FileName, m.Rule.PolicyId, m.Rule.Name, m.Rule.Action,
            RetentionEvaluator.OutcomeOf(m), m.TriggerDate, m.AgeDays)).ToList();
        return new RetentionPreviewResult(today, evaluation.Total, rows, evaluation.Warnings);
    }
}
