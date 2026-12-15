using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace SaaSApp.MultiTenancy;

/// <summary>Who is making the current change, for the Audit &amp; Logs row-change triggers in the tenant DB.</summary>
public sealed record AuditSessionValues(string? UserId, string? UserName, string? UserEmail, string? CorrelationId);

/// <summary>
/// The person behind the current write request, or null (reads, signed-out calls, background jobs, or
/// Audit &amp; Logs switched off). Rows changed without it are recorded as done by the system.
/// </summary>
public interface IAuditSession
{
    AuditSessionValues? Current { get; }
}

/// <summary>
/// Sets the <c>ezofis.*</c> session settings the triggers read. They last until the connection goes back to the pool,
/// where Npgsql resets them (DISCARD ALL), so they never leak to the next request.
/// </summary>
public static class AuditSessionSql
{
    public static async Task ApplyAsync(DbConnection connection, AuditSessionValues values, CancellationToken cancellationToken = default)
    {
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT set_config('ezofis.user_id', @uid, false),
                   set_config('ezofis.user_name', @uname, false),
                   set_config('ezofis.user_email', @uemail, false),
                   set_config('ezofis.correlation_id', @cid, false)
            """;
        Add(command, "uid", values.UserId);
        Add(command, "uname", values.UserName);
        Add(command, "uemail", values.UserEmail);
        Add(command, "cid", values.CorrelationId);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    public static void Apply(DbConnection connection, AuditSessionValues values)
    {
        using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT set_config('ezofis.user_id', @uid, false),
                   set_config('ezofis.user_name', @uname, false),
                   set_config('ezofis.user_email', @uemail, false),
                   set_config('ezofis.correlation_id', @cid, false)
            """;
        Add(command, "uid", values.UserId);
        Add(command, "uname", values.UserName);
        Add(command, "uemail", values.UserEmail);
        Add(command, "cid", values.CorrelationId);
        command.ExecuteNonQuery();
    }

    /// <summary>
    /// Bulk copies (sandbox copy, push to App): the triggers skip this connection's changes. Record one event instead.
    /// </summary>
    public static async Task AuditOffAsync(DbConnection connection, CancellationToken cancellationToken = default)
    {
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT set_config('ezofis.audit_off', '1', false)";
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static void Add(DbCommand command, string name, string? value)
    {
        var p = command.CreateParameter();
        p.ParameterName = name;
        p.Value = Cut(value) ?? string.Empty;
        command.Parameters.Add(p);
    }

    private static string? Cut(string? value) => value is null || value.Length <= 256 ? value : value[..256];
}

/// <summary>EF Core: applies <see cref="IAuditSession"/> each time a tenant DbContext opens its connection.</summary>
public sealed class AuditSessionConnectionInterceptor : DbConnectionInterceptor
{
    private readonly IAuditSession _session;

    public AuditSessionConnectionInterceptor(IAuditSession session) => _session = session;

    public override void ConnectionOpened(DbConnection connection, ConnectionEndEventData eventData)
    {
        if (_session.Current is { } values)
            AuditSessionSql.Apply(connection, values);
    }

    public override async Task ConnectionOpenedAsync(
        DbConnection connection,
        ConnectionEndEventData eventData,
        CancellationToken cancellationToken = default)
    {
        if (_session.Current is { } values)
            await AuditSessionSql.ApplyAsync(connection, values, cancellationToken);
    }
}
