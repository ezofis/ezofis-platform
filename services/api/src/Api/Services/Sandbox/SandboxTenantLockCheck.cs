using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Services.Sandbox;

/// <summary>The trial lock for background work: the same check (and 60 s cache) as <see cref="SandboxService.IsLockedAsync"/>.</summary>
public sealed class SandboxTenantLockCheck(SandboxService sandbox) : ITenantLockCheck
{
    public Task<bool> IsLockedAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
        sandbox.IsLockedAsync(tenantId, cancellationToken);
}
