using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using DocumentFormat.OpenXml;
using DocumentFormat.OpenXml.Packaging;
using Microsoft.VisualBasic.FileIO;
using S = DocumentFormat.OpenXml.Spreadsheet;

namespace LeysenaAI;

internal static partial class ArtifactFormats
{
    // A generated workbook has its own filename. Keep pasted document headings
    // in general conversions, but leave them out of the generated data range.
    internal static string SpreadsheetBody(string text)
    {
        var body = UnwrapTable(text);
        var end = body.IndexOf('\n');
        if (end < 0 || !body.AsSpan(0, end).TrimStart().StartsWith("# ", StringComparison.Ordinal)) return body;
        var data = UnwrapTable(body[(end + 1)..]);
        return data.AsSpan().IndexOfAny(',', '\t', '|') >= 0 || data.StartsWith("【工作表 · ", StringComparison.Ordinal)
            ? data : body;
    }

    private static string UnwrapTable(string text)
    {
        text = text.ReplaceLineEndings("\n").TrimStart('\uFEFF').Trim('\n');
        var start = text.IndexOf('\n');
        var end = text.LastIndexOf('\n');
        if (start > 0 && end > start && TableFence(text[..start]) is { } fence && text[(end + 1)..].Trim() == fence)
            return text[(start + 1)..end].Trim('\n');
        return text;
    }

    private static string? TableFence(string line)
    {
        var value = line.Trim();
        if (!value.StartsWith("```", StringComparison.Ordinal) && !value.StartsWith("~~~", StringComparison.Ordinal)) return null;
        return value[3..].Trim().ToLowerInvariant() is "" or "csv" or "tsv" or "text" or "txt" or "markdown" or "md" or "xlsx"
            ? value[..3] : null;
    }

    private static List<string[]>? Delimited(string text, string first)
    {
        var delimiter = first.Contains('\t') ? "\t" : first.Contains(',') ? "," : null;
        if (delimiter == null) return null;
        try
        {
            using var parser = new TextFieldParser(new StringReader(text)) { TrimWhiteSpace = false };
            parser.SetDelimiters(delimiter);
            var rows = new List<string[]>();
            while (!parser.EndOfData && parser.ReadFields() is { } cells)
                rows.Add(cells);
            return rows.Count > 0 && rows[0].Length > 1 && rows.All(r => r.Length == rows[0].Length) ? rows : null;
        }
        catch (MalformedLineException) { return null; }
    }

    private static IReadOnlyList<string[]> Rows(string text)
    {
        var content = UnwrapTable(text);
        var lines = content.Split('\n');
        var rows = Delimited(content, lines[0]) ?? ExtractTables(lines);
        if (rows.Any(row => row.Length > MaxColumns)) throw new InvalidDataException($"表格最多支持 {MaxColumns} 列。");
        return rows;
    }

    private static List<string[]> ExtractTables(string[] lines)
    {
        var data = new List<string[]>();
        var notes = new List<string[]>();
        var lastBacktick = Array.FindLastIndex(lines, l => l.Trim() == "```");
        var lastTilde = Array.FindLastIndex(lines, l => l.Trim() == "~~~");
        for (var i = 0; i < lines.Length; i++)
        {
            if (TableFence(lines[i]) is { } fence && i < (fence == "~~~" ? lastTilde : lastBacktick))
            {
                var end = Array.FindIndex(lines, i + 1, l => l.Trim() == fence);
                if (end > i + 1)
                {
                    var block = string.Join('\n', lines[(i + 1)..end]).Trim('\n');
                    if (Delimited(block, block.Split('\n', 2)[0]) is { } table)
                    {
                        data.AddRange(table);
                        i = end;
                        continue;
                    }
                }
            }
            if (MarkdownText.ReadTable(lines, i) is { } parsed)
            {
                data.Add(PlainCells(parsed.Headers));
                data.AddRange(parsed.Rows.Select(PlainCells));
                i = parsed.End - 1;
                continue;
            }
            notes.Add(lines[i].Split('\t'));
        }
        if (data.Count == 0)
        {
            // Models may put a short explanation before or after unfenced CSV.
            // Only separate it when the data itself parses as a complete table.
            static bool HasSeparator(string line) => line.AsSpan().IndexOfAny(',', '\t') >= 0;
            var first = Array.FindIndex(lines, HasSeparator);
            var last = Array.FindLastIndex(lines, HasSeparator);
            if (first < 0 || first == last || first == 0 && last == lines.Length - 1 ||
                Delimited(string.Join('\n', lines[first..(last + 1)]), lines[first]) is not { Count: >= 2 } table)
                return notes;
            data.AddRange(table);
            notes.RemoveRange(first, last - first + 1);
        }
        var remaining = notes.Where(r => r.Length > 1 || !string.IsNullOrWhiteSpace(r[0])).ToList();
        if (remaining.Count > 0) { data.Add([""]); data.AddRange(remaining); }
        return data;
    }

