using Microsoft.EntityFrameworkCore;
using Npgsql;
using SaaSApp.Catalog.Persistence;
using SaaSApp.SharedKernel.Text;

namespace SaaSApp.Catalog;

/// <summary>
/// The username (<c>users.Users.LoginName</c>) of a tenant user, kept on <c>catalog.UserTenants."LoginName"</c> so sign-in can
/// find the user's organizations by username as well as by email.
/// The column is added by <c>scripts/2026-12-07_catalog_usertenants_loginname.sql</c>. It is not mapped on the EF entity, so
/// every other catalog query keeps working before the script has run; here a missing column just means "no usernames yet".
/// </summary>
public static class UserTenantLoginNames
{
    /// <summary>Trimmed username, or null when empty.</summary>
    public static string? Normalize(string? loginName) =>
        string.IsNullOrWhiteSpace(loginName) ? null : EmailText.Clean(loginName) is { Length: > 0 } clean ? clean : null;

    /// <summary>Ids of the <c>UserTenants</c> rows whose username is <paramref name="loginName"/> (case ignored).</summary>
    public static async Task<List<Guid>> FindMembershipIdsAsync(
        CatalogDbContext context,
        string loginName,
        CancellationToken cancellationToken)
    {
        var value = Normalize(loginName)?.ToLowerInvariant();
        if (value == null)
            return new List<Guid>();

        try
        {
            return await context.Database
                .SqlQuery<Guid>($"""SELECT "Id" AS "Value" FROM catalog."UserTenants" WHERE lower("LoginName") = {value}""")
                .ToListAsync(cancellationToken);
        }
        catch (PostgresException ex) when (IsMissingSchema(ex))
        {
            return new List<Guid>();
        }
    }

    /// <summary>
    /// Saves the username on the user's membership row of <paramref name="tenantId"/> (matched by user id, or by email for
    /// older rows without one). A null or empty <paramref name="loginName"/> clears it. Returns false when the column is missing.
    /// </summary>
    public static async Task<bool> SetAsync(
        CatalogDbContext context,
        Guid tenantId,
        Guid userId,
        string? email,
        string? loginName,
        CancellationToken cancellationToken)
    {
        var value = Normalize(loginName);
        var emailLower = string.IsNullOrWhiteSpace(email) ? "" : EmailText.Clean(email).ToLowerInvariant();
        try
        {
            await context.Database.ExecuteSqlInterpolatedAsync(
                $"""
                UPDATE catalog."UserTenants" SET "LoginName" = {value}
                WHERE "TenantId" = {tenantId}
                  AND ("UserId" = {userId} OR ("UserId" IS NULL AND lower("Email") = {emailLower}))
                  AND "LoginName" IS DISTINCT FROM {value}
                """,
                cancellationToken);
            return true;
        }
        catch (PostgresException ex) when (IsMissingSchema(ex))
        {
            return false;
        }
    }

    private static bool IsMissingSchema(PostgresException ex) =>
        ex.SqlState is PostgresErrorCodes.UndefinedColumn or PostgresErrorCodes.UndefinedTable;
}
