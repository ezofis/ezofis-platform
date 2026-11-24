using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Api.Services;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers.Admin;

/// <summary>
/// Platform tenant management. Create DB first, then register tenant in catalog.
/// EZOFIS staff only: these routes act across customers, so a customer's own admin must not reach them.
/// </summary>
[ApiController]
[Route("api/admin/[controller]")]
[Authorize(Policy = AuthorizationPolicies.PlatformStaff)]
public sealed class TenantsController : ControllerBase
{
    private readonly IDbContextFactory<CatalogDbContext> _catalogFactory;
    private readonly IEzfbEntryIdMigrationService _ezfbEntryIdMigration;
    private readonly ITenantPilotUserProvisioningService _pilotUserProvisioning;
    private readonly IConnectorSecretMigrationService _connectorSecretMigration;
    private readonly TenantBatchRunner _batchRunner;

    public TenantsController(
        IDbContextFactory<CatalogDbContext> catalogFactory,
        IEzfbEntryIdMigrationService ezfbEntryIdMigration,
        ITenantPilotUserProvisioningService pilotUserProvisioning,
        IConnectorSecretMigrationService connectorSecretMigration,
        IConfiguration configuration)
    {
        _batchRunner = new TenantBatchRunner(TenantBatchOptions.From(configuration));
        _connectorSecretMigration = connectorSecretMigration;
        _catalogFactory = catalogFactory;
        _ezfbEntryIdMigration = ezfbEntryIdMigration;
        _pilotUserProvisioning = pilotUserProvisioning;
    }

    /// <summary>
    /// Register a tenant in the catalog (database-per-tenant). Create the tenant DB and run Users migration first, then call this.
    /// </summary>
    [HttpPost]
    [ProducesResponseType(StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> Register([FromBody] RegisterTenantRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.Name) || string.IsNullOrWhiteSpace(request.ConnectionString))
            return BadRequest(new { error = "Name and ConnectionString are required." });

        await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
        var exists = await context.Tenants.AnyAsync(t => t.Id == request.Id, cancellationToken);
        if (exists)
            return Conflict(new { error = "Tenant already registered with this Id." });

        var tenant = new Tenant
        {
            Id = request.Id,
            Name = request.Name.Trim(),
            ConnectionString = request.ConnectionString.Trim(),
            IsActive = true,
            CreatedAtUtc = DateTime.UtcNow
        };
        context.Tenants.Add(tenant);
        await context.SaveChangesAsync(cancellationToken);

        return CreatedAtAction(nameof(Get), new { id = tenant.Id }, new { id = tenant.Id, name = tenant.Name });
    }

