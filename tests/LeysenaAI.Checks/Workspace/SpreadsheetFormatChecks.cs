using System.IO;
using System.Text;
using DocumentFormat.OpenXml.Packaging;
using DocumentFormat.OpenXml.Validation;
using LeysenaAI;
using S = DocumentFormat.OpenXml.Spreadsheet;

internal static partial class Checks
{
    private static void SpreadsheetFormatChecks()
    {
        const string source = """
            # 采购计划

            ```markdown
            编码 | **名称** | 金额 | 变动 | 备注
            :--- | --- | ---: | ---: | ---
            0007 | 纸张\|A4 | 1,250.50 | -3.25% | =SUM(1,2)
            12345678901234567 | 电脑 | -31.75 | 12% | `@example`
            ```
            """;
        var table = ArtifactFormats.SpreadsheetBody(source);
        Verify(table.StartsWith("编码") && !table.Contains("```"), "spreadsheet requests keep the heading out of the data range");
        var bytes = ArtifactFormats.FromText("采购计划.xlsx", table);
        using (var doc = SpreadsheetDocument.Open(new MemoryStream(bytes), false))
        {
            Verify(!new OpenXmlValidator().Validate(doc).Any(), "workbook OpenXML schema");
            var sheet = doc.WorkbookPart!.WorksheetParts.Single().Worksheet!;
            var rows = sheet.Descendants<S.Row>().Select(r => r.Elements<S.Cell>().ToArray()).ToArray();
            Verify(rows.Length == 3 && rows.All(r => r.Length == 5) && rows[0][1].InnerText == "名称" &&
                sheet.Descendants<S.Pane>().Single().TopLeftCell == "A2", "first row is the frozen table header");
            Verify(rows[1][0].DataType!.Value == S.CellValues.InlineString && rows[1][0].InnerText == "0007" &&
                rows[2][0].DataType!.Value == S.CellValues.InlineString && rows[2][0].InnerText == "12345678901234567" &&
                rows[1][1].InnerText == "纸张|A4", "zero-prefixed codes, long IDs and escaped delimiters are lossless");
            Verify(rows[1][2].DataType!.Value == S.CellValues.Number && rows[1][2].InnerText == "1250.50" &&
                rows[2][2].InnerText == "-31.75" && rows[1][3].InnerText == "-0.0325" && rows[2][3].InnerText == "0.12",
                "grouped decimals, signed numbers and percentages are real numeric cells");
            Verify(!sheet.Descendants<S.CellFormula>().Any() && rows[1][4].InnerText == "=SUM(1,2)",
                "untrusted spreadsheet expressions remain literal text");
        }
        var preview = ArtifactFormats.Preview("数字.xlsx", bytes);
        Verify(preview.Contains("-3.25%") && preview.Contains("12%") &&
            ArtifactFormats.Preview("副本.xlsx", ArtifactFormats.FromText("副本.xlsx", preview)) == preview,
            "spreadsheet percentage styles survive preview and export");
        const string csv = "名称,数量,备注\n纸张,2,\"含逗号,包含\"\"双引号\"\"\n第二行\"";
        var fenced = ArtifactFormats.SpreadsheetBody("\n```csv\n" + csv + "\n```\n");
        var data = ArtifactFormats.FromText("清单.xlsx", fenced);
        var quoted = ArtifactFormats.Preview("清单.xlsx", data);
        Verify(quoted.Contains("纸张\t2\t") && quoted.Contains("第二行") &&
            quoted == ArtifactFormats.Preview("清单.xlsx", ArtifactFormats.FromText("清单.xlsx", quoted)),
            "CSV containing quotes and embedded line breaks keeps the same rows and columns");
        var notes = ArtifactFormats.Preview("原文.xlsx", ArtifactFormats.FromText("原文.xlsx",
            "表前说明\n```tsv\n项目\t价格\n钢材\t80\n```\n表后说明"));
        Verify(notes.IndexOf("项目\t价格") < notes.IndexOf("表前说明") && notes.Contains("表后说明") && notes.Contains("钢材\t80"),
            "table appears first and notes are preserved when converting a complete response");
        var caption = ArtifactFormats.Preview("价格.xlsx", ArtifactFormats.FromText("价格.xlsx",
            "报价如下\n商品,含税价\n剪刀,16\n说明文字"));
        Verify(caption.Contains("商品\t含税价") && caption.Contains("剪刀\t16") && caption.Contains("报价如下") &&
            caption.Contains("说明文字"), "unfenced CSV is parsed even when the model adds explanation");
        var safeCsv = Encoding.UTF8.GetString(ArtifactFormats.FromText("原文.csv",
            "内容\t数值\n\uFEFF=1+1\t-3.25%\n@例子\t-1\n +SUM(2)\t10"));
        Verify(safeCsv.Contains("'\uFEFF=1+1") && safeCsv.Contains("'@例子") && safeCsv.Contains("' +SUM(2)") &&
            safeCsv.Contains("\"-3.25%\"") && safeCsv.Contains("\"-1\""), "CSV formula hardening preserves negative numbers");
        const string multiple = "【工作表 · 明细】\n地区\t数量\n武汉\t8\n\n【工作表 · 汇总】\n合计\t数量\n全部\t8";
        Verify(ArtifactFormats.Preview("多表.xlsx", ArtifactFormats.FromText("多表.xlsx", multiple)).ReplaceLineEndings("\n") == multiple,
            "multi-sheet preview markers survive export");
        foreach (var invalid in new[] { new string('字', 32768), string.Join('\t', Enumerable.Repeat("一", 257)),
            "【工作表 · 重名】\nA\n【工作表 · 重名】\nB" })
        {
            try { ArtifactFormats.FromText("超限.xlsx", invalid); }
            catch (InvalidDataException) { continue; }
            throw new InvalidOperationException("Spreadsheet export accepted invalid sheet data.");
        }
        Console.WriteLine("Verified Excel and CSV headers, data types, formula protection, quoted cells and editable sheet previews.");
    }
}
