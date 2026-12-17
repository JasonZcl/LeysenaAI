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
        Document = new FlowDocument(_paragraph) { PagePadding = new Thickness(0), LineHeight = 24 };
        IsDocumentEnabled = true;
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
        else if (FormatMarkdown)
            RenderMarkdown(text);
        else
            MarkdownText.RenderInlines(_paragraph.Inlines, text, true, FontSize, FontWeight);
    }

    private void RenderMarkdown(string text)
    {
        var lines = text.ReplaceLineEndings("\n").Split('\n');
        var start = 0;
        var paragraph = _paragraph;
        var inCode = false;
        for (var index = 0; index < lines.Length; index++)
        {
            if (lines[index].TrimStart().StartsWith("```", StringComparison.Ordinal))
                inCode = !inCode;
            if (inCode || MarkdownText.ReadTable(lines, index) is not { } content)
                continue;

            // A FlowDocument element for every cell can stall the UI for a
            // large export. Keep oversized tables selectable as source text.
            if (content.Headers.Length > 24 || (content.Rows.Count + 1) * content.Headers.Length > 1500)
            {
                index = content.End - 1;
                continue;
            }

            RenderRange(start, index);
            Document.Blocks.Add(CreateTable(content));
            paragraph = new Paragraph { Margin = new Thickness(0) };
            start = content.End;
            index = start - 1;
        }
        RenderRange(start, lines.Length);

        void RenderRange(int from, int to)
        {
            var fragment = string.Join('\n', lines[from..to]).Trim('\n');
            if (fragment.Length == 0)
                return;
            MarkdownText.RenderInlines(paragraph.Inlines, fragment, false, FontSize, FontWeight);
            if (paragraph != _paragraph)
                Document.Blocks.Add(paragraph);
        }
    }

    private Table CreateTable(MarkdownText.TableContent content)
    {
        var table = new Table { CellSpacing = 0, Margin = new Thickness(0, 11, 0, 9), FontSize = 13 };
        foreach (var _ in content.Headers)
            table.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });

        var rows = new TableRowGroup();
        rows.Rows.Add(CreateRow(content.Headers, header: true));
        foreach (var values in content.Rows)
            rows.Rows.Add(CreateRow(values, header: false));
        table.RowGroups.Add(rows);
        return table;

        TableRow CreateRow(string[] values, bool header)
        {
            var row = new TableRow();
            row.SetResourceReference(TableRow.BackgroundProperty, header ? "AccentLightBrush" : "SurfaceBrush");
            for (var column = 0; column < values.Length; column++)
            {
                var weight = header ? FontWeights.SemiBold : FontWeight;
                var paragraph = new Paragraph
                {
                    Margin = new Thickness(0),
                    LineHeight = 19,
                    TextAlignment = content.AlignRight[column] ? TextAlignment.Right : TextAlignment.Left
                };
                MarkdownText.AddInline(paragraph.Inlines, values[column], 13, weight);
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
}
