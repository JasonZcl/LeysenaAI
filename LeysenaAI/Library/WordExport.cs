using System.Globalization;
using System.IO;
using System.Xml;
using DocumentFormat.OpenXml;
using DocumentFormat.OpenXml.Packaging;
using DocumentFormat.OpenXml.Wordprocessing;

namespace LeysenaAI;

internal static partial class WordExport
{
    private const int PageWidth = 11906, Margin = 1190, TextWidth = PageWidth - 2 * Margin;
    private const string Typeface = "Microsoft YaHei";

    public static void Write(string path, string markdown)
    {
        using var document = WordprocessingDocument.Create(path, WordprocessingDocumentType.Document);
        Populate(document, markdown);
    }

    internal static void Write(Stream output, string markdown)
    {
        using var document = WordprocessingDocument.Create(output, WordprocessingDocumentType.Document);
        Populate(document, markdown);
    }

    private static void Populate(WordprocessingDocument document, string markdown)
    {
        try { XmlConvert.VerifyXmlChars(markdown); }
        catch (XmlException error) { throw new InvalidDataException("文稿中含有 Word 无法保存的字符。", error); }
        var part = document.AddMainDocumentPart();
        var body = new Body();
        part.Document = new Document(body);
        DefineStyles(part);
        var lines = markdown.ReplaceLineEndings("\n").Split('\n');
        var first = Array.FindIndex(lines, line => !string.IsNullOrWhiteSpace(line));
        var last = Array.FindLastIndex(lines, line => !string.IsNullOrWhiteSpace(line));
        // Models sometimes wrap the entire response in a Markdown fence. Keep
        // actual code blocks literal, including indentation, tabs and blank lines.
        if (last > first && lines[first].Trim().ToLowerInvariant() is "```markdown" or "```md" or "~~~markdown" or "~~~md"
            && lines[last].Trim() == lines[first].Trim()[..3])
        {
            first++;
            last--;
        }

        var lists = new ListNumbering(part);
        var cellsLeft = 50_000;
        string? fence = null;
        for (var index = Math.Max(first, 0); index <= last; index++)
        {
            var line = lines[index];
            var trimmed = line.TrimStart();
            if (fence != null)
            {
                if (trimmed.TrimEnd() == fence) fence = null;
                else body.Append(ParagraphFor(part, line, "CodeBlock", code: true));
                continue;
            }
            if (trimmed.StartsWith("```", StringComparison.Ordinal) || trimmed.StartsWith("~~~", StringComparison.Ordinal))
            {
                lists.End();
                fence = trimmed[..(trimmed.Length - trimmed.TrimStart(trimmed[0]).Length)];
                continue;
            }
            if (trimmed.Length == 0) continue;
            if (lists.Item(trimmed) is { } item)
            {
                var paragraph = ParagraphFor(part, item.Text, "ListParagraph");
                paragraph.ParagraphProperties!.NumberingProperties = new NumberingProperties(
                    new NumberingLevelReference { Val = 0 }, new NumberingId { Val = item.Id });
                if (line.Length != trimmed.Length)
                    paragraph.ParagraphProperties.Indentation = new Indentation
                        { Left = (380 + Math.Min(12, line.Length - trimmed.Length) * 140).ToString(CultureInfo.InvariantCulture), Hanging = "320" };
                body.Append(paragraph);
                continue;
            }
            lists.End();

            if (MarkdownText.ReadTable(lines, index) is { } content)
            {
                cellsLeft -= (content.Rows.Count + 1) * content.Headers.Length;
                if (cellsLeft < 0) throw new InvalidDataException("Word 表格单元格过多，请拆分后导出。");
                body.Append(BuildTable(part, content));
                index = content.End - 1;
                continue;
            }
            var heading = MarkdownText.ReadHeading(trimmed);
            if (heading.Success)
                body.Append(ParagraphFor(part, heading.Groups[2].Value, $"Heading{heading.Groups[1].Length}"));
            else body.Append(ParagraphFor(part, line));
        }
        if (!body.HasChildren)
            throw new InvalidDataException("没有可写入 Word 的正文。");
        body.Append(new SectionProperties(new PageSize { Width = PageWidth, Height = 16838U },
            new PageMargin { Top = 1280, Bottom = 1280, Left = Margin, Right = Margin, Header = 620U, Footer = 620U, Gutter = 0U }));
        part.Document.Save();
    }

