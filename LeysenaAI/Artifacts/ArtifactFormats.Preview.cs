using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Xml;
using UglyToad.PdfPig;
using UglyToad.PdfPig.DocumentLayoutAnalysis.TextExtractor;
using UglyToad.PdfPig.Exceptions;

namespace LeysenaAI;

internal static partial class ArtifactFormats
{
    private const int MaxPages = 500;

    private static string PdfPreview(byte[] data)
    {
        try
        {
            using var pdf = PdfDocument.Open(data, new ParsingOptions { UseActualText = true });
            if (pdf.NumberOfPages > MaxPages) throw new InvalidDataException("PDF 页数过多，请下载原文件查看。");
            var result = new StringBuilder();
            foreach (var page in pdf.GetPages())
            {
                var text = ContentOrderTextExtractor.GetText(page, addDoubleNewline: true).Trim();
                if (text.Length == 0) continue;
                result.AppendLine($"【第 {page.Number} 页】").AppendLine(text).AppendLine();
                CheckLength(result.Length);
            }
            if (result.Length == 0) throw new InvalidDataException("此 PDF 没有可提取的文字层，请下载原文件查看。");
            return result.ToString().TrimEnd();
        }
        catch (PdfDocumentEncryptedException error)
        {
            throw new InvalidDataException("此 PDF 已加密，请使用已解锁的副本。", error);
        }
    }

    private static string OfficePreview(string extension, byte[] data)
    {
        using var archive = new ZipArchive(new MemoryStream(data, writable: false), ZipArchiveMode.Read);
        var parts = new OfficeParts(archive);
        if (extension == ".docx")
        {
            using var document = parts.Open("word/document.xml");
            return ReadParagraphs(document);
        }

        var workbook = extension == ".xlsx";
        var index = workbook ? "xl/workbook.xml" : "ppt/presentation.xml";
        var shared = workbook ? ReadSharedStrings(parts) : [];
        var percentStyles = workbook ? ReadPercentageStyles(parts) : [];
        var text = new StringBuilder();
        foreach (var (title, target) in parts.GetChildren(index, workbook))
        {
            using var part = parts.Open(target);
            var value = workbook ? ReadSheet(part, shared, percentStyles) : ReadParagraphs(part);
            if (value.Length == 0) continue;
            text.AppendLine($"【{title}】").AppendLine(value).AppendLine();
            CheckLength(text.Length);
        }
        return text.ToString().TrimEnd();
    }

    private static List<string> ReadSharedStrings(OfficeParts parts)
    {
        var shared = new List<string>();
        if (!parts.Contains("xl/sharedStrings.xml")) return shared;
        using var strings = parts.Open("xl/sharedStrings.xml");
        var length = 0;
        while (strings.Read())
        {
            if (!strings.IsStartElement() || strings.LocalName != "si") continue;
            using var item = strings.ReadSubtree();
            var value = ReadStringRuns(item);
            CheckLength(length += value.Length);
            if (shared.Count >= MaxCharacters) throw new InvalidDataException("工作簿字典过大。");
            shared.Add(value);
        }
        return shared;
    }

    private static string ReadStringRuns(XmlReader reader)
    {
        var text = new StringBuilder();
        while (reader.Read())
            if (reader.NodeType == XmlNodeType.Element && reader.LocalName == "t")
            {
                text.Append(reader.ReadString());
                CheckLength(text.Length);
            }
        return text.ToString();
    }

    private static string ReadParagraphs(XmlReader reader)
    {
        var text = new StringBuilder();
        while (reader.Read())
        {
            if (reader.NodeType == XmlNodeType.Element)
            {
                switch (reader.LocalName)
                {
                    case "fld" when reader.GetAttribute("type") == "slidenum":
                        // Slide numbers are presentation chrome, not editable body text.
                        using (reader.ReadSubtree()) { }
                        break;
                    case "t": text.Append(reader.ReadString()); break;
                    case "br" or "cr": text.AppendLine(); break;
                    case "tab": text.Append('\t'); break;
                }
            }
            else if (reader.NodeType == XmlNodeType.EndElement)
            {
                switch (reader.LocalName)
                {
                    case "p": text.AppendLine(); break;
                    case "tc":
                        while (text.Length > 0 && text[^1] is '\r' or '\n') text.Length--;
                        text.Append('\t');
                        break;
                    case "tr":
                        if (text.Length > 0 && text[^1] == '\t') text.Length--;
                        text.AppendLine();
                        break;
                }
            }
            CheckLength(text.Length);
        }
        return text.ToString().TrimEnd();
    }

