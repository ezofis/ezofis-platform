using Npgsql;

namespace SaaSApp.Catalog;

/// <summary>
/// Recognises errors that mean "the database server or pool is full right now", not a bug in the query.
/// Small Azure Postgres tiers have about 50 slots, so callers may retry these once or answer 503.
/// </summary>
public static class TransientConnectionErrors
{
    /// <summary>Postgres 53300 (too many connections), 57P03 (cannot connect now) or an exhausted Npgsql pool, anywhere in the exception chain.</summary>
    public static bool IsTransient(Exception? ex)
    {
        for (var e = ex; e != null; e = e.InnerException)
        {
            if (e is PostgresException pg && (pg.SqlState == "53300" || pg.SqlState == "57P03"))
                return true;
            var message = e.Message ?? string.Empty;
            if (message.Contains("connection pool has been exhausted", StringComparison.OrdinalIgnoreCase)
                || message.Contains("remaining connection slots", StringComparison.OrdinalIgnoreCase)
                || message.Contains("too many clients", StringComparison.OrdinalIgnoreCase))
                return true;
        }

        return false;
    }
}
