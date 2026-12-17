using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Xml.Linq;

namespace LeysenaAI;

internal sealed class WordViewer : UserControl
{
    internal RichTextBox Reader { get; } = new()
    {
        IsReadOnly = true, IsUndoEnabled = false, IsDocumentEnabled = false,
        Background = Brushes.White, Foreground = Brushes.Black, BorderThickness = new Thickness(0),
        HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
        FontFamily = new FontFamily("Calibri, Microsoft YaHei UI"), FontSize = 14.67
    };

    public WordViewer()
    {
        AutomationProperties.SetName(Reader, "Word 文档预览");
        var paper = new Border
        {
            MaxWidth = 794, Background = Brushes.White, BorderThickness = new Thickness(1), Child = Reader,
            HorizontalAlignment = HorizontalAlignment.Stretch, VerticalAlignment = VerticalAlignment.Stretch
        };
        paper.SetResourceReference(Border.BorderBrushProperty, "DividerBrush");
        SetResourceReference(BackgroundProperty, "CanvasBrush");
        Content = paper;
        Reader.SizeChanged += (_, e) =>
        {
            if (!e.WidthChanged) return;
            var margin = Math.Clamp((e.NewSize.Width - 340) / 7, 14, 65);
            Reader.Document.PagePadding = new Thickness(margin, margin + 8, margin, margin + 8);
        };
    }

    internal async Task LoadAsync(byte[] data, CancellationToken token)
    {
        var layout = await Task.Run(() => ArtifactFormats.ReadWordLayout(data, token), token);
        token.ThrowIfCancellationRequested();
        try { Render(layout, token); }
        catch (InvalidDataException) { throw; }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
        {
            throw new InvalidDataException("暂时无法显示此 Word 文件的排版，请导出后查看。", e);
        }
    }

    internal void Render(ArtifactFormats.WordLayout layout, CancellationToken token)
    {
        var document = new FlowDocument { PagePadding = new Thickness(18, 26, 18, 26), Background = Brushes.White };
        var builder = new Builder(layout, token);
        foreach (var element in builder.Blocks(layout.Body))
            document.Blocks.Add(element);
        if (document.Blocks.Count == 0) throw new InvalidDataException("Word 文件没有可预览的正文。");
        document.MinPageWidth = builder.MinWidth;
        Reader.Document = document;
        Reader.ScrollToHome();
    }

    private sealed class Builder(ArtifactFormats.WordLayout layout, CancellationToken token)
    {
        private readonly XNamespace _w = layout.Body.Name.Namespace;
        private readonly Dictionary<(string Id, int Level), int> _numbers = [];
        internal double MinWidth { get; private set; }

        internal IEnumerable<Block> Blocks(XElement container)
        {
            foreach (var element in container.Elements())
            {
                token.ThrowIfCancellationRequested();
                if (element.Name == _w + "p") yield return ParagraphFor(element);
                else if (element.Name == _w + "tbl") yield return TableFor(element);
                else if (element.Name == _w + "sdt" && element.Element(_w + "sdtContent") is { } content)
                    foreach (var child in Blocks(content)) yield return child;
            }
        }

