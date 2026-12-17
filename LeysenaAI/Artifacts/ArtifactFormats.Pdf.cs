using System.IO;
using System.Windows.Media;
using UglyToad.PdfPig.Core;
using UglyToad.PdfPig.Writer;

namespace LeysenaAI;

internal static partial class ArtifactFormats
{
    private static byte[] WritePdf(string text)
    {
        var source = text.ReplaceLineEndings("\n").Replace("\t", "    ");
        var lines = source.Trim('\n').Split('\n');
        if (lines.Length > 2 && lines[0].Trim().ToLowerInvariant() is
            ("\u0060\u0060\u0060markdown" or "\u0060\u0060\u0060md" or "~~~markdown" or "~~~md") &&
            lines[^1].Trim() == lines[0].Trim()[..3])
            lines = lines[1..^1];
        if (PageMarker(lines[0])) lines = lines.Where(line => !PageMarker(line)).ToArray();
        var chars = source.Where(c => c != '\n').Distinct().ToArray();
        if (chars.Length > 12_000) throw new InvalidDataException("PDF 字形过多，请按章节拆分后再试。");
        var faces = new[] { "msyh.ttc", "Deng.ttf", "NotoSansSC-VF.ttf", "segoeui.ttf" };
        var folder = Environment.GetFolderPath(Environment.SpecialFolder.Fonts);
        var typeface = faces.Select(name => Path.Combine(folder, name)).Where(File.Exists)
            .Select(path => new GlyphTypeface(new Uri(path)))
            .FirstOrDefault(face => face.EmbeddingRights is (FontEmbeddingRight.Editable or FontEmbeddingRight.Installable
                or FontEmbeddingRight.PreviewAndPrint) && chars.All(c => face.CharacterToGlyphMap.ContainsKey(c)));
        if (typeface == null)
            throw new InvalidDataException("系统字体不支持正文中的部分字符，请安装中文字体、移除特殊符号或改用 Word 导出。");

        using var pdf = new PdfDocumentBuilder();
        var fonts = new Dictionary<char, PdfDocumentBuilder.AddedFont>();
        var widths = new Dictionary<char, double>();
        // A simple TrueType PDF font is limited to 255 distinct characters. Each
        // subset embeds only used glyphs, including Chinese, with a searchable text layer.
        foreach (var chunk in chars.Chunk(220))
        {
            var glyphs = chunk.Select(c => typeface.CharacterToGlyphMap[c]).Append((ushort)0).Distinct().ToArray();
            var font = pdf.AddTrueTypeFont(typeface.ComputeSubset(glyphs));
            foreach (var c in chunk)
            {
                fonts[c] = font;
                widths[c] = typeface.AdvanceWidths[typeface.CharacterToGlyphMap[c]];
            }
        }

        new PdfLayout(pdf, fonts, widths).Write(lines);
        var data = pdf.Build();
        if (data.Length > MaxFileBytes) throw new InvalidDataException("PDF 文件过大，请拆分后导出。");
        return data;
    }

