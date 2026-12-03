namespace SaaSApp.SharedKernel.Billing;

/// <summary>
/// Hard block at 0 credits: an upload, a workflow start or an AI action is refused before it runs when the
/// workspace has no credits left this month. Work that already started is not stopped. Implemented in the API host.
/// </summary>
public interface ICreditGate
{
    /// <summary>
    /// False only when the workspace is metered and this month's balance is below <paramref name="needed"/>.
    /// Fair Usage workspaces, and workspaces with no allocation row for the month, are never blocked.
    /// </summary>
    Task<bool> HasCreditsAsync(Guid tenantId, int needed = 1, CancellationToken cancellationToken = default);

    /// <summary>Throws <see cref="CreditsExhaustedException"/> when <see cref="HasCreditsAsync"/> is false.</summary>
    async Task EnsureCreditsAsync(Guid tenantId, int needed = 1, CancellationToken cancellationToken = default)
    {
        if (!await HasCreditsAsync(tenantId, needed, cancellationToken))
            throw new CreditsExhaustedException();
    }
}

/// <summary>The API answers it with 402 and <c>code: "credits_exhausted"</c>.</summary>
public sealed class CreditsExhaustedException : Exception
{
    public const string Code = "credits_exhausted";
    public const string DefaultMessage =
        "Your workspace has used all its AI credits for this month. Upgrade or add credits to upload files, start workflows or use AI.";

    public CreditsExhaustedException() : base(DefaultMessage) { }
}
