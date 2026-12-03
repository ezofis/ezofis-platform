using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;

namespace SaaSApp.Repository.Infrastructure.Storage.Share;

/// <summary>
/// "Protect documents" on an on-premise share: files are stored AES-256-CTR encrypted, so they can only be opened
/// through EZOFIS. CTR keeps random access: the viewer still reads any byte range without decrypting the whole file.
/// <para>
/// File layout: 4-byte magic <c>EZS1</c> + 16-byte random IV, then the encrypted bytes (same length as the plain file).
/// The key is SHA-256 of the connector's <c>encryptionSecret</c> (stored encrypted in the connector settings).
/// Files written before protection was turned on have no header and are read as they are.
/// </para>
/// </summary>
internal sealed class ShareFileCipher
{
    public const int HeaderLength = 20;
    private static readonly byte[] Magic = "EZS1"u8.ToArray();

    private readonly byte[] _key;

    public ShareFileCipher(string secret)
    {
        if (string.IsNullOrWhiteSpace(secret))
            throw new InvalidOperationException("Protect documents is on, but the share has no encryption key.");
        _key = SHA256.HashData(Encoding.UTF8.GetBytes(secret));
    }

    /// <summary>True when <paramref name="header"/> (the file's first bytes) starts with the protected-file magic.</summary>
    public static bool IsProtected(ReadOnlySpan<byte> header) =>
        header.Length >= HeaderLength && header[..Magic.Length].SequenceEqual(Magic);

    /// <summary>A read-only stream of header + encrypted <paramref name="plain"/>, encrypted as it is read.</summary>
    public Stream EncryptingStream(Stream plain)
    {
        var iv = RandomNumberGenerator.GetBytes(16);
        var header = new byte[HeaderLength];
        Magic.CopyTo(header, 0);
        iv.CopyTo(header, Magic.Length);
        return new EncryptStream(header, plain, new CtrTransform(_key, iv));
    }

    /// <summary>Decrypts <paramref name="data"/>, which starts at <paramref name="plainOffset"/> of the plain file.</summary>
    public void Decrypt(ReadOnlySpan<byte> header, Span<byte> data, long plainOffset)
    {
        var iv = header.Slice(Magic.Length, 16).ToArray();
        new CtrTransform(_key, iv).Apply(data, plainOffset);
    }

    /// <summary>AES-CTR keystream: counter block = IV + block index (big-endian, low 64 bits).</summary>
    private sealed class CtrTransform
    {
        private readonly Aes _aes;
        private readonly byte[] _iv;

        public CtrTransform(byte[] key, byte[] iv)
        {
            _aes = Aes.Create();
            _aes.Key = key;
            _iv = iv;
        }

        public void Apply(Span<byte> data, long offset)
        {
            var counter = new byte[16];
            var keystream = new byte[16];
            var block = offset / 16;
            var skip = (int)(offset % 16);
            var position = 0;
            while (position < data.Length)
            {
                _iv.CopyTo(counter, 0);
                var low = BinaryPrimitives.ReadUInt64BigEndian(counter.AsSpan(8)) + (ulong)block;
                BinaryPrimitives.WriteUInt64BigEndian(counter.AsSpan(8), low);
                _aes.EncryptEcb(counter, keystream, PaddingMode.None);

                for (var i = skip; i < 16 && position < data.Length; i++, position++)
                    data[position] ^= keystream[i];
                skip = 0;
                block++;
            }
        }
    }

    private sealed class EncryptStream : Stream
    {
        private readonly byte[] _header;
        private readonly Stream _plain;
        private readonly CtrTransform _ctr;
        private long _position;

        public EncryptStream(byte[] header, Stream plain, CtrTransform ctr)
        {
            _header = header;
            _plain = plain;
            _ctr = ctr;
        }

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => _position; set => throw new NotSupportedException(); }

        public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

        public override int Read(Span<byte> buffer)
        {
            if (_position < HeaderLength)
            {
                var n = (int)Math.Min(buffer.Length, HeaderLength - _position);
                _header.AsSpan((int)_position, n).CopyTo(buffer);
                _position += n;
                return n;
            }

            var read = _plain.Read(buffer);
            if (read > 0)
            {
                _ctr.Apply(buffer[..read], _position - HeaderLength);
                _position += read;
            }
            return read;
        }

        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
