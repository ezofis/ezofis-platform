using MediatR;
using Microsoft.Extensions.Logging;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Application.Workflows.Queries.GetMyInboxAllWorkflows;

public sealed class GetMyInboxAllWorkflowsQueryHandler
    : IRequestHandler<GetMyInboxAllWorkflowsQuery, GetMyInboxAllWorkflowsResult>
{
    // Workflows loaded at the same time. One load can hold two tenant connections at once (the list
    // and a form-data or insight lookup), and a request shares the tenant's pool of 5 (TenantConnectionPool)
    // with the page's other requests: two at a time stays within it, and is enough to stop admins
    // (who see every workflow) from waiting for each workflow's inbox one after another.
    private const int MaxParallelWorkflows = 2;

    private readonly IWorkflowRepository _repository;
    private readonly IWorkflowSecurityService _security;
    private readonly IWorkflowLegacyMailboxQueryService _mailboxQuery;
    private readonly ICurrentUserProvider _currentUserProvider;
    private readonly ILogger<GetMyInboxAllWorkflowsQueryHandler> _logger;

    public GetMyInboxAllWorkflowsQueryHandler(
        IWorkflowRepository repository,
        IWorkflowSecurityService security,
        IWorkflowLegacyMailboxQueryService mailboxQuery,
        ICurrentUserProvider currentUserProvider,
        ILogger<GetMyInboxAllWorkflowsQueryHandler> logger)
    {
        _repository = repository;
        _security = security;
        _mailboxQuery = mailboxQuery;
        _currentUserProvider = currentUserProvider;
        _logger = logger;
    }

    public async Task<GetMyInboxAllWorkflowsResult> Handle(
        GetMyInboxAllWorkflowsQuery request, CancellationToken cancellationToken)
    {
        var userId = _currentUserProvider.GetUserId()
            ?? throw new InvalidOperationException("User context is required.");

        var workflows = await _repository.ListAsync(cancellationToken);
        workflows = workflows.Where(w => w.Status == WorkflowStatus.Active).ToList();

        if (!await _security.UserSeesAllWorkflowsAsync(userId, cancellationToken))
        {
            var allowed = await _security.GetAccessibleWorkflowIdsAsync(userId, cancellationToken);
            workflows = workflows.Where(w => allowed.Contains(w.Id)).ToList();
        }

        var pageSize = request.ItemsPerWorkflow <= 0 ? 20 : request.ItemsPerWorkflow;
        var today = DateTime.UtcNow.Date;

        // Same query the single-workflow GET /inbox endpoint uses -- this endpoint is purely
        // "run it once per accessible workflow and group the results," no new ticket logic.
        // The mailbox query opens its own connections, so a few workflows can load at once
        // (one after another took ~1-2.5 s for 11 workflows on dev).
        var results = new LegacyMailboxListResult?[workflows.Count];
        await Parallel.ForEachAsync(
            Enumerable.Range(0, workflows.Count),
            new ParallelOptions { MaxDegreeOfParallelism = MaxParallelWorkflows, CancellationToken = cancellationToken },
            async (index, ct) =>
            {
                var workflow = workflows[index];
                // One workflow's query failing (e.g. a table in an inconsistent state after a manual
                // data clear) must not take down the aggregated response for every other workflow.
                try
                {
                    results[index] = await _mailboxQuery.ListAsync(
                        new LegacyMailboxListRequest(
                            LegacyMailboxTableKind.Inbox,
                            workflow.Id,
                            InstanceId: null,
                            TransactionId: null,
                            userId,
                            PageNumber: 1,
                            PageSize: pageSize),
                        ct);
                }
                catch (Exception ex) when (!ct.IsCancellationRequested)
                {
                    _logger.LogError(ex, "Failed to load inbox for workflow {WorkflowId} ({WorkflowName}) while building all-workflows inbox.", workflow.Id, workflow.Name);
                }
            });

        var groups = new List<MyInboxWorkflowGroup>();
        for (var index = 0; index < workflows.Count; index++)
        {
            var workflow = workflows[index];
            var result = results[index];
            if (result is null || !result.TableExists || result.TotalCount == 0)
                continue;

            var items = result.Items
                .Select(i => i with { IsNewToday = (i.TransactionCreatedAt ?? i.CreatedAtUtc)?.Date == today })
                .ToList();
            var newToday = items.Count(i => i.IsNewToday == true);
            var earlier = items.Count - newToday;
            var latestActivity = items
                .Select(i => i.TransactionCreatedAt ?? i.CreatedAtUtc)
                .Where(d => d.HasValue)
                .Select(d => d!.Value)
                .DefaultIfEmpty()
                .Max();

            groups.Add(new MyInboxWorkflowGroup(
                workflow.Id,
                workflow.Name,
                result.TotalCount,
                newToday,
                earlier,
                latestActivity == default ? null : latestActivity,
                items));
        }

        // Most recently active workflow first -- not raw ticket count -- so a workflow with one
        // brand-new ticket surfaces above one with many stale ones.
        groups = groups
            .OrderByDescending(g => g.LatestActivityAtUtc ?? DateTime.MinValue)
            .ToList();

        return new GetMyInboxAllWorkflowsResult(groups, groups.Sum(g => g.TotalCount));
    }
}
