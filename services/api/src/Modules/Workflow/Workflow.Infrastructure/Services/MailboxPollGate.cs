using System.Collections.Concurrent;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// One check per mailbox at a time, for new-mail alerts (Gmail push, Outlook notifications). Providers often
/// send several alerts for one email; while a check runs, one more alert waits to check again after it (it
/// sees everything the others would) and the rest are dropped.
/// </summary>
internal static class MailboxPollGate
{
    private static readonly ConcurrentDictionary<Guid, SemaphoreSlim> Gates = new();
    private static readonly ConcurrentDictionary<Guid, byte> Waiting = new();

    /// <summary>Polls the mailbox, or returns null when a check is running and another is already queued.</summary>
    public static async Task<EmailIngestPollResultDto?> PollOneAtATimeAsync(
        IEmailIngestService ingest,
        Guid mailboxId,
        CancellationToken cancellationToken)
    {
        var gate = Gates.GetOrAdd(mailboxId, _ => new SemaphoreSlim(1, 1));
        if (!await gate.WaitAsync(0, cancellationToken))
        {
            if (!Waiting.TryAdd(mailboxId, 0))
                return null;
            try
            {
                await gate.WaitAsync(cancellationToken);
            }
            finally
            {
                Waiting.TryRemove(mailboxId, out _);
            }
        }

        try
        {
            return await ingest.PollMailboxAsync(mailboxId, cancellationToken);
        }
        finally
        {
            gate.Release();
        }
    }
}
