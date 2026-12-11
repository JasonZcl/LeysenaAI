using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;

namespace LeysenaAI;

public sealed class MessageText : RichTextBox
{
    public static readonly DependencyProperty ContentTextProperty = DependencyProperty.Register(nameof(ContentText),
        typeof(string), typeof(MessageText), new PropertyMetadata("", ContentChanged));

    public static readonly DependencyProperty FormatMarkdownProperty = DependencyProperty.Register(nameof(FormatMarkdown),
        typeof(bool), typeof(MessageText), new PropertyMetadata(false, ContentChanged));

    public static readonly DependencyProperty StateProperty = DependencyProperty.Register(nameof(State),
        typeof(ReplyState), typeof(MessageText), new PropertyMetadata(ReplyState.Complete, ContentChanged));

    private readonly Paragraph _paragraph = new() { Margin = new Thickness(0) };
    private Run? _streamingRun;
    private string _displayedText = "";
    private bool _formatPending;

    public MessageText()
    {
        Document = new FlowDocument(_paragraph) { PagePadding = new Thickness(0) };
        SelectionChanged += (_, _) =>
        {
            if (_formatPending && Selection.IsEmpty)
                UpdateContent();
        };
    }

    public string ContentText { get => (string)GetValue(ContentTextProperty); set => SetValue(ContentTextProperty, value); }
    public bool FormatMarkdown { get => (bool)GetValue(FormatMarkdownProperty); set => SetValue(FormatMarkdownProperty, value); }
    public ReplyState State { get => (ReplyState)GetValue(StateProperty); set => SetValue(StateProperty, value); }

    private static void ContentChanged(DependencyObject target, DependencyPropertyChangedEventArgs args) =>
        ((MessageText)target).UpdateContent();

    private void UpdateContent()
    {
        var text = ContentText ?? "";
        var streaming = State == ReplyState.Running;
        if (_streamingRun != null && (streaming || !Selection.IsEmpty) && text.StartsWith(_displayedText, StringComparison.Ordinal))
        {
            var suffix = text[_displayedText.Length..];
            _displayedText = text;
            _formatPending = !streaming && FormatMarkdown;
            if (suffix.Length > 0)
                _streamingRun.ContentEnd.InsertTextInRun(suffix);
            return;
        }

        _formatPending = false;
        _displayedText = text;
        _streamingRun = null;
        Document.Blocks.Clear();
        _paragraph.Inlines.Clear();
        Document.Blocks.Add(_paragraph);
        if (streaming)
        {
            _streamingRun = new Run(text);
            _paragraph.Inlines.Add(_streamingRun);
        }
        else
        {
            if (!FormatMarkdown || !TryRenderTable(text))
                MarkdownText.RenderInlines(_paragraph.Inlines, text, !FormatMarkdown, FontSize, FontWeight);
        }
    }

    private bool TryRenderTable(string text)
    {
        var lines = text.ReplaceLineEndings("\n").Split('\n');
        var inCode = false;
        for (var index = 0; index < lines.Length - 2; index++)
        {
            if (lines[index].TrimStart().StartsWith("```", StringComparison.Ordinal))
                inCode = !inCode;
            if (inCode || MarkdownText.ReadTableCells(lines[index]) is not { Length: > 1 } headers ||
                MarkdownText.ReadTableCells(lines[index + 1]) is not { } separators ||
                !MarkdownText.IsTableSeparator(separators, headers.Length))
                continue;

            var end = index + 2;
            var rows = new TableRowGroup();
            rows.Rows.Add(Row(headers, header: true));
            while (end < lines.Length && MarkdownText.ReadTableCells(lines[end]) is { } cells && cells.Length == headers.Length)
            {
                rows.Rows.Add(Row(cells, header: false));
                end++;
            }
            if (rows.Rows.Count < 2)
                continue;

            var before = string.Join('\n', lines[..index]).TrimEnd();
            MarkdownText.RenderInlines(_paragraph.Inlines, before, false, FontSize, FontWeight);
            var table = new Table { CellSpacing = 0, Margin = new Thickness(0, 11, 0, 9), FontSize = 13 };
            for (var column = 0; column < headers.Length; column++)
                table.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
            table.RowGroups.Add(rows);
            Document.Blocks.Add(table);

            var trailing = new Paragraph { Margin = new Thickness(0) };
            MarkdownText.RenderInlines(trailing.Inlines, string.Join('\n', lines[end..]).TrimStart('\n'), false, FontSize, FontWeight);
            if (trailing.Inlines.Count > 0)
                Document.Blocks.Add(trailing);
            return true;

            TableRow Row(string[] values, bool header)
            {
                var row = new TableRow();
                row.SetResourceReference(TableRow.BackgroundProperty, header ? "AccentLightBrush" : "SurfaceBrush");
                for (var column = 0; column < values.Length; column++)
                {
                    var paragraph = new Paragraph(new Run(values[column]))
                    {
                        Margin = new Thickness(0),
                        FontWeight = header ? FontWeights.SemiBold : FontWeight,
                        TextAlignment = separators[column].EndsWith(':') ? TextAlignment.Right : TextAlignment.Left
                    };
                    var cell = new TableCell(paragraph)
                    {
                        Padding = new Thickness(9, 6, 9, 6),
                        BorderThickness = new Thickness(0, 0, 0, 1)
                    };
                    cell.SetResourceReference(TableCell.BorderBrushProperty, "DividerBrush");
                    row.Cells.Add(cell);
                }
                return row;
            }
        }
        return false;

    }
}