    private static string[] PlainCells(string[] cells) => cells.Select(cell =>
        string.Concat(MarkdownText.ReadParts(cell).Select(p => p.Link == null ? p.Text : $"{p.Text} ({p.Link})"))).ToArray();

    // CSV files and clipboard text can both be interpreted as formulas when
    // opened in another spreadsheet application.
    internal static string LiteralField(string value)
    {
        var start = value.AsSpan();
        while (!start.IsEmpty && (char.IsWhiteSpace(start[0]) || char.GetUnicodeCategory(start[0]) == UnicodeCategory.Format))
            start = start[1..];
        return !start.IsEmpty && start[0] is '=' or '+' or '-' or '@' or '＝' or '＋' or '－' or '＠' &&
            !NumericCell().IsMatch(start) ? "'" + value : value;
    }

    private static byte[] WriteCsv(string text)
    {
        static string Field(string value)
        {
            return '"' + LiteralField(value).Replace("\"", "\"\"") + '"';
        }
        var csv = string.Join("\r\n", Rows(text).Select(row => string.Join(',', row.Select(Field))));
        return [..Encoding.UTF8.Preamble, ..Utf8.GetBytes(csv)];
    }

    private static void WriteWorkbook(Stream stream, string text)
    {
        using var book = SpreadsheetDocument.Create(stream, SpreadsheetDocumentType.Workbook);
        var workbook = book.AddWorkbookPart();
        var styles = workbook.AddNewPart<WorkbookStylesPart>();
        styles.Stylesheet = new S.Stylesheet(
            new S.NumberingFormats(new S.NumberingFormat { NumberFormatId = 164, FormatCode = "0.0##############%" }),
            new S.Fonts(
                new S.Font(new S.FontSize { Val = 11 }, new S.Color { Rgb = "FF1F304B" }, new S.FontName { Val = "Microsoft YaHei" }),
                new S.Font(new S.Bold(), new S.FontSize { Val = 11 }, new S.Color { Rgb = "FFFFFFFF" },
                    new S.FontName { Val = "Microsoft YaHei" })),
            new S.Fills(new S.Fill(new S.PatternFill { PatternType = S.PatternValues.None }),
                new S.Fill(new S.PatternFill { PatternType = S.PatternValues.Gray125 }),
                new S.Fill(new S.PatternFill(new S.ForegroundColor { Rgb = "FF5146AC" }) { PatternType = S.PatternValues.Solid })),
            new S.Borders(new S.Border()), new S.CellStyleFormats(new S.CellFormat { FontId = 0, FillId = 0, BorderId = 0 }),
            new S.CellFormats(new S.CellFormat(new S.Alignment { WrapText = true, Vertical = S.VerticalAlignmentValues.Center })
                { FontId = 0, FormatId = 0, ApplyAlignment = true },
                new S.CellFormat(new S.Alignment { WrapText = true, Vertical = S.VerticalAlignmentValues.Center })
                { FontId = 1, FillId = 2, ApplyFont = true, ApplyFill = true, ApplyAlignment = true },
                NumberStyle(9), NumberStyle(164), NumberStyle(2)),
            new S.CellStyles(new S.CellStyle { Name = "Normal", FormatId = 0, BuiltinId = 0 }));
        var sheets = new S.Sheets();
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var cellsLeft = 50_000;
        foreach (var (name, content) in SheetSections(text))
        {
            if (names.Count >= MaxPages || name.Length is 0 or > 31 || name.IndexOfAny([':', '\\', '/', '?', '*', '[', ']']) >= 0 ||
                name.StartsWith('\'') || name.EndsWith('\'') || !names.Add(name))
                throw new InvalidDataException("工作表标题无效或重复，请保留原始工作表标题。");
            var part = workbook.AddNewPart<WorksheetPart>();
            var rows = Rows(content);
            cellsLeft -= rows.Sum(row => row.Length);
            if (cellsLeft < 0) throw new InvalidDataException("单元格数量过多，请拆分表格后导出。");
            part.Worksheet = BuildSheet(rows);
            sheets.Append(new S.Sheet { Id = workbook.GetIdOfPart(part), SheetId = (uint)names.Count, Name = name });
        }
        workbook.Workbook = new S.Workbook(sheets);

        static S.CellFormat NumberStyle(uint id) => new(new S.Alignment { Vertical = S.VerticalAlignmentValues.Center })
            { FontId = 0, NumberFormatId = id, ApplyNumberFormat = true, ApplyAlignment = true };
    }

    [GeneratedRegex(@"^[+-]?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?[%％]?\z",
        RegexOptions.CultureInvariant | RegexOptions.NonBacktracking)]
    private static partial Regex NumericCell();

