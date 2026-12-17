using System.IO;
using System.Text;
using System.Xml;
using DocumentFormat.OpenXml;
using DocumentFormat.OpenXml.Packaging;
using UglyToad.PdfPig;
using UglyToad.PdfPig.Core;
using UglyToad.PdfPig.DocumentLayoutAnalysis.TextExtractor;
using UglyToad.PdfPig.Exceptions;
using Word = DocumentFormat.OpenXml.Wordprocessing;

namespace LeysenaAI;

internal static class TextAttachments
{
    public const int MaxCount = 4;
    public const int MaxRequestCharacters = 128_000;
    public const string FileFilter = "工作资料 (*.docx;*.pdf;*.txt;*.md;*.csv)|*.docx;*.pdf;*.txt;*.md;*.csv";

    private const int MaxTextBytes = 96 * 1024;
    private const int MaxDocumentBytes = 32 * 1024 * 1024;
    private const int MaxDocumentCharacters = 96_000;
    private static readonly UTF8Encoding StrictUtf8 = new(false, true);

    static TextAttachments() => Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);

    public static Task<TextAttachment> ReadAsync(string path) => Task.Run(() => Read(path));

    public static string? GetRequestLimitIssue(int attachmentCount, long characters)
    {
        if (attachmentCount > MaxCount)
            return $"每轮最多引用 {MaxCount} 份资料。";
        if (characters > MaxRequestCharacters)
            return $"本轮资料太长，正文和附件合计最多 {MaxRequestCharacters:N0} 个字符。";
        return null;
    }

    private static TextAttachment Read(string path)
    {
        var name = Path.GetFileName(path);
        var extension = Path.GetExtension(name).ToLowerInvariant();
        var isDocument = extension is ".docx" or ".pdf";
        if (!isDocument && extension is not (".txt" or ".md" or ".csv"))
            throw new InvalidDataException($"{name} 的格式需要是 Word（.docx）、PDF、TXT、Markdown 或 CSV。");

        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (stream.Length > (isDocument ? MaxDocumentBytes : MaxTextBytes))
            throw new InvalidDataException($"{name} 超过单份文件 {(isDocument ? "32 MB" : "96 KB")} 的限制。");

        var text = extension switch
        {
            ".docx" => ReadWord(stream, name),
            ".pdf" => ReadPdf(stream, name),
            _ => ReadText(stream, name)
        };
        if (isDocument && text.Length > MaxDocumentCharacters)
            throw new InvalidDataException($"{name} 的正文超过 {MaxDocumentCharacters:N0} 个字符，请拆分文件后导入。");

        text = text.Trim();
        if (text.Length == 0 || text.Contains('\0'))
            throw new InvalidDataException(extension == ".pdf"
                ? $"{name} 没有可提取的文本，请使用带文字层的 PDF。"
                : $"{name} 没有可用的文本内容。");

        return new TextAttachment(name, text);
    }

    private static string ReadWord(Stream stream, string name)
    {
        try
        {
            var settings = new OpenSettings { MaxCharactersInPart = MaxDocumentBytes };
            using var document = WordprocessingDocument.Open(stream, false, settings);
            if (document.MainDocumentPart is not { } content)
                return "";

            using var reader = OpenXmlReader.Create(content);
            var text = new StringBuilder();
            var inBody = false;
            while (reader.Read())
            {
                var type = reader.ElementType;
                if (type == typeof(Word.Body))
                {
                    if (reader.IsEndElement)
                        break;
                    inBody = true;
                }
                if (!inBody)
                    continue;

                if (reader.IsStartElement)
                {
                    if (type == typeof(Word.Text))
                        text.Append(reader.GetText());
                    else if (type == typeof(Word.Break) || type == typeof(Word.CarriageReturn))
                        text.AppendLine();
                    else if (type == typeof(Word.TabChar))
                        text.Append('\t');
                }
                else if (reader.IsEndElement)
                {
                    if (type == typeof(Word.Paragraph))
                        text.AppendLine();
                    else if (type == typeof(Word.TableCell))
                    {
                        while (text.Length > 0 && text[^1] is ('\r' or '\n'))
                            text.Length--;
                        text.Append('\t');
                    }
                    else if (type == typeof(Word.TableRow))
                    {
                        if (text.Length > 0 && text[^1] == '\t')
                            text.Length--;
                        text.AppendLine();
                    }
                }

                if (text.Length > MaxDocumentCharacters)
                    break;
            }

            return text.ToString();
        }
        catch (Exception error) when (error is OpenXmlPackageException or XmlException or FileFormatException
            or InvalidDataException or NotSupportedException or FormatException or ArgumentException)
        {
            throw new InvalidDataException($"{name} 的 Word 内容无法读取，请检查文件是否完整或另存为 .docx。", error);
        }
    }

    private static string ReadPdf(Stream stream, string name)
    {
        try
        {
            using var document = PdfDocument.Open(stream, new ParsingOptions { UseActualText = true });
            var text = new StringBuilder();
            foreach (var page in document.GetPages())
            {
                var pageText = ContentOrderTextExtractor.GetText(page, addDoubleNewline: true).Trim();
                if (pageText.Length == 0)
                    continue;

                if (text.Length > 0)
                    text.AppendLine().AppendLine();
                text.Append("【第 ").Append(page.Number).AppendLine(" 页】").Append(pageText);
                if (text.Length > MaxDocumentCharacters)
                    break;
            }
            return text.ToString();
        }
        catch (PdfDocumentEncryptedException error)
        {
            throw new InvalidDataException($"{name} 需要密码，请使用已解锁的 PDF 副本。", error);
        }
        catch (Exception error) when (error is PdfDocumentFormatException or PdfDocumentStackDepthException
            or InvalidDataException or NotSupportedException or InvalidOperationException or FormatException or ArgumentException)
        {
            throw new InvalidDataException($"{name} 的 PDF 内容无法读取，请检查文件是否完整。", error);
        }
    }

    private static string ReadText(Stream stream, string name)
    {
        var buffer = new byte[MaxTextBytes + 1];
        var length = stream.ReadAtLeast(buffer, buffer.Length, false);
        if (length > MaxTextBytes)
            throw new InvalidDataException($"{name} 超过单份文件 96 KB 的限制。");

        var bytes = buffer.AsSpan(0, length);
        try
        {
            if (bytes.StartsWith(new byte[] { 0xff, 0xfe }))
                return new UnicodeEncoding(false, true, true).GetString(bytes[2..]);
            if (bytes.StartsWith(new byte[] { 0xfe, 0xff }))
                return new UnicodeEncoding(true, true, true).GetString(bytes[2..]);
            if (bytes.StartsWith(Encoding.UTF8.Preamble))
                return StrictUtf8.GetString(bytes[3..]);

            try { return StrictUtf8.GetString(bytes); }
            catch (DecoderFallbackException)
            {
                return Encoding.GetEncoding("GB18030", EncoderFallback.ExceptionFallback,
                    DecoderFallback.ExceptionFallback).GetString(bytes);
            }
        }
        catch (DecoderFallbackException error)
        {
            throw new InvalidDataException($"{name} 的编码无法读取，请尝试另存为 UTF-8 文本。", error);
        }
    }
}