        private string? Val(XElement? element, string attribute = "val") => (string?)element?.Attribute(_w + attribute);
        private static int Number(string? value, int fallback = 0) => int.TryParse(value, out var n) ? n : fallback;
        private static SolidColorBrush? BrushFor(string? hex) =>
            hex is { Length: 6 } && int.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var rgb)
                ? new SolidColorBrush(Color.FromRgb((byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb)) : null;

        private IEnumerable<XElement> Styles(string? id)
        {
            var chain = new Stack<XElement>();
            while (id is { Length: > 0 and < 256 } && chain.Count < 8 && layout.Styles.TryGetValue(id, out var style))
            {
                chain.Push(style);
                id = Val(style.Element(_w + "basedOn"));
            }
            return chain;
        }

        private Paragraph ParagraphFor(XElement source)
        {
            var paragraph = new Paragraph { Margin = new Thickness(0, 0, 0, 6) };
            var props = source.Element(_w + "pPr");
            foreach (var style in Styles(Val(props?.Element(_w + "pStyle")) ?? "Normal"))
            {
                FormatParagraph(paragraph, style.Element(_w + "pPr"));
                FormatText(paragraph, style.Element(_w + "rPr"));
            }
            FormatParagraph(paragraph, props);
            if (props?.Element(_w + "numPr") is { } list && Val(list.Element(_w + "numId")) is { } id && id != "0")
            {
                var depth = Math.Clamp(Number(Val(list.Element(_w + "ilvl"))), 0, 8);
                var key = (id, depth);
                var (pattern, start) = layout.Lists.TryGetValue(key, out var item) ? item : ("•", 1);
                _numbers[key] = _numbers.TryGetValue(key, out var previous) ? previous + 1 : start;
                for (var i = 0; i <= depth; i++)
                    pattern = pattern.Replace($"%{i + 1}", _numbers.GetValueOrDefault((id, i), 1).ToString(CultureInfo.InvariantCulture));
                paragraph.Inlines.Add(new Run(pattern + "   "));
                paragraph.TextIndent = -16;
                paragraph.Padding = new Thickness(23 + 16 * depth, 0, 0, 0);
            }
            // Preserve link labels and displayed field results as inert runs.
            foreach (var run in source.Descendants(_w + "r"))
            {
                if (run.Ancestors(_w + "p").FirstOrDefault() != source || run.Ancestors(_w + "del").Any()) continue;
                var properties = run.Element(_w + "rPr");
                if (properties?.Element(_w + "vanish") != null) continue;
                foreach (var part in run.Elements())
                {
                    if (part.Name == _w + "drawing") { AddDrawing(paragraph, part); continue; }
                    if (part.Name.Namespace != _w) continue;
                    var text = part.Name.LocalName switch
                    {
                        "t" => part.Value, "tab" => "\t", "br" or "cr" => "\n", "noBreakHyphen" => "‑", _ => ""
                    };
                    if (text.Length == 0) continue;
                    var tokenRun = new Run(text);
                    foreach (var style in Styles(Val(properties?.Element(_w + "rStyle"))))
                        FormatText(tokenRun, style.Element(_w + "rPr"));
                    FormatText(tokenRun, properties);
                    paragraph.Inlines.Add(tokenRun);
                }
            }
            return paragraph;
        }

        private void FormatParagraph(Paragraph paragraph, XElement? props)
        {
            if (props == null) return;
            if (props.Element(_w + "jc") is { } alignment)
                paragraph.TextAlignment = Val(alignment) switch
                {
                    "center" => TextAlignment.Center, "right" or "end" => TextAlignment.Right,
                    "both" => TextAlignment.Justify, _ => TextAlignment.Left
                };
            if (props.Element(_w + "spacing") is { } spacing)
            {
                double Gap(string side, double current) => Val(spacing, side) is { } value ?
                    Math.Clamp(Number(value) / 15d, 0, 96) : current;
                paragraph.Margin = new Thickness(0, Gap("before", paragraph.Margin.Top), 0, Gap("after", paragraph.Margin.Bottom));
            }
            if (props.Element(_w + "ind") is { } indent)
                paragraph.Padding = new Thickness(Math.Clamp(Number(Val(indent, "left")) / 15d, 0, 120), 0, 0, 0);
        }

        private void FormatText(TextElement text, XElement? props)
        {
            if (props == null) return;
            bool Enabled(XElement element) => Val(element) is not ("0" or "false" or "off" or "none");
            if (props.Element(_w + "b") is { } bold) text.FontWeight = Enabled(bold) ? FontWeights.Bold : FontWeights.Normal;
            if (props.Element(_w + "i") is { } italic) text.FontStyle = Enabled(italic) ? FontStyles.Italic : FontStyles.Normal;
            if (props.Element(_w + "sz") is { } size) text.FontSize = Math.Clamp(Number(Val(size), 22) * (2d / 3), 8, 72);
            if (BrushFor(Val(props.Element(_w + "color"))) is { } brush) text.Foreground = brush;
            if (Val(props.Element(_w + "rFonts"), "ascii") is "Consolas" or "Courier New")
                text.FontFamily = new FontFamily("Consolas, Microsoft YaHei UI");
            if (text is Inline inline && props.Element(_w + "u") is { } underline && Enabled(underline))
                inline.TextDecorations = TextDecorations.Underline;
        }

        private void AddDrawing(Paragraph paragraph, XElement drawing)
        {
            var reference = drawing.Descendants().FirstOrDefault(x => x.Name.LocalName == "blip")?
                .Attributes().FirstOrDefault(a => a.Name.LocalName == "embed")?.Value;
            if (reference == null || !layout.Images.TryGetValue(reference, out var bitmap))
            {
                paragraph.Inlines.Add(new Run("〔图片或图形未显示〕") { Foreground = Brushes.SlateGray });
                return;
            }
            var extent = drawing.Descendants().FirstOrDefault(x => x.Name.LocalName == "extent");
            var width = Number((string?)extent?.Attribute("cx")) / 9525d;
            var image = new Image
            {
                Source = bitmap, MaxHeight = 600, Stretch = Stretch.Uniform,
                Width = Math.Clamp(width > 0 ? width : bitmap.PixelWidth, 1, 620)
            };
            MinWidth = Math.Max(MinWidth, image.Width + 40);
            paragraph.Inlines.Add(new InlineUIContainer(image));
        }

        private Table TableFor(XElement source)
        {
            var table = new Table { CellSpacing = 0, Margin = new Thickness(0, 5, 0, 10) };
            var widths = source.Element(_w + "tblGrid")?.Elements(_w + "gridCol").ToArray() ?? [];
            if (widths.Length > 63) throw new InvalidDataException("Word 表格列数过多，请导出后查看。");
            MinWidth = Math.Max(MinWidth, widths.Length * 62 + 40);
            // WPF's flow-table layout caps the aggregate star weight at 100.
            // A DOCX stores widths in twips, often several thousand per column.
            var weights = widths.Select(x => Math.Clamp(Number(Val(x, "w")), 1, 30000)).ToArray();
            var total = weights.Sum();
            foreach (var weight in weights)
                table.Columns.Add(new TableColumn { Width = new GridLength(weight * 100d / total, GridUnitType.Star) });
            var borders = source.Element(_w + "tblPr")?.Element(_w + "tblBorders");
            var grid = BrushFor(Val(borders?.Element(_w + "top"), "color")) ?? Brushes.LightGray;
            var rows = new TableRowGroup();
            foreach (var rowSource in source.Elements(_w + "tr"))
            {
                var row = new TableRow();
                var columns = 0;
                foreach (var cellSource in rowSource.Elements(_w + "tc"))
                {
                    var props = cellSource.Element(_w + "tcPr");
                    var span = Math.Clamp(Number(Val(props?.Element(_w + "gridSpan")), 1), 1, 63);
                    columns += span;
                    if (columns > 63) throw new InvalidDataException("Word 表格列数过多，请导出后查看。");
                    var cell = new TableCell
                    {
                        ColumnSpan = span, Padding = new Thickness(6, 5, 6, 5),
                        Background = BrushFor(Val(props?.Element(_w + "shd"), "fill")) ?? Brushes.White,
                        BorderBrush = grid, BorderThickness = new Thickness(row.Cells.Count == 0 ? 1 : 0, rows.Rows.Count == 0 ? 1 : 0, 1, 1)
                    };
                    foreach (var block in Blocks(cellSource)) cell.Blocks.Add(block);
                    if (cell.Blocks.Count == 0) cell.Blocks.Add(new Paragraph());
                    row.Cells.Add(cell);
                }
                if (row.Cells.Count > 0) rows.Rows.Add(row);
            }
            table.RowGroups.Add(rows);
            return table;
        }
    }
}