    private static bool TryCellNumber(string value, out decimal number, out uint style)
    {
        number = 0;
        style = 0;
        if (value.Length is 0 or > 32 || !NumericCell().IsMatch(value)) return false;
        var percent = value[^1] is '%' or '％';
        var digits = percent ? value[..^1] : value;
        var unsigned = digits.TrimStart('+', '-');
        // Excel stores only 15 significant digits. Preserve long identifiers,
        // dialling prefixes and zero-padded codes exactly as received.
        if (unsigned.Count(char.IsAsciiDigit) > 15 || unsigned.Length > 1 && unsigned[0] == '0' && unsigned[1] != '.' ||
            !decimal.TryParse(digits, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint | NumberStyles.AllowThousands,
                CultureInfo.InvariantCulture, out number)) return false;
        if (percent)
        {
            number /= 100m;
            style = digits.Contains('.') ? 3U : 2U;
        }
        else if (digits.Length >= 4 && digits[^3] == '.') style = 4;
        return true;
    }

    private static IEnumerable<(string Name, string Text)> SheetSections(string text)
    {
        const string prefix = "【工作表 · ";
        var lines = UnwrapTable(text).Split('\n');
        static bool Marker(string line) => line.StartsWith(prefix, StringComparison.Ordinal) && line.EndsWith('】');
        if (!Marker(lines[0]))
        {
            yield return ("数据", text);
            yield break;
        }
        var start = 0;
        for (var i = 1; i <= lines.Length; i++)
        {
            if (i < lines.Length && !Marker(lines[i])) continue;
            yield return (lines[start][prefix.Length..^1], string.Join('\n', lines[(start + 1)..i]).TrimEnd('\n'));
            start = i;
        }
    }

    private static S.Worksheet BuildSheet(IReadOnlyList<string[]> rows)
    {
        var columns = new S.Columns();
        var cells = new S.SheetData();
        var headers = rows[0].Length > 1;
        var widths = new int[rows.Max(row => row.Length)];
        var sheet = new S.Worksheet(new S.SheetDimension { Reference = $"A1:{ColumnName(widths.Length)}{rows.Count}" });
        if (headers)
            sheet.Append(new S.SheetViews(new S.SheetView(new S.Pane { VerticalSplit = 1, TopLeftCell = "A2",
                ActivePane = S.PaneValues.BottomLeft, State = S.PaneStateValues.Frozen }) { WorkbookViewId = 0 }));
        sheet.Append(new S.SheetFormatProperties { DefaultRowHeight = 20 });
        for (var i = 0; i < rows.Count; i++)
        {
            var row = new S.Row { RowIndex = (uint)i + 1 };
            if (i == 0 && headers) { row.Height = 23; row.CustomHeight = true; }
            var values = rows[i];
            for (var j = 0; j < values.Length; j++)
            {
                var value = values[j];
                if (value.Length > 32767) throw new InvalidDataException("表格单元格超过 32,767 字符，请拆分长段落。");
                widths[j] = Math.Max(widths[j], value.Split('\n').Max(part => part.Sum(c => c > 127 ? 2 : 1)));
                var header = i == 0 && headers;
                var cell = new S.Cell { CellReference = $"{ColumnName(j + 1)}{i + 1}", StyleIndex = header ? 1U : 0U };
                if (!header && TryCellNumber(value, out var number, out var style))
                {
                    cell.StyleIndex = style;
                    cell.DataType = S.CellValues.Number;
                    cell.CellValue = new S.CellValue(number.ToString(CultureInfo.InvariantCulture));
                }
                else
                {
                    cell.DataType = S.CellValues.InlineString;
                    cell.InlineString = new S.InlineString(new S.Text(value) { Space = SpaceProcessingModeValues.Preserve });
                }
                row.Append(cell);
            }
            cells.Append(row);
        }
        for (var col = 0; col < widths.Length; col++)
            columns.Append(new S.Column { Min = (uint)col + 1, Max = (uint)col + 1, CustomWidth = true,
                Width = Math.Clamp(widths[col] + 4, 14, widths.Length == 1 ? 100 : 55) });
        sheet.Append(columns, cells,
            new S.PageMargins { Left = 0.5, Right = 0.5, Top = 0.65, Bottom = 0.65, Header = 0.25, Footer = 0.25 },
            new S.PageSetup { PaperSize = 9, Scale = 100,
                Orientation = widths.Length > 6 ? S.OrientationValues.Landscape : S.OrientationValues.Portrait });
        return sheet;

        static string ColumnName(int number)
        {
            var name = "";
            for (; number > 0; number = (number - 1) / 26)
                name = (char)('A' + (number - 1) % 26) + name;
            return name;
        }
    }
}
