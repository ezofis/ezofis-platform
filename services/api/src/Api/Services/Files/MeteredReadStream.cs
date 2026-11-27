using System.Security.Cryptography;

namespace SaaSApp.Api.Services.Files;

/// <summary>Thrown by <see cref="MeteredReadStream"/> when more bytes arrive than were declared.</summary>
public sealed class UploadTooLargeException : IOException
{
    public UploadTooLargeException(long limit)
        : base($"More than the declared {limit} bytes were sent.")
    {
        Limit = limit;
    }

    public long Limit { get; }
}

/// <summary>
/// Reads an upload body: counts the bytes, hashes them (SHA-256) and stops with <see cref="UploadTooLargeException"/> as
/// soon as one byte more than <c>limit</c> arrives, so an oversized body is never stored in full.
/// </summary>
public sealed class MeteredReadStream : Stream
{
    private readonly Stream _inner;
    private readonly long _limit;
    private readonly IncrementalHash? _hash;

    public MeteredReadStream(Stream inner, long limit, bool hash)
    {
        _inner = inner;
        _limit = limit;
        _hash = hash ? IncrementalHash.CreateHash(HashAlgorithmName.SHA256) : null;
    }

    public long BytesRead { get; private set; }

    /// <summary>Lower-case hex SHA-256 of what was read (only when hashing was asked for).</summary>
    public string? Sha256Hex() => _hash is null ? null : Convert.ToHexString(_hash.GetHashAndReset()).ToLowerInvariant();

    public override bool CanRead => true;
    public override bool CanSeek => false;
    public override bool CanWrite => false;
    public override long Length => throw new NotSupportedException();
    public override long Position { get => BytesRead; set => throw new NotSupportedException(); }

    public override int Read(byte[] buffer, int offset, int count) => Count(buffer.AsSpan(offset, _inner.Read(buffer, offset, count)));

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
    {
        var n = await _inner.ReadAsync(buffer, cancellationToken);
        return Count(buffer.Span[..n]);
    }

    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
        ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

    private int Count(ReadOnlySpan<byte> read)
    {
        BytesRead += read.Length;
        if (BytesRead > _limit)
            throw new UploadTooLargeException(_limit);
        _hash?.AppendData(read);
        return read.Length;
    }

    public override void Flush() { }
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    protected override void Dispose(bool disposing)
    {
        if (disposing)
            _hash?.Dispose();
        base.Dispose(disposing);
    }
}