    /// <summary>Get tenant by ID from catalog.</summary>
    [HttpGet("{id:guid}")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Get(Guid id, CancellationToken cancellationToken)
    {
        await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
        var tenant = await context.Tenants
            .AsNoTracking()
            .Where(t => t.Id == id)
            .Select(t => new { t.Id, t.Name, t.IsActive, t.CreatedAtUtc })
            .FirstOrDefaultAsync(cancellationToken);
        if (tenant == null)
            return NotFound();
        return Ok(tenant);
    }

    /// <summary>
    /// Migrate legacy integer ezfb item_id and workflow form_entry_id values to uuid for an existing tenant DB.
    /// Run once per tenant before using the Guid formEntryId API on live data.
    /// </summary>
    [HttpPost("{id:guid}/migrate-ezfb-entry-ids")]
    [ProducesResponseType(typeof(EzfbEntryIdMigrationResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> MigrateEzfbEntryIds(Guid id, CancellationToken cancellationToken)
    {
        await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
        var tenant = await context.Tenants
            .AsNoTracking()
            .Where(t => t.Id == id)
            .Select(t => new { t.ConnectionString })
            .FirstOrDefaultAsync(cancellationToken);
        if (tenant == null || string.IsNullOrWhiteSpace(tenant.ConnectionString))
            return NotFound();

        var result = await _ezfbEntryIdMigration.MigrateTenantAsync(tenant.ConnectionString, cancellationToken);
        return Ok(result);
    }

    /// <summary>
    /// Ensure AP Agent pilot user (<c>pilot@ezofis.com</c>) exists in the tenant DB and catalog.
    /// Idempotent; syncs password from <c>TenantPilotUser:Password</c> when user already exists.
    /// </summary>
    [HttpPost("{id:guid}/ensure-pilot-user")]
    [ProducesResponseType(typeof(TenantPilotUserEnsureResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> EnsurePilotUser(Guid id, CancellationToken cancellationToken)
    {
        await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
        var tenant = await context.Tenants
            .AsNoTracking()
            .Where(t => t.Id == id)
            .Select(t => new { t.ConnectionString })
            .FirstOrDefaultAsync(cancellationToken);
        if (tenant == null || string.IsNullOrWhiteSpace(tenant.ConnectionString))
            return NotFound();

        var result = await _pilotUserProvisioning.EnsurePilotUserAsync(
            id,
            tenant.ConnectionString,
            cancellationToken: cancellationToken,
            rotatePassword: true);
        if (result == null)
            return BadRequest(new { error = "Pilot user provisioning is disabled, or ServiceAuth:Mode is Pilot and TenantPilotUser:Password is not configured." });

        return Ok(result);
    }

    /// <summary>
    /// Encrypts the plain secret fields (API keys, bearer tokens, passwords, ...) of this tenant's connectors.
    /// A <b>dry run</b> unless <c>apply=true</c>: it only counts. Idempotent (already-encrypted values are skipped).
    /// Needs <c>ConnectorSecrets:Key</c> on the API; without it nothing is written. Reports counts, never values.
    /// </summary>
    [HttpPost("{id:guid}/encrypt-connector-secrets")]
    [ProducesResponseType(typeof(ConnectorSecretMigrationResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> EncryptConnectorSecrets(Guid id, [FromQuery] bool apply = false, CancellationToken cancellationToken = default)
    {
        await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
        var tenant = await context.Tenants
            .AsNoTracking()
            .Where(t => t.Id == id)
            .Select(t => new { t.ConnectionString })
            .FirstOrDefaultAsync(cancellationToken);
        if (tenant == null || string.IsNullOrWhiteSpace(tenant.ConnectionString))
            return NotFound();

        return Ok(await _connectorSecretMigration.MigrateTenantAsync(tenant.ConnectionString, apply, cancellationToken));
    }

    /// <summary>
    /// Same as <c>{id}/encrypt-connector-secrets</c> for every active tenant: counts per tenant. Dry run unless <c>apply=true</c>.
    /// Tenants are processed strictly one at a time, with a pause between them (small database servers).
    /// <c>onlyTenantIds</c> (comma separated) limits the run, to re-run the failed ones.
    /// </summary>
    [HttpPost("encrypt-connector-secrets-all")]
    [ProducesResponseType(typeof(EncryptConnectorSecretsAllResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> EncryptConnectorSecretsAll(
        [FromQuery] bool apply = false, [FromQuery] string? onlyTenantIds = null, CancellationToken cancellationToken = default)
    {
        var (tenants, unknown, bad) = await LoadTenantsAsync(onlyTenantIds, cancellationToken);
        if (bad != null)
            return bad;

        var summary = await _batchRunner.RunAsync<ConnectorSecretMigrationResult>(
            tenants,
            (_, connectionString, ct) => _connectorSecretMigration.MigrateTenantAsync(connectionString, apply, ct),
            cancellationToken);

        var results = summary.Outcomes
            .Select(o => new EncryptConnectorSecretsTenantResult(
                o.TenantId, o.TenantName, o.Result, o.Error?.Type, o.Error, o.Attempts))
            .ToList();

        return Ok(new EncryptConnectorSecretsAllResult(
            apply, tenants.Count, results, summary.Processed, summary.Retried, summary.Failed, unknown));
    }

    /// <summary>
    /// Ensure pilot user for every active tenant in the catalog. One tenant at a time; <c>onlyTenantIds</c> (comma separated) limits the run.
    /// </summary>
    [HttpPost("ensure-pilot-user-all")]
    [ProducesResponseType(typeof(EnsurePilotUserAllResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> EnsurePilotUserAll(
        [FromQuery] string? onlyTenantIds = null, CancellationToken cancellationToken = default)
    {
        var (tenants, unknown, bad) = await LoadTenantsAsync(onlyTenantIds, cancellationToken);
        if (bad != null)
            return bad;

        var summary = await _batchRunner.RunAsync<TenantPilotUserEnsureResult>(
            tenants,
            (tenant, connectionString, ct) => _pilotUserProvisioning.EnsurePilotUserAsync(
                tenant.Id,
                connectionString,
                cancellationToken: ct,
                rotatePassword: true),
            cancellationToken);

        var ensured = summary.Outcomes.Where(o => o.Result != null).Select(o => o.Result!).ToList();
        var errors = summary.Outcomes
            .Where(o => o.Failed)
            .Select(o => new TenantBatchFailure(o.TenantId, o.TenantName, o.Error!, o.Attempts))
            .ToList();

        return Ok(new EnsurePilotUserAllResult(
            tenants.Count, ensured.Count, ensured, summary.Processed, summary.Retried, summary.Failed, errors, unknown));
    }

    private async Task<(List<TenantBatchItem> Tenants, IReadOnlyList<Guid> Unknown, IActionResult? Bad)> LoadTenantsAsync(
        string? onlyTenantIds, CancellationToken cancellationToken)
    {
        if (!TenantBatchRunner.TryParseTenantIds(onlyTenantIds, out var only, out var invalid))
            return ([], [], BadRequest(new { error = $"onlyTenantIds must be comma separated tenant ids; '{invalid}' is not one." }));

        await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
        var rows = await context.Tenants
            .AsNoTracking()
            .Where(t => t.IsActive && t.ConnectionString != null && t.ConnectionString != "")
            .OrderBy(t => t.Name)
            .Select(t => new TenantBatchItem(t.Id, t.Name, t.ConnectionString!))
            .ToListAsync(cancellationToken);

        IReadOnlyList<Guid> unknown = [];
        if (only != null)
        {
            var known = rows.Select(r => r.Id).ToHashSet();
            unknown = only.Where(id => !known.Contains(id)).ToList();
            rows = rows.Where(r => only.Contains(r.Id)).ToList();
        }

        return (rows, unknown, null);
    }
}

/// <summary><c>Error</c> is the exception type (as before); <c>ErrorDetail</c> and <c>Attempts</c> are additive.</summary>
public sealed record EncryptConnectorSecretsTenantResult(
    Guid TenantId, string? TenantName, ConnectorSecretMigrationResult? Result, string? Error,
    TenantBatchError? ErrorDetail = null, int Attempts = 1);

public sealed record EncryptConnectorSecretsAllResult(
    bool ApplyRequested, int TenantCount, IReadOnlyList<EncryptConnectorSecretsTenantResult> Tenants,
    int Processed = 0, int Retried = 0, int Failed = 0, IReadOnlyList<Guid>? UnknownTenantIds = null);

public sealed record TenantBatchFailure(Guid TenantId, string? TenantName, TenantBatchError Error, int Attempts);

public sealed record EnsurePilotUserAllResult(
    int TenantCount,
    int EnsuredCount,
    IReadOnlyList<TenantPilotUserEnsureResult> Results,
    int Processed = 0,
    int Retried = 0,
    int Failed = 0,
    IReadOnlyList<TenantBatchFailure>? Errors = null,
    IReadOnlyList<Guid>? UnknownTenantIds = null);

/// <summary>Request to register a tenant in the catalog. Create DB and run migrations first.</summary>
public record RegisterTenantRequest(Guid Id, string Name, string ConnectionString);
