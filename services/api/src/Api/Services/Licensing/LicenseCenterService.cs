using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.Licensing;

public sealed record CreateCustomerRequest(string Name, string? Region, string? CrmRef, string? ContactEmail);
public sealed record CreateEntityRequest(string LegalName, string? Country);
public sealed record CreateDeploymentRequest(Guid TenantId);

/// <summary>What ops fills in on Generate key. Unset fields are prefilled from the catalogue and the current license.</summary>
public sealed record KeyRequest(
    string DeploymentId,
    string Type,
    string? Plan = null,
    int? Users = null,
    int? Credits = null,
    string? CreditMode = null,
    List<LicenseFeatureQty>? Features = null,
    DateOnly? TermStart = null,
    DateOnly? TermEnd = null,
    int? GraceDays = null,
    int? ExtendDays = null,
    string? OrderRef = null);

public sealed record KeyPreview(
    LicensePayload Payload,
    IReadOnlyList<LicenseRuleError> Errors,
    IReadOnlyList<string> ApprovalReasons,
    LicenseState Current);

public sealed record KeyIssueResult(
    LaLicenseKey Key,
    string? ActivationCode,
    IReadOnlyList<LicenseRuleError> Errors,
    IReadOnlyList<string> ApprovalReasons);

/// <summary>License Center (EZOFIS staff): customers, entities, deployments, key generation, approvals.</summary>
public sealed class LicenseCenterService(
    IDbContextFactory<CatalogDbContext> dbFactory,
    ILicenseSigner signer,
    LicenseCodeService codes,
    IOptions<LicenseApprovalOptions> approvalOptions,
    TimeProvider clock)
{
    private readonly LicenseApprovalOptions _approval = approvalOptions.Value;
    private DateOnly Today => DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);

    // ───────── catalogue ─────────
    public async Task<(List<LaPlan> Plans, List<LaFeature> Features)> GetCatalogueAsync(CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        return (await db.LaPlans.AsNoTracking().OrderBy(p => p.Rank).ToListAsync(ct),
                await db.LaFeatures.AsNoTracking().OrderBy(f => f.FeatureCode).ToListAsync(ct));
    }

    // ───────── customers / entities / deployments ─────────
    public async Task<LaCustomer> CreateCustomerAsync(CreateCustomerRequest req, string actor, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(req.Name)) throw new LicenseCenterException("Enter the customer name.");
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var n = await NextAsync(db, "la_customer_seq", ct);
        var c = new LaCustomer
        {
            CustomerId = $"CU-{n}", Name = req.Name.Trim(), Region = req.Region?.Trim(), CrmRef = req.CrmRef?.Trim(),
            ContactEmail = req.ContactEmail?.Trim(), CreatedAt = clock.GetUtcNow().UtcDateTime, CreatedBy = actor,
        };
        db.LaCustomers.Add(c);
        Audit(db, actor, "CUSTOMER_CREATED", null, null, new { c.CustomerId, c.Name });
        await db.SaveChangesAsync(ct);
        return c;
    }

    public async Task<LaEntity> CreateEntityAsync(string customerId, CreateEntityRequest req, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(req.LegalName)) throw new LicenseCenterException("Enter the legal name.");
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        if (!await db.LaCustomers.AnyAsync(c => c.CustomerId == customerId, ct)) throw new LicenseCenterException("Customer not found.", 404);
        var count = await db.LaEntities.CountAsync(e => e.CustomerId == customerId, ct);
        var e = new LaEntity
        {
            EntityId = $"EN-{customerId[3..]}-{count + 1:00}", CustomerId = customerId, LegalName = req.LegalName.Trim(),
            Country = req.Country?.Trim(), CreatedAt = clock.GetUtcNow().UtcDateTime,
        };
        db.LaEntities.Add(e);
        await db.SaveChangesAsync(ct);
        return e;
    }

    /// <summary>Binds an App (live) Cloud tenant to an entity. A tenant can belong to one deployment only.</summary>
    public async Task<LaDeployment> CreateDeploymentAsync(string entityId, CreateDeploymentRequest req, string actor, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        if (!await db.LaEntities.AnyAsync(e => e.EntityId == entityId, ct)) throw new LicenseCenterException("Entity not found.", 404);
        var tenant = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == req.TenantId, ct)
            ?? throw new LicenseCenterException("Tenant not found.", 404);
        if (tenant.Environment == TenantEnvironment.Sandbox)
            throw new LicenseCenterException(tenant.PairedTenantId is { } app
                ? $"This is a sandbox. Register its App tenant ({app}) instead; the sandbox inherits that license."
                : "This is a sandbox that has not moved to App yet. Its license is issued when the App tenant exists.");
        if (await db.LaDeployments.AnyAsync(d => d.TenantId == req.TenantId, ct))
            throw new LicenseCenterException("This tenant is already registered to a deployment.", 409);

        var n = await NextAsync(db, "la_deployment_seq", ct);
        var d = new LaDeployment
        {
            DeploymentId = $"DP-{n:000000}", EntityId = entityId, Mode = LicenseDeploymentMode.Cloud,
            TenantId = req.TenantId, CreatedAt = clock.GetUtcNow().UtcDateTime,
        };
        db.LaDeployments.Add(d);
        Audit(db, actor, "DEPLOYMENT_CREATED", null, d.DeploymentId, new { tenantId = req.TenantId, entityId });
        await db.SaveChangesAsync(ct);
        return d;
    }

    /// <summary>
    /// The tenant's Cloud deployment, creating customer + entity + deployment from the tenant when it has none
    /// (self-serve upgrade). Ops can later move it under the right customer.
    /// </summary>
    public async Task<LaDeployment> EnsureDeploymentAsync(Tenant tenant, string actor, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var existing = await db.LaDeployments.AsNoTracking().FirstOrDefaultAsync(d => d.TenantId == tenant.Id, ct);
        if (existing != null) return existing;

        var now = clock.GetUtcNow().UtcDateTime;
        var customerId = $"CU-{await NextAsync(db, "la_customer_seq", ct)}";
        db.LaCustomers.Add(new LaCustomer
        {
            CustomerId = customerId, Name = tenant.Name, ContactEmail = tenant.Email, CreatedAt = now, CreatedBy = actor,
        });
        var entityId = $"EN-{customerId[3..]}-01";
        db.LaEntities.Add(new LaEntity { EntityId = entityId, CustomerId = customerId, LegalName = tenant.Name, CreatedAt = now });
        var d = new LaDeployment
        {
            DeploymentId = $"DP-{await NextAsync(db, "la_deployment_seq", ct):000000}", EntityId = entityId,
            Mode = LicenseDeploymentMode.Cloud, TenantId = tenant.Id, CreatedAt = now,
        };
        db.LaDeployments.Add(d);
        Audit(db, actor, "SELF_SERVE_DEPLOYMENT", null, d.DeploymentId, new { tenantId = tenant.Id, customerId });
        await db.SaveChangesAsync(ct);
        return d;
    }

    // ───────── keys ─────────
    public async Task<KeyPreview> PreviewAsync(KeyRequest req, string actor, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        return await BuildAsync(db, req, actor, ct);
    }

    /// <summary>
    /// Validates and creates the key. Below the approval limits it is signed at once (ISSUED, code returned once);
    /// above them it waits in Approvals (PENDING_APPROVAL, no code yet). <paramref name="requireApprovalReason"/>
    /// sends it to Approvals whatever its size (a customer's own request: EZOFIS staff issue every key).
    /// <paramref name="requestContactJson"/> is the contact the customer gave with the request (see <see cref="UpgradeContact"/>).
    /// </summary>
    public async Task<KeyIssueResult> CreateKeyAsync(KeyRequest req, string actor, string source, CancellationToken ct,
        string? requireApprovalReason = null, string? requestContactJson = null)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var preview = await BuildAsync(db, req, actor, ct);
        if (preview.Errors.Count > 0)
            return new KeyIssueResult(null!, null, preview.Errors, preview.ApprovalReasons);

        var keyId = $"LK-{Today.Year}-{await NextAsync(db, "la_key_seq", ct):000000}";
        var payload = preview.Payload with { KeyId = keyId };
        var key = new LaLicenseKey
        {
            KeyId = keyId, DeploymentId = req.DeploymentId, Type = payload.Type, PlanCode = payload.Plan,
            PayloadJson = JsonSerializer.Serialize(payload, LicenseFormat.Json), OrderRef = payload.OrderRef,
            Source = source, ActivationWindowEnd = payload.ActivateBy, CreatedBy = actor,
            CreatedAt = clock.GetUtcNow().UtcDateTime, Status = LicenseKeyStatus.PendingApproval,
            RequestContactJson = requestContactJson,
        };
        db.LaLicenseKeys.Add(key);

        var reasons = requireApprovalReason == null
            ? preview.ApprovalReasons.ToList()
            : preview.ApprovalReasons.Prepend(requireApprovalReason).ToList();
        string? code = null;
        if (reasons.Count > 0)
        {
            db.LaApprovals.Add(new LaApproval
            {
                ApprovalId = Guid.NewGuid(), KeyId = keyId, Reasons = reasons.ToArray(),
                Status = LicenseApprovalStatus.Pending, RequestedBy = actor, RequestedAt = clock.GetUtcNow().UtcDateTime,
            });
            Audit(db, actor, "KEY_REQUESTED", keyId, key.DeploymentId, new { reasons });
        }
        else
        {
            code = Sign(key, payload);
            Audit(db, actor, "KEY_ISSUED", keyId, key.DeploymentId, null);
        }
        await db.SaveChangesAsync(ct);
        return new KeyIssueResult(key, code, [], reasons);
    }

    /// <summary>
    /// A newer customer request replaces the older ones still waiting: their keys and approvals are rejected, so staff
    /// see one request per workspace.
    /// </summary>
    public async Task CancelPendingRequestsAsync(string deploymentId, string actor, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var keys = await db.LaLicenseKeys
            .Where(k => k.DeploymentId == deploymentId && k.Source == LicenseKeySource.SelfUpgrade && k.Status == LicenseKeyStatus.PendingApproval)
            .ToListAsync(ct);
        if (keys.Count == 0) return;
        var ids = keys.Select(k => k.KeyId).ToList();
        var now = clock.GetUtcNow().UtcDateTime;
        foreach (var a in await db.LaApprovals.Where(a => ids.Contains(a.KeyId) && a.Status == LicenseApprovalStatus.Pending).ToListAsync(ct))
        {
            a.Status = LicenseApprovalStatus.Rejected; a.DecidedBy = actor; a.DecidedAt = now; a.Comment = "Replaced by a newer request";
        }
        foreach (var k in keys)
        {
            k.Status = LicenseKeyStatus.Rejected;
            Audit(db, actor, "REQUEST_REPLACED", k.KeyId, deploymentId, null);
        }
        await db.SaveChangesAsync(ct);
    }

    public async Task<(LaLicenseKey Key, string? Code)> DecideAsync(Guid approvalId, bool approve, string? comment, string actor, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var a = await db.LaApprovals.FirstOrDefaultAsync(x => x.ApprovalId == approvalId, ct)
            ?? throw new LicenseCenterException("Approval not found.", 404);
        if (a.Status != LicenseApprovalStatus.Pending) throw new LicenseCenterException("This approval was already decided.", 409);
        if (!_approval.AllowSelfApproval && string.Equals(a.RequestedBy, actor, StringComparison.OrdinalIgnoreCase))
            throw new LicenseCenterException("You cannot approve a key you requested. Ask another approver.", 403);
        var key = await db.LaLicenseKeys.FirstAsync(k => k.KeyId == a.KeyId, ct);

        a.Status = approve ? LicenseApprovalStatus.Approved : LicenseApprovalStatus.Rejected;
        a.DecidedBy = actor; a.DecidedAt = clock.GetUtcNow().UtcDateTime; a.Comment = comment;
        string? code = null;
        if (approve)
        {
            var payload = JsonSerializer.Deserialize<LicensePayload>(key.PayloadJson, LicenseFormat.Json)!;
            code = Sign(key, payload with { ApprovedBy = actor });
        }
        else key.Status = LicenseKeyStatus.Rejected;
        Audit(db, actor, approve ? "KEY_APPROVED" : "KEY_REJECTED", key.KeyId, key.DeploymentId, new { comment });
        await db.SaveChangesAsync(ct);
        return (key, code);
    }

    /// <summary>Only the hash is stored, so a lost code is replaced: the old one stops working.</summary>
    public async Task<string> RegenerateCodeAsync(string keyId, string actor, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var key = await db.LaLicenseKeys.FirstOrDefaultAsync(k => k.KeyId == keyId, ct) ?? throw new LicenseCenterException("Key not found.", 404);
        if (key.Status != LicenseKeyStatus.Issued) throw new LicenseCenterException("Only an issued, not yet applied key has a code.", 409);
        var code = LicenseCodeService.Generate();
        key.CodeHash = codes.Hash(code);
        Audit(db, actor, "CODE_REGENERATED", keyId, key.DeploymentId, null);
        await db.SaveChangesAsync(ct);
        return code;
    }

    public async Task<LaLicenseKey> RevokeAsync(string keyId, string reason, string actor, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(reason)) throw new LicenseCenterException("Enter a reason.");
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var key = await db.LaLicenseKeys.FirstOrDefaultAsync(k => k.KeyId == keyId, ct) ?? throw new LicenseCenterException("Key not found.", 404);
        if (key.Status is LicenseKeyStatus.Revoked or LicenseKeyStatus.Rejected) throw new LicenseCenterException("The key is already cancelled.", 409);
        key.Status = LicenseKeyStatus.Revoked; key.RevokedAt = clock.GetUtcNow().UtcDateTime; key.RevokedBy = actor; key.RevokeReason = reason.Trim();
        // The code hash stays so the customer sees "cancelled" (LIC_REVOKED), not "invalid".
        var pending = await db.LaApprovals.Where(x => x.KeyId == keyId && x.Status == LicenseApprovalStatus.Pending).ToListAsync(ct);
        foreach (var p in pending) { p.Status = LicenseApprovalStatus.Rejected; p.DecidedBy = actor; p.DecidedAt = key.RevokedAt; p.Comment = "Key revoked"; }
        Audit(db, actor, "KEY_REVOKED", keyId, key.DeploymentId, new { reason });
        await db.SaveChangesAsync(ct);
        return key;
    }

    // ───────── internals ─────────
    private string Sign(LaLicenseKey key, LicensePayload payload)
    {
        var code = LicenseCodeService.Generate();
        key.SignedToken = signer.Sign(payload);
        key.Kid = signer.ActiveKid;
        key.PayloadJson = JsonSerializer.Serialize(payload, LicenseFormat.Json);
        key.CodeHash = codes.Hash(code);
        key.Status = LicenseKeyStatus.Issued;
        key.IssuedAt = clock.GetUtcNow().UtcDateTime;
        return code;
    }

    private async Task<KeyPreview> BuildAsync(CatalogDbContext db, KeyRequest req, string actor, CancellationToken ct)
    {
        var dep = await db.LaDeployments.AsNoTracking().FirstOrDefaultAsync(d => d.DeploymentId == req.DeploymentId, ct)
            ?? throw new LicenseCenterException("Deployment not found.", 404);
        var entity = await db.LaEntities.AsNoTracking().FirstAsync(e => e.EntityId == dep.EntityId, ct);
        var plans = await db.LaPlans.AsNoTracking().ToDictionaryAsync(p => p.PlanCode, ct);
        var features = await db.LaFeatures.AsNoTracking().ToDictionaryAsync(f => f.FeatureCode, ct);
        var sub = dep.TenantId is { } tid ? await db.LicSubscriptions.AsNoTracking().FirstOrDefaultAsync(s => s.TenantId == tid, ct) : null;
        var cur = LicenseState.From(sub);

        var payload = BuildPayload(req, cur, plans, Today) with
        {
            KeyId = "LK-PREVIEW",
            CustomerId = entity.CustomerId,
            EntityId = entity.EntityId,
            Binding = new LicenseBinding { Mode = dep.Mode, TenantId = dep.TenantId, InstallationId = dep.InstallationId, FingerprintHash = dep.FingerprintHash },
            IssuedAt = clock.GetUtcNow().UtcDateTime,
            IssuedBy = actor,
            ActivateBy = Today.AddDays(_approval.ActivationWindowDays),
        };
        var errors = LicenseRules.Check(payload, cur, plans, features);
        var reasons = errors.Count == 0 ? LicenseRules.ApprovalReasons(payload, cur, _approval) : [];
        return new KeyPreview(payload, errors, reasons, cur);
    }

    /// <summary>Fills a payload from the request, prefilled from the catalogue and the current license.</summary>
    public static LicensePayload BuildPayload(KeyRequest r, LicenseState cur, IReadOnlyDictionary<string, LaPlan> plans, DateOnly today)
    {
        var type = (r.Type ?? "").Trim().ToUpperInvariant();
        string? Upper(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim().ToUpperInvariant();
        var extra = (r.Features ?? []).Select(f => f with { Code = f.Code.Trim().ToUpperInvariant() }).ToList();
        var curEnd = cur.TermEnd;
        var p = new LicensePayload { Type = type, OrderRef = r.OrderRef?.Trim(), GraceDays = r.GraceDays ?? 15, Features = extra };

        switch (type)
        {
            case LicenseKeyType.PlanActivation:
            case LicenseKeyType.PlanUpgrade:
            case LicenseKeyType.Renewal:
            {
                var planCode = Upper(r.Plan) ?? (type == LicenseKeyType.Renewal ? cur.Plan : null);
                plans.TryGetValue(planCode ?? "", out var plan);
                var users = r.Users ?? (type == LicenseKeyType.Renewal ? cur.MaxUsers : plan?.MinUsers);
                var mode = Upper(r.CreditMode) ?? (type == LicenseKeyType.PlanActivation ? LicenseCreditMode.Metered : cur.CreditMode);
                var start = r.TermStart ?? (type == LicenseKeyType.Renewal && curEnd is { } e ? e.AddDays(1) : today);
                var end = r.TermEnd
                    ?? (type == LicenseKeyType.PlanUpgrade && curEnd is { } ce && ce > today ? ce : start.AddYears(1).AddDays(-1));
                var included = plan == null ? [] : JsonSerializer.Deserialize<List<LicenseFeatureQty>>(plan.FeaturesJson, LicenseFormat.Json) ?? [];
                p = p with
                {
                    Plan = planCode,
                    Users = users,
                    Credits = new LicenseCredits
                    {
                        Mode = mode,
                        Cycle = plan?.CreditCycle ?? "YEARLY",
                        Amount = mode == LicenseCreditMode.FairUsage ? null : r.Credits ?? (plan != null && users > 0 ? LicenseRules.DefaultCredits(plan, users.Value) : null),
                        Expires = end,
                    },
                    Features = MergeFeatures(included, extra),
                    Term = new LicenseTerm { Start = start, End = end, Coterm = type == LicenseKeyType.PlanUpgrade },
                    GraceDays = r.GraceDays ?? plan?.DefaultGraceDays ?? 15,
                };
                break;
            }
            case LicenseKeyType.AddonUsers:
                p = p with { Users = r.Users, Term = CoTerm(cur, today) };
                break;
            case LicenseKeyType.AddonCredits:
            {
                var term = CoTerm(cur, today);
                p = p with
                {
                    Credits = new LicenseCredits { Amount = r.Credits, Mode = LicenseCreditMode.Metered, Cycle = "ONE_OFF", Expires = r.TermEnd ?? term.End },
                    Term = term,
                };
                break;
            }
            case LicenseKeyType.Feature:
                p = p with { Term = CoTerm(cur, today) };
                break;
            case LicenseKeyType.TrialExtension:
            {
                var from = curEnd is { } te && te > today ? te : today;
                p = p with
                {
                    Plan = LicensePlanCode.Trial,
                    Term = new LicenseTerm { Start = cur.TermStart ?? today, End = r.TermEnd ?? from.AddDays(r.ExtendDays ?? 7) },
                };
                break;
            }
        }
        return p;
    }

    private static LicenseTerm CoTerm(LicenseState cur, DateOnly today) =>
        new() { Start = today, End = cur.TermEnd ?? today.AddYears(1).AddDays(-1), Coterm = true };

    private static List<LicenseFeatureQty> MergeFeatures(List<LicenseFeatureQty> included, List<LicenseFeatureQty> extra) =>
        included.Concat(extra).GroupBy(f => f.Code).Select(g => new LicenseFeatureQty { Code = g.Key, Qty = g.Sum(x => x.Qty) }).ToList();

    private static async Task<long> NextAsync(CatalogDbContext db, string sequence, CancellationToken ct) =>
        await db.Database.SqlQueryRaw<long>($"SELECT nextval('license_authority.{sequence}') AS \"Value\"").SingleAsync(ct);

    private void Audit(CatalogDbContext db, string actor, string action, string? keyId, string? deploymentId, object? detail) =>
        db.LaAuditLog.Add(new LaAuditEntry
        {
            At = clock.GetUtcNow().UtcDateTime, Actor = actor, Action = action, KeyId = keyId, DeploymentId = deploymentId,
            DetailJson = detail == null ? null : JsonSerializer.Serialize(detail, LicenseFormat.Json),
        });
}

public sealed class LicenseCenterException(string message, int status = 400) : Exception(message)
{
    public int Status { get; } = status;
}
