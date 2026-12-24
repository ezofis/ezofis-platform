using System.Text.Json;
using Npgsql;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;
using SaaSApp.SharedKernel.Text;

namespace SaaSApp.Catalog;

public sealed class UserTenantRegistry : IUserTenantRegistry
{
    private const string SqlErrorInvalidObjectName = PostgresErrorCodes.UndefinedTable;

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = false
    };

    private readonly IDbContextFactory<CatalogDbContext> _catalogFactory;

    public UserTenantRegistry(IDbContextFactory<CatalogDbContext> catalogFactory)
    {
        _catalogFactory = catalogFactory;
    }

    public async Task AddOrUpdateAsync(
        string email,
        Guid tenantId,
        string role,
        Guid? userId = null,
        CancellationToken cancellationToken = default)
    {
        if (email is null) throw new ArgumentNullException(nameof(email));
        var normalizedEmail = EmailText.Clean(email);
        if (string.IsNullOrEmpty(normalizedEmail))
            throw new ArgumentException("Email cannot be empty.", nameof(email));

        try
        {
            await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);

            UserTenant? existing = null;
            if (userId.HasValue)
            {
                existing = await context.UserTenants
                    .FirstOrDefaultAsync(ut => ut.UserId == userId.Value && ut.TenantId == tenantId, cancellationToken);
            }

            existing ??= await context.UserTenants
                .FirstOrDefaultAsync(ut => ut.Email.ToLower() == normalizedEmail.ToLower() && ut.TenantId == tenantId, cancellationToken);

            if (existing != null)
            {
                existing.Role = CatalogRole(role) ?? existing.Role;
                existing.Email = normalizedEmail;
                if (userId.HasValue && existing.UserId == null)
                    existing.UserId = userId;
                await context.SaveChangesAsync(cancellationToken);
                return;
            }

            context.UserTenants.Add(new UserTenant
            {
                Id = Guid.NewGuid(),
                Email = normalizedEmail,
                TenantId = tenantId,
                Role = CatalogRole(role) ?? "Business User",
                UserId = userId,
                CreatedAtUtc = DateTime.UtcNow
            });
            await context.SaveChangesAsync(cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState == SqlErrorInvalidObjectName)
        {
            // catalog.UserTenants table not created yet; run migration or scripts/AddUserTenantsPreQuestionsJson.sql
        }
    }

    /// <summary>
    /// The role stored in catalog.UserTenants. The old owner role names (TenantAdmin, "Tenant Admin") were merged into the one
    /// admin role, so they are stored as "Admin"; TenantUser was renamed to "Business User" (mirrors User.NormalizeRole, which this project cannot reference).
    /// </summary>
    public static string? CatalogRole(string? role)
    {
        var name = role?.Trim();
        if (name is null)
            return null;
        return string.Equals(name, "TenantAdmin", StringComparison.OrdinalIgnoreCase)
               || string.Equals(name, "Tenant Admin", StringComparison.OrdinalIgnoreCase)
            ? "Admin"
            : string.Equals(name, "TenantUser", StringComparison.OrdinalIgnoreCase)
              || string.Equals(name, "Tenant User", StringComparison.OrdinalIgnoreCase)
                ? "Business User"
                : name;
    }

    public async Task SetLoginNameAsync(
        Guid tenantId,
        Guid userId,
        string? email,
        string? loginName,
        CancellationToken cancellationToken = default)
    {
        await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
        await UserTenantLoginNames.SetAsync(context, tenantId, userId, email, loginName, cancellationToken);
    }

    public async Task<UserPreQuestionsResponse?> GetPreQuestionsAsync(
        Guid userId,
        Guid tenantId,
        string email,
        CancellationToken cancellationToken = default)
    {
        try
        {
            await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
            var row = await FindMembershipAsync(context, userId, tenantId, email, cancellationToken);
            if (row == null)
                return null;

            var questions = DeserializeQuestions(row.PreQuestionsJson);
            if (questions.Count == 0)
                questions = await FindPairedAppQuestionsAsync(context, tenantId, email, cancellationToken) ?? questions;

            return new UserPreQuestionsResponse(
                userId,
                tenantId,
                questions);
        }
        catch (PostgresException ex) when (ex.SqlState == SqlErrorInvalidObjectName)
        {
            return null;
        }
    }

    /// <summary>
    /// The sign-up answers are saved on the App tenant, but the first setup runs in the paired Sandbox, where this user has
    /// none. For a Sandbox with no answers of its own, read the same person's answers from the paired App (read-only).
    /// </summary>
    private static async Task<IReadOnlyList<PreQuestionAnswerDto>?> FindPairedAppQuestionsAsync(
        CatalogDbContext context,
        Guid tenantId,
        string email,
        CancellationToken cancellationToken)
    {
        var tenant = await context.Tenants.AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => new { t.Environment, t.PairedTenantId })
            .FirstOrDefaultAsync(cancellationToken);
        var appTenantId = AppTenantToReadAnswersFrom(tenant?.Environment, tenant?.PairedTenantId, ownAnswerCount: 0);
        if (appTenantId == null)
            return null;

        var json = await context.UserTenants.AsNoTracking()
            .Where(ut => ut.TenantId == appTenantId && ut.Email.ToLower() == email.ToLower())
            .Select(ut => ut.PreQuestionsJson)
            .FirstOrDefaultAsync(cancellationToken);
        var questions = DeserializeQuestions(json);
        return questions.Count == 0 ? null : questions;
    }

    /// <summary>
    /// The App tenant whose saved answers to use, or null: only a Sandbox that has a paired App and no answers of its own.
    /// </summary>
    internal static Guid? AppTenantToReadAnswersFrom(string? environment, Guid? pairedTenantId, int ownAnswerCount) =>
        ownAnswerCount == 0
        && pairedTenantId != null
        && string.Equals(environment, TenantEnvironment.Sandbox, StringComparison.OrdinalIgnoreCase)
            ? pairedTenantId
            : null;

    public async Task<bool> UpdatePreQuestionsAsync(
        Guid userId,
        Guid tenantId,
        string email,
        IReadOnlyList<PreQuestionAnswerDto> questions,
        CancellationToken cancellationToken = default)
    {
        if (email is null) throw new ArgumentNullException(nameof(email));
        var normalizedEmail = EmailText.Clean(email);
        if (string.IsNullOrEmpty(normalizedEmail))
            throw new ArgumentException("Email cannot be empty.", nameof(email));

        if (questions == null || questions.Count == 0)
            throw new ArgumentException("At least one question and answer is required.", nameof(questions));

        foreach (var item in questions)
        {
            if (string.IsNullOrWhiteSpace(item.Question))
                throw new ArgumentException("Each item must include a question.", nameof(questions));
            ValidateAnswer(item.Answer, nameof(questions));
        }

        var json = SerializeQuestions(questions);

        try
        {
            await using var context = await _catalogFactory.CreateDbContextAsync(cancellationToken);
            var row = await FindMembershipAsync(context, userId, tenantId, normalizedEmail, cancellationToken);
            if (row == null)
            {
                row = new UserTenant
                {
                    Id = Guid.NewGuid(),
                    Email = normalizedEmail,
                    TenantId = tenantId,
                    UserId = userId,
                    Role = "Business User",
                    CreatedAtUtc = DateTime.UtcNow,
                    PreQuestionsJson = json
                };
                context.UserTenants.Add(row);
            }
            else
            {
                row.PreQuestionsJson = json;
                row.Email = normalizedEmail;
                if (row.UserId == null)
                    row.UserId = userId;
            }

            await context.SaveChangesAsync(cancellationToken);
            return true;
        }
        catch (PostgresException ex) when (ex.SqlState == SqlErrorInvalidObjectName)
        {
            return false;
        }
    }

    private static async Task<UserTenant?> FindMembershipAsync(
        CatalogDbContext context,
        Guid userId,
        Guid tenantId,
        string email,
        CancellationToken cancellationToken)
    {
        var byUserId = await context.UserTenants
            .FirstOrDefaultAsync(ut => ut.TenantId == tenantId && ut.UserId == userId, cancellationToken);
        if (byUserId != null)
            return byUserId;

        var byEmail = await context.UserTenants
            .FirstOrDefaultAsync(ut => ut.TenantId == tenantId && ut.Email.ToLower() == email.ToLower(), cancellationToken);
        if (byEmail == null)
            return null;

        if (byEmail.UserId == null)
            byEmail.UserId = userId;

        return byEmail;
    }

    private static string SerializeQuestions(IReadOnlyList<PreQuestionAnswerDto> questions)
    {
        var payload = questions
            .Select(q => new PreQuestionAnswerDto(q.Question.Trim(), q.Answer.Clone()))
            .ToList();

        return JsonSerializer.Serialize(payload, JsonOptions);
    }

    private static IReadOnlyList<PreQuestionAnswerDto> DeserializeQuestions(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return Array.Empty<PreQuestionAnswerDto>();

        try
        {
            var items = JsonSerializer.Deserialize<List<PreQuestionAnswerDto>>(json, JsonOptions);
            return items ?? new List<PreQuestionAnswerDto>();
        }
        catch (JsonException)
        {
            return Array.Empty<PreQuestionAnswerDto>();
        }
    }

    private static void ValidateAnswer(JsonElement answer, string paramName)
    {
        switch (answer.ValueKind)
        {
            case JsonValueKind.String:
            case JsonValueKind.Null:
            case JsonValueKind.Undefined:
                // Skip sends an empty answer; store it and do not fail.
                return;
            case JsonValueKind.Array:
                foreach (var item in answer.EnumerateArray())
                {
                    if (item.ValueKind == JsonValueKind.Null || item.ValueKind == JsonValueKind.Undefined)
                        continue;
                    if (item.ValueKind != JsonValueKind.String)
                        throw new ArgumentException("Answer arrays must contain only string values.", paramName);
                }
                return;
            default:
                throw new ArgumentException("Each answer must be a string, an array of strings, or empty when skipped.", paramName);
        }
    }
}
