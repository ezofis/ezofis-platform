using System.Security.Cryptography;
using Npgsql;
using Parquet;
using Parquet.Schema;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>
/// Writes one monthly partition of the log database to a Parquet file, 100,000 rows per row group, streaming (one row
/// group in memory at a time). Numbers, booleans and times keep their type; every other column (uuid, jsonb, inet, text)
/// is written as text.
/// </summary>
public static class ParquetPartitionExporter
{
    public const int RowGroupSize = 100_000;

    public static async Task<long> ExportAsync(NpgsqlConnection conn, string partition, string localFile, CancellationToken ct,
        NpgsqlTransaction? tx = null)
    {
        var columns = await ColumnsAsync(conn, partition, tx, ct);
        if (columns.Count == 0)
            throw new InvalidOperationException($"Partition audit.{partition} has no columns or does not exist.");

        var select = string.Join(", ", columns.Select(c => c.Native ? Quote(c.Name) : $"{Quote(c.Name)}::text"));
        var schema = new ParquetSchema(columns.Select(c => (Field)c.Buffer.Field));
        long rows = 0;

        await using var file = File.Create(localFile);
        await using (var writer = await ParquetWriter.CreateAsync(schema, file,
                         new ParquetOptions { CompressionMethod = CompressionMethod.Zstd }, cancellationToken: ct))
        {
            await using var cmd = new NpgsqlCommand($"SELECT {select} FROM audit.{Quote(partition)}", conn, tx) { CommandTimeout = 0 };
            await using var reader = await cmd.ExecuteReaderAsync(System.Data.CommandBehavior.SequentialAccess, ct);
            var inGroup = 0;
            while (await reader.ReadAsync(ct))
            {
                for (var i = 0; i < columns.Count; i++)
                    columns[i].Buffer.Add(reader, i);
                rows++;
                if (++inGroup == RowGroupSize)
                {
                    await FlushAsync(writer, columns);
                    inGroup = 0;
                }
            }
            if (inGroup > 0 || rows == 0)
                await FlushAsync(writer, columns);
        }
        return rows;
    }

    /// <summary>Rows in a Parquet file (sum of its row groups).</summary>
    public static async Task<long> CountRowsAsync(string localFile, CancellationToken ct)
    {
        await using var file = File.OpenRead(localFile);
        await using var reader = await ParquetReader.CreateAsync(file, cancellationToken: ct);
        long rows = 0;
        for (var i = 0; i < reader.RowGroupCount; i++)
        {
            using var group = reader.OpenRowGroupReader(i);
            rows += group.RowCount;
        }
        return rows;
    }

    public static async Task<string> Sha256Async(string localFile, CancellationToken ct)
    {
        await using var file = File.OpenRead(localFile);
        return Convert.ToHexStringLower(await SHA256.HashDataAsync(file, ct));
    }

    private static async Task FlushAsync(ParquetWriter writer, List<Column> columns)
    {
        using var group = writer.CreateRowGroup();
        foreach (var c in columns)
        {
            await c.Buffer.WriteAsync(group);
            c.Buffer.Clear();
        }
    }

    private static string Quote(string identifier) => "\"" + identifier.Replace("\"", "\"\"") + "\"";

    private sealed record Column(string Name, bool Native, ColumnBuffer Buffer);

    private static async Task<List<Column>> ColumnsAsync(NpgsqlConnection conn, string partition, NpgsqlTransaction? tx, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            """
            SELECT a.attname, t.typname
            FROM pg_attribute a
            JOIN pg_type t ON t.oid = a.atttypid
            WHERE a.attrelid = to_regclass('audit.' || quote_ident(@p)) AND a.attnum > 0 AND NOT a.attisdropped
            ORDER BY a.attnum
            """, conn, tx);
        cmd.Parameters.AddWithValue("p", partition);
        var list = new List<Column>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            var name = r.GetString(0);
            ColumnBuffer? native = r.GetString(1) switch
            {
                "int2" => new StructBuffer<short>(name),
                "int4" => new StructBuffer<int>(name),
                "int8" => new StructBuffer<long>(name),
                "numeric" => new StructBuffer<decimal>(name),
                "float4" => new StructBuffer<float>(name),
                "float8" => new StructBuffer<double>(name),
                "bool" => new StructBuffer<bool>(name),
                "timestamptz" or "timestamp" => new StructBuffer<DateTime>(name),
                _ => null,
            };
            list.Add(new Column(name, native is not null, native ?? new TextBuffer(name)));
        }
        return list;
    }

    private abstract class ColumnBuffer
    {
        public abstract DataField Field { get; }
        public abstract void Add(NpgsqlDataReader reader, int ordinal);
        public abstract Task WriteAsync(ParquetRowGroupWriter group);
        public abstract void Clear();
    }

    private sealed class StructBuffer<T>(string name) : ColumnBuffer where T : struct
    {
        private readonly List<T?> _values = new(1024);
        public override DataField Field { get; } = new DataField<T?>(name);
        public override void Add(NpgsqlDataReader reader, int ordinal) =>
            _values.Add(reader.IsDBNull(ordinal) ? null : reader.GetFieldValue<T>(ordinal));
        public override Task WriteAsync(ParquetRowGroupWriter group) =>
            group.WriteAsync<T>(Field, new ReadOnlyMemory<T?>(_values.ToArray()));
        public override void Clear() => _values.Clear();
    }

    private sealed class TextBuffer(string name) : ColumnBuffer
    {
        private readonly List<string> _values = new(1024);
        public override DataField Field { get; } = new DataField<string>(name, true);
        public override void Add(NpgsqlDataReader reader, int ordinal) =>
            _values.Add(reader.IsDBNull(ordinal) ? null! : reader.GetString(ordinal));
        public override Task WriteAsync(ParquetRowGroupWriter group) => group.WriteAsync(Field, _values);
        public override void Clear() => _values.Clear();
    }
}