    private static void DefineStyles(MainDocumentPart part)
    {
        var styles = new Styles();
        part.AddNewPart<StyleDefinitionsPart>().Styles = styles;
        styles.Append(new Style(new StyleName { Val = "Normal" },
            new StyleParagraphProperties(new WidowControl(), new SpacingBetweenLines { After = "120", Line = "310", LineRule = LineSpacingRuleValues.Auto }),
            new StyleRunProperties(new RunFonts { Ascii = "Calibri", HighAnsi = "Calibri", EastAsia = Typeface },
                new Color { Val = "26364E" }, new FontSize { Val = "22" }))
            { StyleId = "Normal", Type = StyleValues.Paragraph, Default = true });
        for (var level = 1; level <= 6; level++)
        {
            styles.Append(new Style(new StyleName { Val = $"heading {level}" }, new BasedOn { Val = "Normal" },
                new NextParagraphStyle { Val = "Normal" }, new PrimaryStyle(),
                new StyleParagraphProperties(new KeepNext(), new KeepLines(),
                    new SpacingBetweenLines { Before = level == 1 ? "0" : "230", After = level == 1 ? "230" : "120" },
                    new OutlineLevel { Val = level - 1 }),
                new StyleRunProperties(new Bold(), new Color { Val = level == 1 ? "172D50" : "275497" },
                    new FontSize { Val = level switch { 1 => "40", 2 => "30", 3 => "26", _ => "23" } }))
                { StyleId = $"Heading{level}", Type = StyleValues.Paragraph });
        }
        foreach (var (id, name, after) in new[] { ("ListParagraph", "List Paragraph", "80"), ("CodeBlock", "Code Block", "0"),
            ("TableText", "Table Text", "0") })
            styles.Append(new Style(new StyleName { Val = name }, new BasedOn { Val = "Normal" },
                new StyleParagraphProperties(new SpacingBetweenLines { After = after, Line = "278", LineRule = LineSpacingRuleValues.Auto }))
                { StyleId = id, Type = StyleValues.Paragraph });
    }

    private static Paragraph ParagraphFor(MainDocumentPart document, string text, string style = "Normal",
        bool code = false, bool header = false)
    {
        var paragraph = new Paragraph(new ParagraphProperties(new ParagraphStyleId { Val = style }));
        var parts = code ? [new MarkdownText.Part(text, Code: true)] : MarkdownText.ReadParts(text);
        foreach (var item in parts)
        {
            var properties = new RunProperties();
            if (item.Code)
                properties.Append(new RunFonts { Ascii = "Consolas", HighAnsi = "Consolas", EastAsia = Typeface });
            if (header || item.Bold) properties.Append(new Bold());
            if (header || item.Link != null)
                properties.Append(new Color { Val = header ? "FFFFFF" : "185ABD" });
            if (item.Code || style == "TableText") properties.Append(new FontSize { Val = "20" });
            if (item.Link != null) properties.Append(new Underline { Val = UnderlineValues.Single });
            var run = new Run(properties);
            var start = 0;
            for (var i = 0; i <= item.Text.Length; i++)
            {
                if (i < item.Text.Length && item.Text[i] != '\t') continue;
                if (i > start) run.Append(new Text(item.Text[start..i]) { Space = SpaceProcessingModeValues.Preserve });
                if (i < item.Text.Length) run.Append(new TabChar());
                start = i + 1;
            }
            if (item.Link is { } address)
            {
                var relationship = document.AddHyperlinkRelationship(address, isExternal: true);
                paragraph.Append(new Hyperlink(run) { Id = relationship.Id });
            }
            else paragraph.Append(run);
        }
        return paragraph;
    }
}
