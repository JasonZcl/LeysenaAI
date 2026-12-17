using System.ComponentModel;
using System.Diagnostics;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;

namespace LeysenaAI;

public sealed partial class MarkdownText : TextBlock
{
    internal sealed record Part(string Text, bool Bold = false, bool Code = false, Uri? Link = null);
    internal sealed record TableContent(string[] Headers, bool[] AlignRight, IReadOnlyList<string[]> Rows, int End);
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

    internal static void AddInline(InlineCollection inlines, string line, double size, FontWeight weight)
    {
        foreach (var part in ReadParts(line))
        {
            var run = new Run(part.Text) { FontSize = size, FontWeight = part.Bold ? FontWeights.Bold : weight };
            if (part.Code)
            {
                run.FontFamily = CodeFont;
                run.FontSize = Math.Max(13, size - 1);
            }
            if (part.Link is { } address)
            {
                var link = new Hyperlink(run) { NavigateUri = address, ToolTip = address.AbsoluteUri };
                link.SetResourceReference(TextElement.ForegroundProperty, "AccentBrush");
                link.RequestNavigate += (_, args) =>
                {
                    args.Handled = true;
                    try { Process.Start(new ProcessStartInfo(address.AbsoluteUri) { UseShellExecute = true }); }
                    catch (Win32Exception) { }
                };
                inlines.Add(link);
            }
            else
                inlines.Add(run);
        }
    }

    internal static IEnumerable<Part> ReadParts(string line)
    {
        var offset = 0;
        foreach (Match match in InlineFormatting().Matches(line))
        {
            if (match.Index > offset)
                yield return new Part(line[offset..match.Index]);
            if (match.Groups["label"].Success)
            {
                var target = match.Groups["url"].Value;
                yield return match.Value[0] != '!' && Uri.TryCreate(target, UriKind.Absolute, out var uri) &&
                    uri.Scheme is "http" or "https" && uri.Host.Length > 0 && uri.UserInfo.Length == 0
                    ? new Part(match.Groups["label"].Value, Link: uri)
                    : new Part(match.Value);
            }
            else if (match.Value[0] == '`')
                yield return new Part(match.Value[1..^1], Code: true);
            else
                yield return new Part(match.Value[2..^2], Bold: true);
            offset = match.Index + match.Length;
        }
        if (offset < line.Length)
            yield return new Part(line[offset..]);
    }

    internal static TableContent? ReadTable(string[] lines, int index)
    {
        if (index + 1 >= lines.Length || ReadTableCells(lines[index]) is not { Length: > 1 } headers ||
            ReadTableCells(lines[index + 1]) is not { } separators || !IsTableSeparator(separators, headers.Length))
            return null;

        var rows = new List<string[]>();
        index += 2;
        while (index < lines.Length && ReadTableCells(lines[index]) is { } cells && cells.Length == headers.Length)
        {
            rows.Add(cells);
            index++;
        }
        return new TableContent(headers,
            separators.Select(cell => cell.EndsWith(':')).ToArray(), rows, index);
    }

    private static string[]? ReadTableCells(string line)
    {
        // GFM allows either outer pipe to be omitted. A backslash escapes an
        // embedded pipe, so it belongs to the cell instead of starting a column.
        if (!line.Contains('|')) return null;
        var trimmed = line.Trim().Replace("\\|", "\0", StringComparison.Ordinal);
        if (trimmed.StartsWith('|')) trimmed = trimmed[1..];
        if (trimmed.EndsWith('|')) trimmed = trimmed[..^1];
        var cells = trimmed.Split('|', StringSplitOptions.TrimEntries);
        for (var i = 0; i < cells.Length; i++)
            if (cells[i].Contains('\0')) cells[i] = cells[i].Replace('\0', '|');
        return cells;
    }

    private static bool IsTableSeparator(string[] cells, int count) =>
        cells.Length == count && cells.All(cell => cell.Trim(':') is { Length: > 0 } dashes && dashes.All(ch => ch == '-'));

    internal static Match ReadHeading(string line) => Heading().Match(line);

    [GeneratedRegex("^(#{1,6})[ \t]+(.+)$")]
    private static partial Regex Heading();

    [GeneratedRegex(@"`[^`]+`|\*\*[^*]+\*\*|!?\[(?<label>[^\[\]]+)\]\((?<url>[^\s()]+)\)", RegexOptions.NonBacktracking)]
    private static partial Regex InlineFormatting();
}
