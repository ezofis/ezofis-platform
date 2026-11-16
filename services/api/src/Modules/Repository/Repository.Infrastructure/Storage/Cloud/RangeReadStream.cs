namespace SaaSApp.Repository.Infrastructure.Storage.Cloud;

/// <summary>
/// Read-only, seekable stream over ranged reads of a cloud file of known length. FileStreamResult can then answer
/// HTTP Range requests by seeking, like the Azure blob stream does, so the viewer never downloads the whole file.
/// </summary>
internal sealed class RangeReadStream : Stream
{
    /// <summary>Matches the blob read-ahead buffer: the viewer asks for 512 KB ranges.</summary>
    internal const int ChunkSize = 1024 * 1024;

    private readonly long _length;
    private readonly Func<long, int, CancellationToken, Task<byte[]>> _fetch;
    private long _position;
    private byte[] _buffer = [];
    private long _bufferStart = -1;

    public RangeReadStream(long length, Func<long, int, CancellationToken, Task<byte[]>> fetch)
    {
        _length = length;
        _fetch = fetch;
    }

    public override bool CanRead => true;
    public override bool CanSeek => true;
    public override bool CanWrite => false;
    public override long Length => _length;

    public override long Position
    {
        get => _position;
        set => Seek(value, SeekOrigin.Begin);
    }

    public override async ValueTask<int> ReadAsync(Memory<byte> destination, CancellationToken cancellationToken = default)
    {
        if (_position >= _length || destination.Length == 0)
            return 0;

        if (_bufferStart < 0 || _position < _bufferStart || _position >= _bufferStart + _buffer.Length)
        {
            var count = (int)Math.Min(Math.Max(ChunkSize, destination.Length), _length - _position);
            _buffer = await _fetch(_position, count, cancellationToken);
            _bufferStart = _position;
            if (_buffer.Length == 0)
                return 0;
        }

        var offsetInBuffer = (int)(_position - _bufferStart);
        var n = Math.Min(destination.Length, _buffer.Length - offsetInBuffer);
        _buffer.AsMemory(offsetInBuffer, n).CopyTo(destination);
        _position += n;
        return n;
    }

    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
        ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

    public override int Read(byte[] buffer, int offset, int count) =>
        ReadAsync(buffer.AsMemory(offset, count)).AsTask().GetAwaiter().GetResult();

    public override long Seek(long offset, SeekOrigin origin)
    {
        var target = origin switch
        {
            SeekOrigin.Begin => offset,
            SeekOrigin.Current => _position + offset,
            SeekOrigin.End => _length + offset,
            _ => throw new ArgumentOutOfRangeException(nameof(origin))
        };
        if (target < 0)
            throw new IOException("Cannot seek before the start of the file.");
        _position = target;
        return _position;
    }

    public override void Flush() { }
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
}
