using System.IO;
using System.Text;

namespace LeysenaAI;

// Preview() extracts text for editing and references. File viewers render the
// selected version's bytes independently and never activate embedded content.
internal static partial class ArtifactFormats
{
    private const int MaxFileBytes = 32 * 1024 * 1024;
    private const int MaxCharacters = 256_000;
    private const int MaxRows = 10_000;
    private const int MaxColumns = 256;
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private static readonly HashSet<string> TextExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".txt", ".md", ".markdown", ".mdx", ".csv", ".tsv", ".log", ".json", ".jsonl", ".xml", ".xaml",
        ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".properties", ".sql", ".html", ".htm", ".css",
        ".scss", ".less", ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".vue", ".svelte", ".py", ".pyi",
        ".cs", ".csx", ".csproj", ".sln", ".slnx", ".fs", ".vb", ".c", ".h", ".cpp", ".hpp", ".cc", ".cxx",
        ".java", ".kt", ".kts", ".scala", ".rs", ".go", ".dart", ".swift", ".m", ".r", ".php", ".rb", ".lua",
        ".sh", ".bash", ".zsh", ".ps1", ".psm1", ".bat", ".cmd", ".tex", ".diff", ".patch", ".graphql", ".razor"
    };

    internal static bool IsText(string fileName) => TextExtensions.Contains(Path.GetExtension(fileName)) ||
        Path.GetFileName(fileName).ToLowerInvariant() is "makefile" or "dockerfile" or ".gitignore";

    internal static string Preview(string fileName, byte[] data)
    {
        if (data.Length is 0 or > MaxFileBytes)
            throw new InvalidDataException("文件为空或超过 32 MB，无法预览。");
        try
        {
            var extension = Path.GetExtension(fileName).ToLowerInvariant();
            var text = extension switch
            {
                ".docx" or ".xlsx" or ".pptx" => OfficePreview(extension, data),
                ".pdf" => PdfPreview(data),
                _ when IsText(fileName) => Decode(data),
                _ => throw new InvalidDataException("此格式暂不支持预览，请下载原文件查看。")
            };
            CheckText(text);
            return text;
        }
        catch (InvalidDataException) { throw; }
        catch (Exception e) when (e is not (OutOfMemoryException or OperationCanceledException))
        {
            throw new InvalidDataException("无法提取正文，请检查文件是否完整、已解密或编码正确。", e);
        }
    }

    internal static byte[] FromText(string fileName, string text)
    {
        var extension = Path.GetExtension(fileName).ToLowerInvariant();
        try
        {
            // Native source and Markdown exports remain byte-for-byte UTF-8,
            // including whitespace and line endings in long, edited snippets.
            if (extension != ".csv" && IsText(fileName))
            {
                CheckLength(text.Length);
                if (text.Contains('\0')) throw new InvalidDataException("正文包含无效字符。");
                return Utf8.GetBytes(text);
            }
            CheckText(text);
            using var output = new MemoryStream();
            switch (extension)
            {
                case ".docx": WordExport.Write(output, text); break;
                case ".xlsx": WriteWorkbook(output, text); break;
                case ".pptx": WriteSlides(output, Path.GetFileNameWithoutExtension(fileName), text); break;
                case ".pdf": return WritePdf(text);
                case ".csv": return WriteCsv(text);
                default: throw new InvalidDataException("此格式不能从文本生成，请选择文档或纯文本格式。");
            }
            if (output.Length > MaxFileBytes) throw new InvalidDataException("导出文件超过 32 MB，请拆分内容后再试。");
            return output.ToArray();
        }
        catch (InvalidDataException) { throw; }
        catch (Exception e) when (e is not (OutOfMemoryException or OperationCanceledException))
        {
            throw new InvalidDataException("无法生成此格式的文件，请尝试导出为 Markdown 或纯文本。", e);
        }
    }

    private static void CheckText(string text)
    {
        if (string.IsNullOrWhiteSpace(text))
            throw new InvalidDataException("没有可提取的正文，请下载原文件查看。");
        CheckLength(text.Length);
        if (text.Any(c => char.IsControl(c) && c is not ('\r' or '\n' or '\t')))
            throw new InvalidDataException("文件包含二进制数据或无效控制字符，无法作为文本处理。");
        if (text.ReplaceLineEndings("\n").AsSpan().Count('\n') >= MaxRows)
            throw new InvalidDataException($"正文超过 {MaxRows:N0} 行，请拆分后再试。");
    }

    private static void CheckLength(int count)
    {
        if (count > MaxCharacters)
            throw new InvalidDataException($"正文超过 {MaxCharacters:N0} 个字符，请下载原文件或拆分后再试。");
    }

    // Preserve the structure when the editor receives our own extracted text.
    private static bool PageMarker(string line) =>
        line.StartsWith("【第 ", StringComparison.Ordinal) && line.EndsWith(" 页】", StringComparison.Ordinal) &&
        line.Length > 6 && int.TryParse(line.AsSpan(3, line.Length - 6), out var number) && number > 0;

    private static string Decode(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length > MaxCharacters * 4 + 4)
            throw new InvalidDataException("文本文件过大，请下载原文件查看。");
        if (bytes.StartsWith(Encoding.UTF8.Preamble)) return Utf8.GetString(bytes[3..]);
        if (bytes.StartsWith(Encoding.Unicode.Preamble)) return new UnicodeEncoding(false, true, true).GetString(bytes[2..]);
        if (bytes.StartsWith(Encoding.BigEndianUnicode.Preamble)) return new UnicodeEncoding(true, true, true).GetString(bytes[2..]);
        try { return Utf8.GetString(bytes); }
        catch (DecoderFallbackException)
        {
            Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
            return Encoding.GetEncoding("GB18030", EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback).GetString(bytes);
        }
    }
}
