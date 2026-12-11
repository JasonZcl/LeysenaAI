using DocumentFormat.OpenXml;
using DocumentFormat.OpenXml.Packaging;
using DocumentFormat.OpenXml.Wordprocessing;

namespace LeysenaAI;

internal static class WordExport
{
    public static void Write(string path, string markdown)
    {
        using var document = WordprocessingDocument.Create(path, WordprocessingDocumentType.Document);
        var part = document.AddMainDocumentPart();
        var body = new Body();
        part.Document = new Document(body);
        var lines = markdown.ReplaceLineEndings("\n").Split('\n');
        var code = false;
        for (var index = 0; index < lines.Length; index++)
        {
            var line = lines[index];
            var trimmed = line.TrimStart();
            if (trimmed.StartsWith("```", StringComparison.Ordinal))
            {
                code = !code;
                continue;
            }
            if (!code && index + 2 < lines.Length && MarkdownText.ReadTableCells(line) is { Length: > 1 } headers &&
                MarkdownText.IsTableSeparator(MarkdownText.ReadTableCells(lines[index + 1]), headers.Length) &&
                MarkdownText.ReadTableCells(lines[index + 2])?.Length == headers.Length)
            {
                var table = new Table(new TableProperties(new TableBorders(
                    new TopBorder { Val = BorderValues.Single }, new LeftBorder { Val = BorderValues.Single },
                    new BottomBorder { Val = BorderValues.Single }, new RightBorder { Val = BorderValues.Single },
                    new InsideHorizontalBorder { Val = BorderValues.Single }, new InsideVerticalBorder { Val = BorderValues.Single })),
                    new TableGrid(Enumerable.Range(0, headers.Length).Select(_ => new GridColumn())));
                table.Append(CreateRow(headers, header: true));
                for (index += 2; index < lines.Length && MarkdownText.ReadTableCells(lines[index]) is { } cells &&
                    cells.Length == headers.Length; index++)
                    table.Append(CreateRow(cells, header: false));
                index--;
                body.Append(table);
                continue;
            }

            var heading = code ? null : MarkdownText.ReadHeading(line);
            if (heading is { Success: true })
            {
                var level = heading.Groups[1].Length;
                var paragraph = new Paragraph(new ParagraphProperties(new KeepNext(), new OutlineLevel { Val = level - 1 }));
                paragraph.Append(new Run(new RunProperties(new Bold(),
                    new FontSize { Val = level == 1 ? "36" : "28" }), new Text(heading.Groups[2].Value)));
                body.Append(paragraph);
                continue;
            }

            if (!code && trimmed.StartsWithAnyBullet())
                line = "• " + trimmed[2..];
            body.Append(CreateParagraph(line, code: code));
        }
        part.Document.Save();
    }

    private static TableRow CreateRow(string[] cells, bool header)
    {
        var row = new TableRow();
        if (header)
            row.Append(new TableRowProperties(new TableHeader()));
        foreach (var value in cells)
            row.Append(new TableCell(CreateParagraph(value, bold: header)));
        return row;
    }

    private static Paragraph CreateParagraph(string text, bool bold = false, bool code = false)
    {
        var run = new Run();
        if (bold)
            run.RunProperties = new RunProperties(new Bold());
        else if (code)
            run.RunProperties = new RunProperties(new RunFonts { Ascii = "Consolas", HighAnsi = "Consolas" });
        run.Append(new Text(text) { Space = SpaceProcessingModeValues.Preserve });
        return new Paragraph(run);
    }

    private static bool StartsWithAnyBullet(this string text) =>
        text.StartsWith("- ", StringComparison.Ordinal) || text.StartsWith("* ", StringComparison.Ordinal) ||
        text.StartsWith("+ ", StringComparison.Ordinal);
}
