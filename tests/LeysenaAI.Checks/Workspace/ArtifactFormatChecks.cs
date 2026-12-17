using System.IO;
using System.IO.Compression;
using System.Text;
using DocumentFormat.OpenXml.Packaging;
using DocumentFormat.OpenXml.Validation;
using LeysenaAI;
using A = DocumentFormat.OpenXml.Drawing;

internal static partial class Checks
{
    private static void ArtifactFormatChecks(string root)
    {
        const string report = "# 项目汇报\n\n## 第二阶段\n\n阶段完成，准备交付。\n\n| 地区 | 数量 |\n| --- | --- |\n| 上海 | 310 |\n| 天津 | 710 |";
        foreach (var extension in new[] { ".docx", ".xlsx", ".pptx", ".pdf", ".md", ".txt", ".csv", ".py" })
        {
            var fileName = "周报" + extension;
            var data = Task.Run(() => ArtifactFormats.FromText(fileName, report)).GetAwaiter().GetResult();
            var preview = ArtifactFormats.Preview(fileName.ToUpperInvariant(), data);
            Verify(preview.Contains("第二阶段") && preview.Contains("阶段完成") && preview.Contains("天津") && preview.Contains("710"),
                $"{extension} exports and previews Chinese text and table values");
            using var memory = new MemoryStream(data, writable: false);
            using OpenXmlPackage? package = extension switch
            {
                ".docx" => WordprocessingDocument.Open(memory, false),
                ".xlsx" => SpreadsheetDocument.Open(memory, false),
                ".pptx" => PresentationDocument.Open(memory, false),
                _ => null
            };
            if (package != null)
                Verify(!new OpenXmlValidator().Validate(package).Any(), $"{extension} export passes schema validation");
            if (extension == ".xlsx") Verify(preview.Contains("上海\t310"), "table columns remain separate");
            if (extension == ".pptx") Verify(preview.Contains("【第 2 页】"), "presentation preserves slide order");
            if (extension is ".pptx" or ".xlsx" or ".pdf")
            {
                var updated = ArtifactFormats.Preview(fileName, ArtifactFormats.FromText(fileName, preview.Replace("上海", "北京")));
                Verify(updated.Contains("北京") && updated.Count(c => c == '【') == preview.Count(c => c == '【'),
                    $"{extension} edit preserves page/sheet structure without duplicating preview markers");
            }
        }

        const string pitch = """
            ```markdown
            # 采购智能体
            从需求到交付
            ---
            ## **采购流程**
            - **比价**并核对交货日期
            - 整理`询价单`
            ## 下周计划
            - 复核供应商资质
            ```
            """;
        var deck = ArtifactFormats.FromText("项目汇报.pptx", pitch);
        var outline = ArtifactFormats.Preview("项目汇报.pptx", deck);
        Verify(outline.ReplaceLineEndings("\n") ==
            "【第 1 页】\n采购智能体\n从需求到交付\n\n【第 2 页】\n采购流程\n比价并核对交货日期\n整理询价单\n\n【第 3 页】\n下周计划\n复核供应商资质",
            "slide outline excludes Markdown fences, formatting and page-number fields");
        Verify(ArtifactFormats.Preview("再导出.pptx", ArtifactFormats.FromText("再导出.pptx", outline)) == outline,
            "re-exporting slide outlines preserves text and page boundaries");
        using (var presentation = PresentationDocument.Open(new MemoryStream(deck), false))
        {
            var slides = presentation.PresentationPart!.SlideParts.Select(part => part.Slide!).ToArray();
            Verify(slides.Length == 3 && slides.SelectMany(s => s.Descendants<A.Run>()).Any(run =>
                run.Text?.Text == "比价" && run.RunProperties?.Bold?.Value == true), "emphasis survives in editable slide runs");
            Verify(!new OpenXmlValidator().Validate(presentation).Any(), "cover and content layouts validate");
        }
        var detail = new string('测', 2200) + "完成验证";
        var longDeck = ArtifactFormats.FromText("长段落.pptx", "# " + new string('题', 180) + "\n## 内容\n" + detail);
        var longOutline = ArtifactFormats.Preview("长段落.pptx", longDeck);
        Verify(longOutline.Count(c => c == '题') == 180 && longOutline.Count(c => c == '测') == 2200 &&
            longOutline.Count(c => c == '【') >= 8 && longOutline.EndsWith("完成验证"), "very long headings and paragraphs paginate without truncation");
        using (var presentation = PresentationDocument.Open(new MemoryStream(longDeck), false))
        {
            var size = presentation.PresentationPart!.Presentation!.SlideSize!;
            Verify(size.Cx!.Value * 9 == size.Cy!.Value * 16 &&
                presentation.PresentationPart.SlideParts.SelectMany(part => part.Slide!.Descendants<A.Transform2D>())
                    .All(t => t.Offset!.X!.Value >= 0 && t.Offset.Y!.Value >= 0 &&
                        t.Offset.X.Value + t.Extents!.Cx!.Value <= size.Cx.Value &&
                        t.Offset.Y.Value + t.Extents.Cy!.Value <= size.Cy.Value), "slide shapes fit the 16:9 canvas");
        }

        // Exercise the transition between embedded PDF font subsets.
        var chinese = new string(Enumerable.Range(0x4e00, 300).Select(value => (char)value).ToArray());
        var pdf = ArtifactFormats.FromText("多字形.pdf", chinese);
        var restored = ArtifactFormats.Preview("多字形.pdf", pdf);
        Verify(string.Concat(restored.Where(c => c >= '\u4e00' && c < '\u4e00' + 300)) == chinese,
            "PDF text layer preserves more than 255 distinct Chinese characters");

        var csv = ArtifactFormats.FromText("外部数据.csv", "部门,说明\n产品,\"a,b\"\n市场,=1+2");
        var csvText = ArtifactFormats.Preview("外部数据.csv", csv);
        Verify(csvText.Contains("\"a,b\"") && csvText.Contains("\"'=1+2\""), "CSV escaping and formula protection");
        const string code = "   print('中文')\r\n";
        Verify(ArtifactFormats.Preview("a.py", ArtifactFormats.FromText("a.py", code)) == code,
            "code whitespace and line endings survive round-trip");
        var longSource = string.Concat(Enumerable.Repeat("x = 1\r\n", 12_000));
        Verify(ArtifactFormats.FromText("大量.py", longSource).SequenceEqual(Encoding.UTF8.GetBytes(longSource)),
            "plain text and code exports preserve lines beyond the preview row budget");

        static byte[] Archive(params (string Name, string Text)[] entries)
        {
            using var stream = new MemoryStream();
            using (var archive = new ZipArchive(stream, ZipArchiveMode.Create, true))
                foreach (var entry in entries)
                {
                    using var writer = new StreamWriter(archive.CreateEntry(entry.Name).Open());
                    writer.Write(entry.Text);
                }
            return stream.ToArray();
        }

        const string book = """<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="统计" r:id="rId2"/></sheets></workbook>""";
        var sparse = Archive(("xl/workbook.xml", book),
            ("xl/_rels/workbook.xml.rels", """<Relationships><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>"""),
            ("xl/sharedStrings.xml", "<sst><si><r><t>原始</t></r><r><t>值</t></r></si></sst>"),
            ("xl/worksheets/sheet2.xml", """<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="C1"><f>2+2</f><v>4</v></c></row></sheetData></worksheet>"""));
        Verify(ArtifactFormats.Preview("统计.xlsx", sparse).Contains("原始值\t\t4"),
            "shared rich strings, sparse columns, and cached worksheet formula results");

        static void Reject(string name, byte[] bytes)
        {
            try { ArtifactFormats.Preview(name, bytes); }
            catch (InvalidDataException) { return; }
            throw new InvalidOperationException("Unsafe artifact accepted as a preview: " + name);
        }
        Reject("binary.md", [0, 1, 3, 4]);
        Reject("file.dat", Encoding.UTF8.GetBytes("unexpected type"));
        Reject("broken.xlsx", [2, 3, 4]);
        Reject("entities.docx", Archive(("word/document.xml", """<!DOCTYPE doc [<!ENTITY x "data">]><doc><t>&x;</t></doc>""")));
        Reject("too-many-lines.txt", Encoding.UTF8.GetBytes(new string('\n', 10_001) + "content"));
        Reject("large.docx", Archive(("word/document.xml", "<doc><t>" + new string('x', 260_000) + "</t></doc>")));
        Console.WriteLine("Verified safe artifact previews, editable Office exports, PDF Chinese text and code round-trips.");
    }
}