    private sealed class PdfLayout(PdfDocumentBuilder document, Dictionary<char, PdfDocumentBuilder.AddedFont> fonts,
        Dictionary<char, double> widths)
    {
        // A4 coordinates in points, measured from the bottom left. The cursor
        // marks the top of the next block, not the baseline of its first line.
        private const double Left = 46, Width = 503, Top = 794, Bottom = 48;
        private const double CellSize = 10.5, LineHeight = 16, Padding = 6;
        private PdfPageBuilder _page = document.AddPage(595, 842);
        private double _y = Top;
        private int _pages = 1;

        private void NewPage()
        {
            if (++_pages > MaxPages) throw new InvalidDataException("PDF 页数过多，请拆分后导出。");
            _page = document.AddPage(595, 842);
            _y = Top;
        }

        internal void Write(string[] lines)
        {
            var code = false;
            for (var i = 0; i < lines.Length; i++)
            {
                var raw = lines[i];
                var trimmed = raw.TrimStart();
                if (trimmed.StartsWith("\u0060\u0060\u0060", StringComparison.Ordinal) || trimmed.StartsWith("~~~", StringComparison.Ordinal))
                {
                    code = !code;
                    continue;
                }
                if (!code && MarkdownText.ReadTable(lines, i) is { } table)
                {
                    DrawTable(table);
                    i = table.End - 1;
                    continue;
                }
                if (!code && trimmed is "---" or "***" or "___") { _y -= 6; continue; }
                var heading = code ? null : MarkdownText.ReadHeading(trimmed);
                var level = heading?.Success == true ? heading.Groups[1].Length : 0;
                var bullet = !code && (trimmed.StartsWith("- ") || trimmed.StartsWith("* ") || trimmed.StartsWith("+ "));
                var size = level switch { 0 => 11.5, 1 => 21, 2 => 15, _ => 13 };
                var value = code ? raw : Plain(level != 0 ? heading!.Groups[2].Value : bullet ? trimmed[2..] : raw);
                if (value.Length == 0) { _y -= 8; continue; }
                if (level > 0 && _y < Top) _y -= 8;
                var indent = bullet ? 16 : 0;
                var first = true;
                foreach (var line in Wrap(value, Width - indent, size))
                {
                    var height = size * 1.55;
                    if (_y - height - (level > 0 ? 30 : 0) < Bottom) NewPage();
                    if (bullet && first) Rule(Left + 2, _y - 8, 5, 5, 66, 86, 171);
                    Text(line, Left + indent, _y - size, size, heading: level > 0);
                    _y -= height;
                    first = false;
                }
                _y -= 4;
            }
        }

        private static string Plain(string value) => string.Concat(MarkdownText.ReadParts(value).Select(part => part.Text));

        private IEnumerable<string> Wrap(string value, double limit, double size)
        {
            var start = 0;
            var width = 0d;
            for (var i = 0; i < value.Length; i++)
            {
                var unit = widths[value[i]] * size;
                if (width + unit > limit && i > start)
                {
                    yield return value[start..i];
                    start = i;
                    width = 0;
                }
                width += unit;
            }
            yield return value[start..];
        }

        private void Text(string value, double x, double y, double size, bool heading = false, bool inverse = false)
        {
            if (inverse) _page.SetTextAndFillColor(255, 255, 255);
            else if (heading) _page.SetTextAndFillColor(42, 57, 115);
            else _page.SetTextAndFillColor(38, 47, 66);
            for (var i = 0; i < value.Length;)
            {
                var start = i;
                var font = fonts[value[i]];
                var origin = x;
                while (i < value.Length && fonts[value[i]] == font) x += widths[value[i++]] * size;
                _page.AddText(value[start..i], size, new PdfPoint(origin, y), font);
            }
            _page.ResetColor();
        }

        private void Rule(double x, double y, double width, double thickness, byte r, byte g, byte b)
        {
            _page.SetStrokeColor(r, g, b);
            _page.DrawLine(new PdfPoint(x, y), new PdfPoint(x + width, y), thickness);
            _page.ResetColor();
        }

        private double Measure(string value) => value.Sum(c => widths[c]) * CellSize;

        private void DrawTable(MarkdownText.TableContent table)
        {
            if (table.Headers.Length > MaxColumns) throw new InvalidDataException($"表格最多支持 {MaxColumns} 列。");
            // Preserve a readable type size on wide tables. Carry the first
            // column as row context for each following group of columns.
            foreach (var group in Enumerable.Range(1, table.Headers.Length - 1).Chunk(7))
            {
                int[] columns = [0, .. group];
                var weights = columns.Select(col =>
                    Math.Clamp(table.Rows.Prepend(table.Headers).Max(row => Measure(row[col])), 32, 190)).ToArray();
                var total = weights.Sum();
                var free = Width - 40 * columns.Length;
                var sizes = weights.Select(weight => 40 + free * weight / total).ToArray();
                string[][] Prepare(string[] cells) => columns.Select((col, index) =>
                    Wrap(Plain(cells[col]), sizes[index] - 2 * Padding, CellSize).ToArray()).ToArray();
                var head = Prepare(table.Headers);
                var headLines = head.Max(cell => cell.Length);
                var headHeight = 2 * Padding + LineHeight * headLines;
                var capacity = (int)((Top - Bottom - headHeight - 2 * Padding) / LineHeight);
                if (capacity < 1) throw new InvalidDataException("PDF 表头内容过长，请缩短列标题。");
                var needsHeader = true;
                if (table.Rows.Count == 0)
                {
                    if (_y - headHeight < Bottom) NewPage();
                    DrawRow(head, 0, headLines, true);
                }
                foreach (var row in table.Rows)
                {
                    var cells = Prepare(row);
                    var count = cells.Max(cell => cell.Length);
                    // Never split a normal row. An exceptionally tall row can
                    // span pages, with each continuation under the same header.
                    for (var start = 0; start < count; start += capacity)
                    {
                        var length = Math.Min(capacity, count - start);
                        var height = 2 * Padding + LineHeight * length;
                        if (_y - height - (needsHeader ? headHeight : 0) < Bottom)
                        {
                            NewPage();
                            needsHeader = true;
                        }
                        if (needsHeader)
                        {
                            DrawRow(head, 0, headLines, true);
                            needsHeader = false;
                        }
                        DrawRow(cells, start, length, false);
                    }
                }
                _y -= 10;

                void DrawRow(string[][] cells, int start, int count, bool header)
                {
                    var height = 2 * Padding + LineHeight * count;
                    if (header) Rule(Left, _y - height / 2, Width, height, 53, 71, 137);
                    for (var line = 0; line < count; line++)
                    {
                        var x = Left;
                        for (var j = 0; j < columns.Length; j++)
                        {
                            if (start + line < cells[j].Length)
                            {
                                var value = cells[j][start + line];
                                var offset = table.AlignRight[columns[j]] ? sizes[j] - Padding - Measure(value) : Padding;
                                Text(value, x + offset, _y - Padding - CellSize - line * LineHeight, CellSize, inverse: header);
                            }
                            x += sizes[j];
                        }
                    }
                    _y -= height;
                    if (!header) Rule(Left, _y, Width, 0.7, 211, 218, 236);
                }
            }
        }
    }
}
