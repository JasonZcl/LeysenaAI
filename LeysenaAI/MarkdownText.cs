using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;

namespace LeysenaAI;

public sealed partial class MarkdownText : TextBlock
{
    public static readonly DependencyProperty MarkdownProperty = DependencyProperty.Register(nameof(Markdown),
        typeof(string), typeof(MarkdownText), new PropertyMetadata("", OnContentChanged));

    public static readonly DependencyProperty StateProperty = DependencyProperty.Register(nameof(State),
        typeof(ReplyState), typeof(MarkdownText), new PropertyMetadata(ReplyState.Complete, OnContentChanged));

    private static readonly FontFamily CodeFont = new("Cascadia Mono, Consolas");

    public string Markdown { get => (string)GetValue(MarkdownProperty); set => SetValue(MarkdownProperty, value); }
    public ReplyState State { get => (ReplyState)GetValue(StateProperty); set => SetValue(StateProperty, value); }

    private static void OnContentChanged(DependencyObject target, DependencyPropertyChangedEventArgs e) =>
        ((MarkdownText)target).Render();

    private void Render()
    {
        Inlines.Clear();
        if (!string.IsNullOrEmpty(Markdown))
            RenderInlines(Inlines, Markdown, State == ReplyState.Running, FontSize, FontWeight);
    }

    internal static void RenderInlines(InlineCollection inlines, string text, bool plain, double fontSize, FontWeight fontWeight)
    {
        if (text.Length == 0)
            return;
        if (plain)
        {
            inlines.Add(new Run(text));
            return;
        }

        var codeBlock = false;
        var separator = false;
        foreach (var rawLine in text.ReplaceLineEndings("\n").Split('\n'))
        {
            var line = rawLine.TrimEnd();
            if (line.TrimStart().StartsWith("```", StringComparison.Ordinal))
            {
                codeBlock = !codeBlock;
                continue;
            }

            if (separator)
                inlines.Add(new LineBreak());
            separator = true;

            if (codeBlock)
            {
                inlines.Add(new Run(rawLine) { FontFamily = CodeFont, FontSize = 13 });
                continue;
            }

            var heading = ReadHeading(line);
            if (heading.Success)
            {
                var level = heading.Groups[1].Length;
                AddInline(inlines, heading.Groups[2].Value, level == 1 ? 23 : level == 2 ? 18 : 16, FontWeights.SemiBold);
                continue;
            }

            var trimmed = line.TrimStart();
            if (trimmed.StartsWith("- ") || trimmed.StartsWith("* ") || trimmed.StartsWith("+ "))
                line = line[..(line.Length - trimmed.Length)] + "•  " + trimmed[2..];
            AddInline(inlines, line, fontSize, fontWeight);
        }
    }

    private static void AddInline(InlineCollection inlines, string line, double size, FontWeight weight)
    {
        var offset = 0;
        foreach (Match match in InlineFormatting().Matches(line))
        {
            AddRun(line[offset..match.Index], weight);
            if (match.Value[0] == '`')
                inlines.Add(new Run(match.Value[1..^1]) { FontFamily = CodeFont, FontSize = Math.Max(13, size - 1) });
            else
                AddRun(match.Value[2..^2], FontWeights.Bold);
            offset = match.Index + match.Length;
        }
        AddRun(line[offset..], weight);

        void AddRun(string value, FontWeight runWeight)
        {
            if (value.Length > 0)
                inlines.Add(new Run(value) { FontSize = size, FontWeight = runWeight });
        }
    }

    internal static string[]? ReadTableCells(string line)
    {
        var trimmed = line.Trim();
        return trimmed.Length > 2 && trimmed[0] == '|' && trimmed[^1] == '|'
            ? trimmed[1..^1].Split('|', StringSplitOptions.TrimEntries) : null;
    }

    internal static bool IsTableSeparator(string[]? cells, int count) =>
        cells?.Length == count && cells.All(cell => cell.Trim(':') is { Length: >= 3 } dashes && dashes.All(ch => ch == '-'));

    internal static Match ReadHeading(string line) => Heading().Match(line);

    [GeneratedRegex("^(#{1,6})[ \t]+(.+)$")]
    private static partial Regex Heading();

    [GeneratedRegex(@"`[^`]+`|\*\*[^*]+\*\*")]
    private static partial Regex InlineFormatting();
}
