using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using SaaSApp.Api.Services;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Controllers;

/// <summary>Tenant signup. No JWT required. Creates tenant DB, catalog entry, and optionally admin user for Ezofis login.</summary>
[ApiController]
[Route("api/[controller]")]
public sealed class SignupController : ControllerBase
{
    private readonly ITenantSignupService _signupService;
    private readonly IDbContextFactory<CatalogDbContext> _catalogFactory;
    private readonly ISocialTokenVerifier _socialTokenVerifier;
    private readonly ILogger<SignupController> _logger;

    public SignupController(
        ITenantSignupService signupService,
        IDbContextFactory<CatalogDbContext> catalogFactory,
        ISocialTokenVerifier socialTokenVerifier,
        ILogger<SignupController> logger)
    {
        _signupService = signupService;
        _catalogFactory = catalogFactory;
        _socialTokenVerifier = socialTokenVerifier;
        _logger = logger;
    }

    /// <summary>
    /// Sign up a new tenant: creates a new database, applies migrations, and registers in the catalog.
    /// TenantId is optional (auto-generated). Provide Name and optionally Email, OrganizationName.
    /// The web calls this at "Activate workspace".
    /// </summary>
    [HttpPost]
    [ProducesResponseType(typeof(SignupResponse), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> Signup([FromBody] SignupRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.Name) && string.IsNullOrWhiteSpace(request.OrganizationName))
            return BadRequest(new { error = "Name or OrganizationName is required." });

        try
        {
            var result = await _signupService.SignupAsync(
                new TenantSignupRequest(
                    request.TenantId,
                    request.Name ?? "",
                    request.OrganizationName,
                    request.Email,
                    request.Password,
                    request.LoginType,
                    request.LicenseType,
                    request.FirstName,
                    request.LastName,
                    request.DatabaseName,
                    request.SignupSource,
                    request.Platform,
                    request.AppVersion,
                    StartInSandbox: request.StartInSandbox),
                cancellationToken);
            // This endpoint is anonymous: never return the tenant database connection string (it carries the server credentials).
            return CreatedAtAction(
                nameof(Signup),
                new { id = result.TenantId },
                new SignupResponse(result.TenantId, result.Name, result.DatabaseName));
        }
        catch (InvalidOperationException ex) when (
            ex.Message.Contains("already registered", StringComparison.OrdinalIgnoreCase) ||
            ex.Message.Contains("already exists", StringComparison.OrdinalIgnoreCase))
        {
            return Conflict(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (Exception ex)
        {
            return StatusCode(500, new { error = ex.Message, detail = ex.InnerException?.Message });
        }
    }

    /// <summary>
    /// "Create account" (Complete setup): saves only the typed details in the catalog. No workspace or database is
    /// created yet; that happens at "Activate workspace" (POST /api/signup). Saving again for the same email replaces
    /// the details. Never blocks sign-up: when the table is missing it answers saved = false.
    /// </summary>
    [HttpPost("pending")]
    [ProducesResponseType(typeof(PendingSignupSaved), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> SavePending([FromBody] PendingSignupRequest request, CancellationToken ct)
    {
        var email = request.Email?.Trim().ToLowerInvariant() ?? "";
        if (email.Length is 0 or > 256 || !email.Contains('@') || email.Contains('\0'))
            return BadRequest(new { error = "Enter a valid email address." });
        var loginType = NormalizeLoginType(request.LoginType);
        if (loginType == "EZOFIS" && string.IsNullOrWhiteSpace(request.Password))
            return BadRequest(new { error = "Enter a password." });

        try
        {
            await using var db = await _catalogFactory.CreateDbContextAsync(ct);
            var row = await db.PendingSignups.FirstOrDefaultAsync(p => p.Email == email, ct);
            var now = DateTime.UtcNow;
            if (row is null)
            {
                row = new PendingSignup { Id = Guid.NewGuid(), Email = email, CreatedAtUtc = now };
                db.PendingSignups.Add(row);
            }
            else
            {
                row.ModifiedAtUtc = now;
            }
            row.FirstName = Trim(request.FirstName, 128);
            row.LastName = Trim(request.LastName, 128);
            row.Organisation = Trim(request.Organisation, 256);
            row.LoginType = loginType;
            row.PasswordHash = loginType == "EZOFIS" ? BCrypt.Net.BCrypt.HashPassword(request.Password!.Trim()) : null;
            // Personalize done: keep the answers and where to resume (Activate). A save without them keeps the old ones.
            if (request.Step is { } step && step > 0)
                row.ProgressJson = JsonSerializer.Serialize(new PendingSignupProgress(step, request.Answers));
            await db.SaveChangesAsync(ct);
            return Ok(new PendingSignupSaved(true));
        }
        catch (Exception ex) when (IsMissingTable(ex))
        {
            _logger.LogWarning("catalog.PendingSignups is missing: run scripts/2026-11-30_catalog_pending_signups.sql.");
            return Ok(new PendingSignupSaved(false));
        }
    }

    /// <summary>
    /// Sign-in by someone who created an account but never activated the workspace: proves the person (password, or
    /// the Google / Microsoft token) and returns the saved details, so the web resumes sign-up at Personalize.
    /// 404 when there is nothing to resume.
    /// </summary>
    [HttpPost("pending/resume")]
    [ProducesResponseType(typeof(PendingSignupView), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> ResumePending([FromBody] ResumePendingSignupRequest request, CancellationToken ct)
    {
        var email = request.Email?.Trim().ToLowerInvariant() ?? "";
        if (email.Length == 0 || email.Contains('\0')) return BadRequest(new { error = "Email is required." });

        PendingSignup? row;
        try
        {
            await using var db = await _catalogFactory.CreateDbContextAsync(ct);
            row = await db.PendingSignups.AsNoTracking().FirstOrDefaultAsync(p => p.Email == email, ct);
        }
        catch (Exception ex) when (IsMissingTable(ex))
        {
            row = null;
        }
        if (row is null) return NotFound(new { error = "Nothing to resume." });

        if (row.LoginType == "EZOFIS")
        {
            bool ok;
            try
            {
                ok = !string.IsNullOrEmpty(row.PasswordHash) && !string.IsNullOrEmpty(request.Password)
                     && BCrypt.Net.BCrypt.Verify(request.Password.Trim(), row.PasswordHash);
            }
            catch (BCrypt.Net.SaltParseException)
            {
                ok = false;
            }
            if (!ok) return Unauthorized(new { error = "Invalid email or password." });
        }
        else
        {
            var provider = string.IsNullOrWhiteSpace(request.Provider) ? row.LoginType : request.Provider!;
            if (NormalizeLoginType(provider) != row.LoginType)
                return Unauthorized(new { error = $"Please sign in with {ProviderName(row.LoginType)} to continue." });
            try
            {
                await _socialTokenVerifier.VerifyAsync(provider, email, new SocialProof(request.IdToken, request.AccessToken), ct);
            }
            catch (UnauthorizedAccessException ex)
            {
                return Unauthorized(new { error = ex.Message });
            }
        }

        PendingSignupProgress? progress = null;
        try
        {
            if (!string.IsNullOrWhiteSpace(row.ProgressJson))
                progress = JsonSerializer.Deserialize<PendingSignupProgress>(row.ProgressJson, JsonSerializerOptions.Web);
        }
        catch (JsonException)
        {
            progress = null; // start again at Personalize
        }

        return Ok(new PendingSignupView(row.Email, row.FirstName, row.LastName, row.Organisation, row.LoginType,
            progress?.Step, progress?.Answers));
    }

    private static bool IsMissingTable(Exception ex) =>
        ex is PostgresException { SqlState: PostgresErrorCodes.UndefinedTable }
        || ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UndefinedTable };

    private static string NormalizeLoginType(string? value) =>
        (value?.Trim().ToUpperInvariant() ?? "") switch
        {
            "GOOGLE" => "GOOGLE",
            "MICROSOFT" or "OFFICE365" or "MICROSOFT ENTRA ID" => "MICROSOFT",
            _ => "EZOFIS"
        };

    private static string ProviderName(string loginType) => loginType == "GOOGLE" ? "Google" : "Microsoft";

    private static string? Trim(string? value, int max)
    {
        var v = value?.Trim();
        if (string.IsNullOrEmpty(v)) return null;
        return v.Length > max ? v[..max] : v;
    }
}

/// <summary>What the anonymous sign-up call returns: the new tenant's id, name and database name. No secrets.</summary>
public record SignupResponse(Guid TenantId, string Name, string DatabaseName);

/// <summary>Signup request. No JWT required for this endpoint.</summary>
public record SignupRequest(
    Guid? TenantId = null,
    string? Name = null,
    string? OrganizationName = null,
    string? Email = null,
    string? Password = null,
    string? LoginType = null,
    int? LicenseType = null,
    string? FirstName = null,
    string? LastName = null,
    string? DatabaseName = null,
    string? SignupSource = null,
    string? Platform = null,
    string? AppVersion = null,
    // Activate workspace with Sandbox activation on: sign-in opens the sandbox until the App is opened.
    bool StartInSandbox = false);

/// <summary>"Create account": the details typed on Complete setup. Password only for EZOFIS login.</summary>
public record PendingSignupRequest(
    string? Email,
    string? FirstName,
    string? LastName,
    string? Organisation,
    string? LoginType,
    string? Password,
    // Personalize done: the onboarding step to resume at (6 = Activate) and the answers given so far.
    int? Step = null,
    JsonElement? Answers = null);

/// <summary>Stored in PendingSignups.ProgressJson.</summary>
public record PendingSignupProgress(int Step, JsonElement? Answers);

public record PendingSignupSaved(bool Saved);

/// <summary>Resume a saved sign-up: the password (EZOFIS) or the provider token (Google / Microsoft).</summary>
public record ResumePendingSignupRequest(
    string? Email,
    string? Password = null,
    string? Provider = null,
    string? IdToken = null,
    string? AccessToken = null);

/// <summary>The saved sign-up details (no password).</summary>
public record PendingSignupView(
    string Email, string? FirstName, string? LastName, string? Organisation, string LoginType,
    int? Step = null, JsonElement? Answers = null);
