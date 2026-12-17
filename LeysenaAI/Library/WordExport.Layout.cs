using System.Globalization;
using System.IO;
using DocumentFormat.OpenXml.Packaging;
using DocumentFormat.OpenXml.Wordprocessing;

namespace LeysenaAI;

internal static partial class WordExport
{
    // Enter creates the next editable item in Word. Give each distinct ordered
    // list its own instance, including a restart or an explicit non-one start.
    private sealed class ListNumbering(MainDocumentPart part)
    {
        private Numbering? _numbering;
        private int _lastId = 1, _next;
        private char _suffix;

        public void End() => _next = 0;

        public (string Text, int Id)? Item(string text)
        {
            var bullet = text.Length > 2 && text[0] is '-' or '*' or '+' or '•' && char.IsWhiteSpace(text[1]);
            var end = 0;
            if (!bullet)
            {
                while (end < text.Length && char.IsAsciiDigit(text[end])) end++;
                if (end is < 1 or > 5 || end + 2 >= text.Length || text[end] is not ('.' or ')') ||
                    !char.IsWhiteSpace(text[end + 1]) || text[0] == '0') return null;
            }
            if (_numbering == null)
            {
                _numbering = new Numbering(Definition(0, "•"), Definition(1, "%1."), Definition(2, "%1)"),
                    new NumberingInstance(new AbstractNumId { Val = 0 }) { NumberID = 1 });
                part.AddNewPart<NumberingDefinitionsPart>().Numbering = _numbering;
            }
            if (bullet)
            {
                End();
                return (text[2..].TrimStart(), 1);
            }
            var number = int.Parse(text.AsSpan(0, end), CultureInfo.InvariantCulture);
            if (number != _next || text[end] != _suffix)
            {
                _suffix = text[end];
                _numbering.Append(new NumberingInstance(new AbstractNumId { Val = _suffix == '.' ? 1 : 2 },
                    new LevelOverride(new StartOverrideNumberingValue { Val = number }) { LevelIndex = 0 }) { NumberID = ++_lastId });
            }
            _next = number + 1;
            return (text[(end + 2)..].TrimStart(), _lastId);
        }

        private static AbstractNum Definition(int id, string label) => new(
            new MultiLevelType { Val = MultiLevelValues.SingleLevel },
            new Level(new StartNumberingValue { Val = 1 },
                new NumberingFormat { Val = id == 0 ? NumberFormatValues.Bullet : NumberFormatValues.Decimal },
                new LevelText { Val = label }, new LevelJustification { Val = LevelJustificationValues.Left },
                new PreviousParagraphProperties(new Indentation { Left = "420", Hanging = "360" }))
                { LevelIndex = 0 }) { AbstractNumberId = id };
    }

    private static Table BuildTable(MainDocumentPart part, MarkdownText.TableContent content)
    {
        var count = content.Headers.Length;
        if (count > 63) throw new InvalidDataException("Word 表格最多支持 63 列，请拆分表格或改用 Excel。");
        // Use the header and the longest value in each column to apportion A4
        // text width. Cap outliers so a long description cannot crush IDs.
        var weights = new int[count];
        foreach (var row in content.Rows.Prepend(content.Headers))
            for (var col = 0; col < count; col++)
                weights[col] = Math.Max(weights[col], Math.Clamp(row[col].Sum(ch => ch > 127 ? 2 : 1), 7, 30));
        var sum = weights.Sum();
        var widths = weights.Select(w => TextWidth * w / sum).ToArray();
        widths[^1] += TextWidth - widths.Sum();
        var borderColor = "CCD8E8";
        var table = new Table(new TableProperties(
            new TableWidth { Type = TableWidthUnitValues.Dxa, Width = TextWidth.ToString(CultureInfo.InvariantCulture) },
            new TableBorders(
                new TopBorder { Val = BorderValues.Single, Color = borderColor, Size = 5U },
                new LeftBorder { Val = BorderValues.Single, Color = borderColor, Size = 5U },
                new BottomBorder { Val = BorderValues.Single, Color = borderColor, Size = 5U },
                new RightBorder { Val = BorderValues.Single, Color = borderColor, Size = 5U },
                new InsideHorizontalBorder { Val = BorderValues.Single, Color = borderColor, Size = 5U },
                new InsideVerticalBorder { Val = BorderValues.Single, Color = borderColor, Size = 5U }),
            new TableLayout { Type = TableLayoutValues.Fixed },
            new TableCellMarginDefault(
                new TopMargin { Width = "80", Type = TableWidthUnitValues.Dxa },
                new TableCellLeftMargin { Width = 110, Type = TableWidthValues.Dxa },
                new BottomMargin { Width = "80", Type = TableWidthUnitValues.Dxa },
                new TableCellRightMargin { Width = 110, Type = TableWidthValues.Dxa })),
            new TableGrid(widths.Select(w => new GridColumn { Width = w.ToString(CultureInfo.InvariantCulture) })));
        var index = 0;
        foreach (var values in content.Rows.Prepend(content.Headers))
        {
            var row = new TableRow();
            var header = index == 0;
            if (header) row.Append(new TableRowProperties(new CantSplit(), new TableHeader()));
            for (var col = 0; col < count; col++)
            {
                var text = ParagraphFor(part, values[col], "TableText", header: header);
                if (content.AlignRight[col]) text.ParagraphProperties!.Justification = new Justification { Val = JustificationValues.Right };
                var properties = new TableCellProperties(
                    new TableCellWidth { Type = TableWidthUnitValues.Dxa, Width = widths[col].ToString(CultureInfo.InvariantCulture) },
                    new Shading { Val = ShadingPatternValues.Clear, Fill = header ? "254677" : index % 2 == 1 ? "FFFFFF" : "F1F5FA" },
                    new TableCellVerticalAlignment { Val = TableVerticalAlignmentValues.Center });
                row.Append(new TableCell(properties, text));
            }
            table.Append(row);
            index++;
        }
        return table;
    }
}