    private static HashSet<int> ReadPercentageStyles(OfficeParts parts)
    {
        var result = new HashSet<int>();
        if (!parts.Contains("xl/styles.xml")) return result;
        var formatIds = new HashSet<int> { 9, 10 };
        using var styles = parts.Open("xl/styles.xml");
        while (styles.Read())
        {
            if (styles.NodeType != XmlNodeType.Element) continue;
            if (styles.LocalName == "numFmt" && int.TryParse(styles.GetAttribute("numFmtId"), out var id) &&
                styles.GetAttribute("formatCode")?.EndsWith('%') == true && formatIds.Count < 65_536)
                formatIds.Add(id);
            if (styles.LocalName != "cellXfs") continue;
            using var formats = styles.ReadSubtree();
            var index = 0;
            while (formats.Read() && index < 65_536)
            {
                if (formats.NodeType != XmlNodeType.Element || formats.LocalName != "xf") continue;
                if (int.TryParse(formats.GetAttribute("numFmtId"), out var formatId) && formatIds.Contains(formatId))
                    result.Add(index);
                index++;
            }
            break;
        }
        return result;
    }

    private static string ReadSheet(XmlReader reader, List<string> shared, HashSet<int> percentStyles,
        Action<int, int, string>? visitCell = null)
    {
        var output = new StringBuilder();
        var rows = 0;
        var rowNumber = 0;
        var column = 0;
        while (reader.Read())
        {
            if (reader.NodeType != XmlNodeType.Element) continue;
            if (reader.LocalName == "row")
            {
                if (++rows > MaxRows) throw new InvalidDataException("工作表行数过多，请下载原文件查看。");
                rowNumber = int.TryParse(reader.GetAttribute("r"), out var index) && index is > 0 and <= 1_048_576
                    ? index : rowNumber + 1;
                if (rows > 1) output.AppendLine();
                column = 0;
            }
            if (reader.LocalName != "c") continue;
            var address = reader.GetAttribute("r") ?? "";
            var target = 0;
            foreach (var letter in address)
            {
                if (!char.IsAsciiLetter(letter)) break;
                target = target * 26 + char.ToUpperInvariant(letter) - 'A' + 1;
                if (target > MaxColumns) throw new InvalidDataException("工作表列数过多，请下载原文件查看。");
            }
            if (column > 0) output.Append('\t');
            if (target > column + 1) output.Append('\t', target - column - 1);
            column = Math.Max(column + 1, target);
            if (column > MaxColumns) throw new InvalidDataException("工作表列数过多，请下载原文件查看。");
            var type = reader.GetAttribute("t");
            var percentage = type is null or "n" && int.TryParse(reader.GetAttribute("s"), out var style) &&
                percentStyles.Contains(style);
            using var cell = reader.ReadSubtree();
            var value = "";
            if (type == "inlineStr") value = ReadStringRuns(cell);
            else
            {
                // Never evaluate formulas or consult external data. Only show cached values.
                while (cell.Read())
                    if (cell.NodeType == XmlNodeType.Element && cell.LocalName == "v") value = cell.ReadString();
                if (type == "s")
                {
                    if (!int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var id) || id >= shared.Count)
                        throw new InvalidDataException("工作表引用的文本不存在。");
                    value = shared[id];
                }
                if (type == "b") value = value == "1" ? "TRUE" : "FALSE";
                if (percentage && decimal.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var fraction)
                    && Math.Abs(fraction) <= decimal.MaxValue / 100m)
                    value = (fraction * 100m).ToString("0.##########################", CultureInfo.InvariantCulture) + "%";
            }
            visitCell?.Invoke(rowNumber, column, value);
            // TSV is also our editable preview format. Quote multiline fields so
            // a subsequent export cannot turn one cell into a new row or column.
            if (value.AsSpan().IndexOfAny("\t\r\n\"") >= 0)
                value = "\"" + value.Replace("\"", "\"\"") + "\"";
            CheckLength(output.Length + value.Length);
            output.Append(value);
        }
        return output.ToString().TrimEnd();
    }

    // Read only the structured text parts of an Office package. No external targets,
    // embedded objects, macros or files from the archive are opened on disk.
    private sealed class OfficeParts
    {
        private const int MaxPart = 12 * 1024 * 1024;
        private const int MaxExpanded = 64 * 1024 * 1024;
        private readonly Dictionary<string, ZipArchiveEntry> _parts = new(StringComparer.Ordinal);
        private int _remaining = MaxExpanded;

        internal OfficeParts(ZipArchive zip)
        {
            long total = 0;
            foreach (var entry in zip.Entries)
            {
                if (_parts.Count >= 4096 || entry.Length > MaxExpanded - total ||
                    !_parts.TryAdd(entry.FullName, entry))
                    throw new InvalidDataException("压缩包内容过大或重复，请下载原文件查看。");
                total += entry.Length;
            }
        }

        internal bool Contains(string path) => _parts.ContainsKey(path);

        internal XmlReader Open(string path)
        {
            if (!_parts.TryGetValue(path, out var entry) || entry.Length > MaxPart || entry.Length > _remaining)
                throw new InvalidDataException("文档结构不完整或文本分区过大。");
            _remaining -= (int)entry.Length;
            using var source = entry.Open();
            var bytes = new byte[entry.Length];
            source.ReadExactly(bytes);
            if (source.ReadByte() != -1) throw new InvalidDataException("文件解压长度与目录不一致。");
            return XmlReader.Create(new MemoryStream(bytes, writable: false), new XmlReaderSettings
            {
                DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = MaxPart,
                IgnoreComments = true, CloseInput = true
            });
        }

        internal IEnumerable<(string Title, string Path)> GetChildren(string index, bool workbook)
        {
            var folder = workbook ? "xl/" : "ppt/";
            var links = new Dictionary<string, string>();
            using (var rels = Open(folder + "_rels/" + Path.GetFileName(index) + ".rels"))
            {
                while (rels.Read())
                {
                    if (rels.NodeType != XmlNodeType.Element || rels.LocalName != "Relationship" ||
                        rels.GetAttribute("TargetMode") == "External" || rels.GetAttribute("Id") is not { } id ||
                        rels.GetAttribute("Target") is not { } target) continue;
                    if (links.Count > 4096) throw new InvalidDataException("文档关系过多。");
                    links[id] = target.StartsWith('/') ? target[1..] : folder + target;
                }
            }
            using var contents = Open(index);
            var count = 0;
            while (contents.Read())
            {
                if (contents.NodeType != XmlNodeType.Element || contents.LocalName != (workbook ? "sheet" : "sldId")) continue;
                var relationship = contents.GetAttribute("id", "http://schemas.openxmlformats.org/officeDocument/2006/relationships")
                    ?? contents.GetAttribute("id", "http://purl.oclc.org/ooxml/officeDocument/relationships");
                if (relationship == null || !links.TryGetValue(relationship, out var path) ||
                    !path.StartsWith(workbook ? "xl/worksheets/" : "ppt/slides/", StringComparison.Ordinal) ||
                    path.Contains("..", StringComparison.Ordinal))
                    throw new InvalidDataException("文档目录中的工作表或幻灯片无法读取。");
                if (++count > MaxPages) throw new InvalidDataException("工作表或幻灯片过多。");
                yield return (workbook ? "工作表 · " + (contents.GetAttribute("name") ?? $"表 {count}") : $"第 {count} 页", path);
            }
        }
    }
}
