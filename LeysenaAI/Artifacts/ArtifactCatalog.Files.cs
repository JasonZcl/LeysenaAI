using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace LeysenaAI;

internal sealed partial class ArtifactCatalog
{
    internal const int MaxCharacters = 256_000;
    private const int MaxCacheBytes = 32 * 1024 * 1024;
    private const int HeaderBytes = SHA256.HashSizeInBytes;
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private readonly Lock _cacheGate = new();
    private readonly HashSet<string> _invalidCache = [];

    private static byte[] Encode(string text)
    {
        try { return Utf8.GetBytes(text); }
        catch (EncoderFallbackException) { throw new AssistantException("内容包含无法保存的字符。"); }
    }

    // IDs may come from remote tools. Only SHA-256 hex strings become filenames.
    private static string Key(string id) => !string.IsNullOrWhiteSpace(id) && id.Length <= 8192
        ? Convert.ToHexString(SHA256.HashData(Encode(id))) : throw new AssistantException("成果标识无效。");

    private static bool IsDigest(string? value) => value is { Length: 64 } && value.All(char.IsAsciiHexDigitUpper);
    private string VersionPath(string digest) => Path.Combine(_directory, "versions", digest + ".txt");
    private string CachePath(string id) => Path.Combine(_directory, "cache", Key(id) + ".bin");

    internal static string ReadRevision(string path, string digest)
    {
        try
        {
            using var file = File.OpenRead(path);
            if (file.Length is <= 0 or > MaxCharacters * 3) throw new InvalidDataException();
            var bytes = new byte[(int)file.Length];
            file.ReadExactly(bytes);
            if (Convert.ToHexString(SHA256.HashData(bytes)) != digest) throw new InvalidDataException();
            var text = Utf8.GetString(bytes);
            if (text.Length > MaxCharacters) throw new InvalidDataException();
            return text;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or ArgumentException)
        {
            throw new AssistantException("此版本文件缺失、损坏或无法读取，请选择其他版本。");
        }
    }

    private static void WriteBody(string path, byte[] data, string digest, CancellationToken token)
    {
        var exists = File.Exists(path);
        if (exists)
        {
            using var file = File.OpenRead(path);
            if (file.Length == data.Length && Convert.ToHexString(SHA256.HashData(file)) == digest) return;
        }
        WriteAtomic(path, file => file.Write(data), token, preserveOriginal: exists);
    }

    internal bool IsCached(string id)
    {
        var path = CachePath(id);
        lock (_cacheGate)
        {
            if (_invalidCache.Contains(path)) return false;
            var file = new FileInfo(path);
            return file.Exists && file.Length is > HeaderBytes and <= HeaderBytes + MaxCacheBytes;
        }
    }

    internal Task CacheAsync(string id, byte[] data, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (data is not { Length: > 0 and <= MaxCacheBytes })
            throw new AssistantException("成果文件为空或超过 32 MB，无法缓存。");
        var path = CachePath(id);
        return Task.Run(() =>
        {
            var digest = SHA256.HashData(data);
            WriteAtomic(path, file =>
            {
                file.Write(digest);
                file.Write(data);
            }, token, publicationGate: _cacheGate, invalidFiles: _invalidCache);
        }, token);
    }

    internal async Task<byte[]> ReadCacheAsync(string id, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var path = CachePath(id);
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete,
            8192, FileOptions.Asynchronous | FileOptions.SequentialScan);
        if (file.Length is > HeaderBytes and <= HeaderBytes + MaxCacheBytes)
        {
            var digest = new byte[HeaderBytes];
            var bytes = new byte[(int)file.Length - HeaderBytes];
            await file.ReadExactlyAsync(digest, token).ConfigureAwait(false);
            await file.ReadExactlyAsync(bytes, token).ConfigureAwait(false);
            if (SHA256.HashData(bytes).AsSpan().SequenceEqual(digest)) return bytes;
        }
        lock (_cacheGate) _invalidCache.Add(path);
        throw new AssistantException("本地成果文件已损坏，请重新下载。");
    }

    // Stage next to the target so publishing is a same-volume rename. No partially
    // written manifest, version body or download becomes visible to readers.
    private static void WriteAtomic(string path, Action<FileStream> write, CancellationToken token,
        bool preserveOriginal = false, Lock? publicationGate = null, HashSet<string>? invalidFiles = null)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temp = path + $".{Guid.NewGuid():N}.tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                write(stream);
                stream.Flush(flushToDisk: true);
            }
            if (publicationGate == null) Publish();
            else lock (publicationGate) Publish();
        }
        finally
        {
            try { File.Delete(temp); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        }

        void Publish()
        {
            token.ThrowIfCancellationRequested();
            if ((preserveOriginal || invalidFiles?.Contains(path) == true) && File.Exists(path))
                File.Replace(temp, path, path + $".{Guid.NewGuid():N}.bak");
            else
                File.Move(temp, path, overwrite: true);
            invalidFiles?.Remove(path);
        }
    }
}
