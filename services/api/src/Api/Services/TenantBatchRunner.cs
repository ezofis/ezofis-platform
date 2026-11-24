using System.Text.RegularExpressions;
using Npgsql;

namespace SaaSApp.Api.Services;

/// <summary>Settings of the staff "all tenants" runs. Config section <c>AdminTenantRun</c>.</summary>
public sealed class TenantBatchOptions
{
    /// <summary>Pause between two tenants (ms). Default 200.</summary>
    public int PauseBetweenTenantsMs { get; set; } = 200;

    /// <summary>How many times one tenant is retried after a connection-slot / pool-exhausted error. Default 3.</summary>
    public int MaxRetries { get; set; } = 3;

    /// <summary>First retry wait (ms); doubles each retry. Default 1000.</summary>
    public int RetryBaseDelayMs { get; set; } = 1000;

    public static TenantBatchOptions From(Microsoft.Extensions.Configuration.IConfiguration? configuration)
    {
        var options = new TenantBatchOptions();
        configuration?.GetSection("AdminTenantRun").Bind(options);
        options.PauseBetweenTenantsMs = Math.Clamp(options.PauseBetweenTenantsMs, 0, 60_000);
        options.MaxRetries = Math.Clamp(options.MaxRetries, 0, 10);
        options.RetryBaseDelayMs = Math.Clamp(options.RetryBaseDelayMs, 0, 60_000);
        return options;
    }
}

public sealed record TenantBatchItem(Guid Id, string? Name, string ConnectionString);

/// <summary>Why a tenant failed: the exception type and a short message with connection details removed.</summary>
public sealed record TenantBatchError(string Type, string Message, string? SqlState);

public sealed record TenantBatchOutcome<T>(
    Guid TenantId,
    string? TenantName,
    T? Result,
    TenantBatchError? Error,
    int Attempts)
{
    public bool Failed => Error != null;
}

public sealed record TenantBatchSummary<T>(
    int Processed,
    int Succeeded,
    int Retried,
    int Failed,
    IReadOnlyList<TenantBatchOutcome<T>> Outcomes);

/// <summary>
/// Runs an operation over tenants strictly one at a time, safe for a small database server:
/// no parallelism, a pause between tenants, a tenant database is opened without connection pooling
/// (so its connections are closed when the tenant is done and shared pools used by live requests are never touched),
/// a retry with backoff on "too many connections" (53300) / pool-exhausted errors, and a per-tenant error
/// instead of aborting the run.
/// </summary>
public sealed class TenantBatchRunner
{
    private static readonly Regex SecretPair = new(
        @"(password|pwd|host|server|username|user id|uid|port|database)\s*=\s*[^;\s]*",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private readonly TenantBatchOptions _options;
    private readonly Func<TimeSpan, CancellationToken, Task> _delay;

    public TenantBatchRunner(TenantBatchOptions? options = null, Func<TimeSpan, CancellationToken, Task>? delay = null)
    {
        _options = options ?? new TenantBatchOptions();
        _delay = delay ?? ((span, ct) => span <= TimeSpan.Zero ? Task.CompletedTask : Task.Delay(span, ct));
    }

    /// <summary>Connection string for an admin run: same database, own (disabled) pool.</summary>
    public static string WithoutPooling(string connectionString)
    {
        try
        {
            var builder = new NpgsqlConnectionStringBuilder(connectionString) { Pooling = false };
            return builder.ConnectionString;
        }
        catch (ArgumentException)
        {
            return connectionString;
        }
    }

    /// <summary>Parses <c>a,b,c</c>. Returns false (and the offending text) when one piece is not a Guid.</summary>
    public static bool TryParseTenantIds(string? csv, out HashSet<Guid>? ids, out string? invalid)
    {
        ids = null;
        invalid = null;
        if (string.IsNullOrWhiteSpace(csv))
            return true;

        var set = new HashSet<Guid>();
        foreach (var piece in csv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (!Guid.TryParse(piece, out var id))
            {
                invalid = piece.Length > 40 ? piece[..40] : piece;
                return false;
            }
            set.Add(id);
        }

        ids = set.Count == 0 ? null : set;
        return true;
    }

    public async Task<TenantBatchSummary<T>> RunAsync<T>(
        IReadOnlyList<TenantBatchItem> tenants,
        Func<TenantBatchItem, string, CancellationToken, Task<T?>> operation,
        CancellationToken cancellationToken)
    {
        var outcomes = new List<TenantBatchOutcome<T>>(tenants.Count);
        int retried = 0;

        for (var i = 0; i < tenants.Count; i++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (i > 0)
                await _delay(TimeSpan.FromMilliseconds(_options.PauseBetweenTenantsMs), cancellationToken);

            var tenant = tenants[i];
            var connectionString = WithoutPooling(tenant.ConnectionString);
            var attempts = 0;
            while (true)
            {
                attempts++;
                try
                {
                    var result = await operation(tenant, connectionString, cancellationToken);
                    outcomes.Add(new TenantBatchOutcome<T>(tenant.Id, tenant.Name, result, null, attempts));
                    break;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    if (IsTransientConnectionError(ex) && attempts <= _options.MaxRetries)
                    {
                        var wait = TimeSpan.FromMilliseconds(_options.RetryBaseDelayMs * Math.Pow(2, attempts - 1));
                        await _delay(wait, cancellationToken);
                        continue;
                    }

                    outcomes.Add(new TenantBatchOutcome<T>(tenant.Id, tenant.Name, default, Describe(ex), attempts));
                    break;
                }
            }

            if (attempts > 1)
                retried++;
        }

        var failed = outcomes.Count(o => o.Failed);
        return new TenantBatchSummary<T>(outcomes.Count, outcomes.Count - failed, retried, failed, outcomes);
    }

    /// <summary>Postgres 53300 (too many connections) or an exhausted Npgsql pool, anywhere in the exception chain.</summary>
    public static bool IsTransientConnectionError(Exception ex)
    {
        for (var e = ex; e != null; e = e.InnerException)
        {
            if (e is PostgresException pg && pg.SqlState == "53300")
                return true;
            if (e is PostgresException pg2 && pg2.SqlState == "57P03") // cannot connect now
                return true;
            var message = e.Message ?? string.Empty;
            if (message.Contains("connection pool has been exhausted", StringComparison.OrdinalIgnoreCase)
                || message.Contains("remaining connection slots", StringComparison.OrdinalIgnoreCase)
                || message.Contains("too many clients", StringComparison.OrdinalIgnoreCase))
                return true;
        }

        return false;
    }

    public static TenantBatchError Describe(Exception ex)
    {
        string? sqlState = null;
        for (var e = ex; e != null; e = e.InnerException)
        {
            if (e is PostgresException pg)
            {
                sqlState = pg.SqlState;
                break;
            }
        }

        var message = SecretPair.Replace(ex.Message ?? string.Empty, m => m.Value.Split('=')[0].Trim() + "=***");
        message = message.Replace('\r', ' ').Replace('\n', ' ');
        if (message.Length > 160)
            message = message[..160];
        return new TenantBatchError(ex.GetType().Name, message, sqlState);
    }
}
