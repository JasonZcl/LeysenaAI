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
            if (!code && MarkdownText.ReadTable(lines, index) is { } content)
            {
                var table = new Table(new TableProperties(new TableBorders(
                    new TopBorder { Val = BorderValues.Single }, new LeftBorder { Val = BorderValues.Single },
                    new BottomBorder { Val = BorderValues.Single }, new RightBorder { Val = BorderValues.Single },
                    new InsideHorizontalBorder { Val = BorderValues.Single }, new InsideVerticalBorder { Val = BorderValues.Single })),
                    new TableGrid(content.Headers.Select(_ => new GridColumn())));
                table.Append(CreateRow(part, content.Headers, header: true));
                foreach (var row in content.Rows)
                    table.Append(CreateRow(part, row, header: false));
                index = content.End - 1;
                body.Append(table);
                continue;
            }

            var heading = code ? null : MarkdownText.ReadHeading(line);
            if (heading is { Success: true })
            {
                var level = heading.Groups[1].Length;
                var paragraph = CreateParagraph(part, heading.Groups[2].Value, bold: true, size: level == 1 ? "36" : "28");
                paragraph.ParagraphProperties = new ParagraphProperties(new KeepNext(), new OutlineLevel { Val = level - 1 });
                body.Append(paragraph);
                continue;
            }

            if (!code && trimmed.StartsWithAnyBullet())
                line = "• " + trimmed[2..];
            body.Append(CreateParagraph(part, line, code: code));
        }
        part.Document.Save();
    }

    private static TableRow CreateRow(MainDocumentPart part, string[] cells, bool header)
    {
        var row = new TableRow();
        if (header)
            row.Append(new TableRowProperties(new TableHeader()));
        foreach (var value in cells)
            row.Append(new TableCell(CreateParagraph(part, value, bold: header)));
        return row;
    }

    private static Paragraph CreateParagraph(MainDocumentPart document, string text, bool bold = false, bool code = false,
        string? size = null)
    {
        var paragraph = new Paragraph();
        var parts = code ? [new MarkdownText.Part(text, Code: true)] : MarkdownText.ReadParts(text);
        foreach (var item in parts)
        {
            var properties = new RunProperties();
            if (item.Code)
                properties.Append(new RunFonts { Ascii = "Consolas", HighAnsi = "Consolas" });
            if (bold || item.Bold)
                properties.Append(new Bold());
            if (item.Link != null)
                properties.Append(new Color { Val = "185ABD" });
            if (size != null)
                properties.Append(new FontSize { Val = size });
            if (item.Link != null)
                properties.Append(new Underline { Val = UnderlineValues.Single });
            var run = new Run(properties, new Text(item.Text) { Space = SpaceProcessingModeValues.Preserve });
            if (item.Link is { } address)
            {
                var relationship = document.AddHyperlinkRelationship(address, isExternal: true);
                paragraph.Append(new Hyperlink(run) { Id = relationship.Id });
            }
            else
                paragraph.Append(run);
        }
        return paragraph;
    }

    private static bool StartsWithAnyBullet(this string text) =>
        text.StartsWith("- ", StringComparison.Ordinal) || text.StartsWith("* ", StringComparison.Ordinal) ||
        text.StartsWith("+ ", StringComparison.Ordinal);
}
