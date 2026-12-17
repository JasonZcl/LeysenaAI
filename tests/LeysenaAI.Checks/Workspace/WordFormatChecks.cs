using System.IO;
using DocumentFormat.OpenXml.Packaging;
using DocumentFormat.OpenXml.Validation;
using LeysenaAI;
using W = DocumentFormat.OpenXml.Wordprocessing;

internal static partial class Checks
{
    private static void WordFormatChecks()
    {
        const string markdown = """
            ```markdown
            # 采购报价评审
            ## 可核验的输入
            - 价格包含**运费和税费**。
            - 详见[供应商报价](https://example.org/quote)。
            1. 核对需求
            2. 检查货期
            ## 报价明细
            | 物料 | 规格和验收条件 | 金额 |
            | --- | --- | ---: |
            | 打印纸 | A4，80 克，验收时抽查克重 | 1290.50 |
            | 工具箱 | 防水 | 360 |
            ## 后续安排
            1. 跟进交付
            [保留文本](file:///C:/test.txt) [不生成链接](https://user@example.org/)
            ```
            """;
        using var output = new MemoryStream();
        WordExport.Write(output, markdown);
        output.Position = 0;
        using var doc = WordprocessingDocument.Open(output, false);
        CheckValid(doc);
        var main = doc.MainDocumentPart!;
        var body = main.Document!.Body!;
        var headings = body.Elements<W.Paragraph>().Where(p =>
            p.ParagraphProperties?.ParagraphStyleId?.Val?.Value is "Heading1" or "Heading2").ToArray();
        Verify(headings.Length == 4 && headings[0].InnerText == "采购报价评审" && !body.InnerText.Contains('`') &&
            main.StyleDefinitionsPart!.Styles!.Elements<W.Style>().Any(s => s.StyleId == "Heading2" &&
                s.Descendants<W.OutlineLevel>().Single().Val!.Value == 1), "native headings and document outline in fenced model response");
        Verify(main.HyperlinkRelationships.Single().Uri == new Uri("https://example.org/quote") &&
            body.InnerText.Contains("file:///C:/test.txt") && body.InnerText.Contains("https://user@example.org/"),
            "only permitted HTTPS target becomes a relationship");
        var ids = body.Descendants<W.NumberingId>().Select(n => n.Val!.Value).ToArray();
        Verify(ids.Length == 5 && ids[0] == ids[1] && ids[2] == ids[3] && ids[4] != ids[3] &&
            main.NumberingDefinitionsPart!.Numbering!.Descendants<W.NumberingFormat>().Any(n => n.Val!.Value == W.NumberFormatValues.Bullet),
            "bullets and ordered lists are editable and restart independently");
        var table = body.Elements<W.Table>().Single();
        var grid = table.Descendants<W.GridColumn>().Select(c => int.Parse(c.Width!)).ToArray();
        var section = body.GetFirstChild<W.SectionProperties>()!;
        var page = section.GetFirstChild<W.PageSize>()!;
        var margins = section.GetFirstChild<W.PageMargin>()!;
        Verify(grid.Length == 3 && grid[1] > grid[0] && grid.Sum() == page.Width!.Value - margins.Left!.Value - margins.Right!.Value &&
            table.Descendants<W.TableRow>().Count() == 3 && table.Descendants<W.TableHeader>().Count() == 1 &&
            table.Descendants<W.TableCell>().First().Descendants<W.Shading>().Any() &&
            table.Descendants<W.TableCell>().Last().Descendants<W.Justification>().Single().Val!.Value == W.JustificationValues.Right,
            "Word grid fits printable A4 area with styled repeating header and right-aligned amounts");

        using var example = new MemoryStream();
        var longValue = new string('测', 2700);
        WordExport.Write(example, "项目 | 说明\n--- | ---\n货期 | " + longValue +
            "\n\n```cs\n\t# 保留代码\n\n- 保留代码\n```");
        example.Position = 0;
        using var opened = WordprocessingDocument.Open(example, false);
        CheckValid(opened);
        var second = opened.MainDocumentPart!.Document!.Body!;
        Verify(second.Descendants<W.Table>().Single().InnerText.Contains(longValue) && second.Descendants<W.TabChar>().Any() &&
            second.InnerText.Contains("# 保留代码") && second.InnerText.Contains("- 保留代码") &&
            second.Descendants<W.TableRow>().Last().Descendants<W.CantSplit>().Count() == 0,
            "long data rows allow pagination and actual fenced code remains literal");
        var columns = string.Join('|', Enumerable.Repeat("说明", 60));
        var divider = string.Join('|', Enumerable.Repeat("---", 60));
        using var oversized = new MemoryStream();
        try
        {
            WordExport.Write(oversized, columns + "\n" + divider + "\n" +
                string.Join('\n', Enumerable.Repeat(columns, 850)));
            throw new InvalidOperationException("oversized Word table unexpectedly produced an unbounded document");
        }
        catch (InvalidDataException error) when (error.Message.Contains("单元格")) { }
        Console.WriteLine("Verified native Word headings, editable list numbering, hyperlinks, table layout and pagination.");

        static void CheckValid(WordprocessingDocument doc)
        {
            var problem = new OpenXmlValidator().Validate(doc).FirstOrDefault();
            Verify(problem == null, $"Word format validation {problem?.Path?.XPath} {problem?.Description}");
        }
    }
}
