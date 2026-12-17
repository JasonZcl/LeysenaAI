using System.IO;

namespace LeysenaAI;

internal static class ArtifactExport
{
    internal static readonly string[] TextFormats = [.. OfficeFileType.All.Select(format => format.Extension), ".md", ".txt"];
    internal static string FilterEntry(string extension, string suffix)
    {
        var label = OfficeFileType.ForName("file" + extension)?.Label ??
            (extension switch { ".md" => "Markdown 文档", ".txt" => "纯文本", _ => "原格式" });
        return $"{label} (*{suffix})|*{suffix}";
    }
    private static readonly HashSet<string> DownloadFormats = new(StringComparer.OrdinalIgnoreCase)
    {
        ".zip", ".7z", ".rar", ".tar", ".gz", ".bz2", ".xz", ".tgz", ".bin",
        ".webp", ".tif", ".tiff", ".avif", ".heic", ".ico", ".mp3", ".wav", ".flac", ".m4a", ".ogg",
        ".mp4", ".webm", ".mov", ".avi", ".mkv", ".epub", ".odt", ".ods", ".odp", ".rtf"
    };

    internal static string[] Extensions(ArtifactItem item, int version)
    {
        var original = item.Extension;
        if (item.Picture || item.Kind == ArtifactKind.File) return [original];
        if (version > 1 && !ArtifactFormats.IsText("file" + original) && !TextFormats.Contains(original))
            return TextFormats.OrderByDescending(ext => ext == original + "x").ToArray();
        return new[] { original }.Concat(TextFormats).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    internal static string SafeStem(string raw)
    {
        var stem = ArtifactItem.FileStem(new string(raw.Where(c =>
            char.GetUnicodeCategory(c) != System.Globalization.UnicodeCategory.Format).ToArray()));
        if (stem.Split('.')[0].TrimEnd().ToUpperInvariant() is "CON" or "AUX" or "NUL" or "PRN" or "CONIN$" or "CONOUT$" or
            "COM¹" or "COM²" or "COM³" or "LPT¹" or "LPT²" or "LPT³" or
            "COM1" or "COM2" or "COM3" or "COM4" or "COM5" or "COM6" or "COM7" or "COM8" or "COM9" or
            "LPT1" or "LPT2" or "LPT3" or "LPT4" or "LPT5" or "LPT6" or "LPT7" or "LPT8" or "LPT9")
            stem = "_" + stem;
        return stem;
    }

    internal static string DefaultName(ArtifactItem item, string extension)
    {
        var stem = SafeStem(Path.GetFileNameWithoutExtension(item.Name));
        // Do not let a remote download name supply a directory, runnable suffix or deceptive direction override.
        extension = extension.ToLowerInvariant();
        if (extension.Length is < 2 or > 16 || extension[0] != '.' || !extension.Skip(1).All(char.IsAsciiLetterOrDigit))
            extension = item.Kind == ArtifactKind.Code ? ".txt" : ".bin";
        if (item.Remote != null && item.Kind == ArtifactKind.File && !DownloadFormats.Contains(extension))
            extension += ".bin";
        else if (item.Remote != null && extension is ".js" or ".jsx" or ".mjs" or ".cjs" or ".vbs" or ".ps1" or ".psm1"
            or ".cmd" or ".bat" or ".html" or ".htm" or ".py" or ".php" or ".sh" or ".bash" or ".zsh" or ".rb"
            or ".lua" or ".csx" or ".kts" or ".mdx" or ".xaml")
            extension += ".txt";
        return stem + extension;
    }

    internal static async Task<byte[]> BytesAsync(WorkspaceSession workspace, ArtifactItem item, int version,
        string extension, CancellationToken token, string? loadedText = null)
    {
        if (version == 1 && (item.OriginalText == null || item.LocalOfficeFile) && item.Extension == extension)
            return await workspace.ReadOriginalAsync(item, token);
        var text = loadedText ?? await workspace.ReadArtifactTextAsync(item, version, token);
        return await Task.Run(() => ArtifactFormats.FromText(Path.GetFileNameWithoutExtension(item.Name) + extension, text), token);
    }

    internal static async Task<(int Saved, string Error)> BatchAsync(WorkspaceSession workspace,
        IReadOnlyList<ArtifactItem> items, string folder, FileActivity activity)
    {
        var saved = 0;
        var error = "";
        for (int index = 0; index < items.Count; index++)
        {
            var item = items[index];
            activity.Token.ThrowIfCancellationRequested();
            activity.Report($"正在导出 {index + 1}/{items.Count} · {item.Name}");
            try
            {
                var extension = Extensions(item, item.VersionCount)[0];
                var bytes = await BytesAsync(workspace, item, item.VersionCount, extension, activity.Token);
                await WriteUniqueAsync(folder, DefaultName(item, extension), bytes, activity.Token);
                saved++;
            }
            catch (Exception e) when (ArtifactErrors.Expected(e))
            {
                if (error.Length == 0) error = $"{item.Name} · {ArtifactErrors.Describe(e)}";
            }
        }
        return (saved, error);
    }

    private static async Task WriteUniqueAsync(string folder, string name, byte[] data, CancellationToken token)
    {
        if (Path.GetFileName(name) != name || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
            throw new InvalidDataException("文件名无效。");
        var temp = Path.Combine(folder, $".leysena-{Guid.NewGuid():N}.tmp");
        try
        {
            await File.WriteAllBytesAsync(temp, data, token);
            for (int i = 1; ; i++)
            {
                token.ThrowIfCancellationRequested();
                var unique = i == 1 ? name : $"{Path.GetFileNameWithoutExtension(name)} ({i}){Path.GetExtension(name)}";
                var target = Path.Combine(folder, unique);
                try { File.Move(temp, target, overwrite: false); return; }
                catch (IOException) when (i < 10000 && (File.Exists(target) || Directory.Exists(target))) { }
            }
        }
        finally
        {
            try { File.Delete(temp); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
    }
}

internal static class ArtifactErrors
{
    internal static bool Expected(Exception e) => e is AssistantException or IOException or InvalidDataException or
        UnauthorizedAccessException or ArgumentException or NotSupportedException or InvalidOperationException or
        System.Net.Http.HttpRequestException or FormatException;
    internal static string Describe(Exception e) => e is AssistantException or InvalidDataException
        ? e.Message : "操作失败，请检查文件、连接和工作区权限。";
}
