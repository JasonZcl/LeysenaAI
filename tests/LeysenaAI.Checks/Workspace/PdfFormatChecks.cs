using System.IO;
using System.Text;
using LeysenaAI;
using UglyToad.PdfPig;

internal static partial class Checks
{
    private static void PdfFormatChecks()
    {
        var raw = new StringBuilder("""
            # 采购订单核对

            ## 待确认事项
            - **采购员**核对供应商报价和到货时间。
            - 财务复核税率与付款条件。

            | 采购单号 | 物料名称 | 数量 | 处理意见 |
            | --- | --- | ---: | --- |

            """);
        for (var i = 1; i <= 68; i++)
            raw.AppendLine($"| PO-{i:0000} | 打印纸 | {i} | {(i % 4 == 0 ? "核对到货日期，确认后再提交审批。" : "等待收货")} |");
        var data = ArtifactFormats.FromText("采购报告.pdf", raw.ToString());
        using var doc = PdfDocument.Open(data);
        Verify(doc.NumberOfPages >= 3 && doc.GetPages().All(p => p.Text.Contains("采购单号") && p.Text.Contains("处理意见")),
            "each PDF table page contains its column headings");
        var preview = ArtifactFormats.Preview("采购报告.pdf", data);
        Verify(preview.Contains("采购员") && preview.Contains("PO-0001") && preview.Contains("PO-0068") &&
            !preview.Contains('|') && !preview.Contains('#') && !preview.Contains("**") && !preview.Contains("---"),
            "headings, bullets and grid cells remain searchable without Markdown syntax");
        if (Environment.GetEnvironmentVariable("LEYSENAAI_TASK_PREVIEW") is { } output)
            File.WriteAllBytes(Path.Combine(output, "office-table-check.pdf"), data);

        var longText = "| 编号 | 条款 |\n| --- | --- |\n| 001 | " + new string('甲', 5000) + "最终条款 |";
        using var tall = PdfDocument.Open(ArtifactFormats.FromText("长段落.pdf", longText));
        Verify(tall.NumberOfPages >= 3 && tall.GetPages().All(p => p.Text.Contains("条款")) &&
            tall.GetPages().Sum(page => page.Text.Count(c => c == '甲')) == 5000 &&
            tall.GetPage(tall.NumberOfPages).Text.Contains("最终条款"), "an oversized row continues under repeated headers without truncation");
        Verify(doc.GetPages().Concat(tall.GetPages()).SelectMany(p => p.Letters).All(l =>
            l.StartBaseLine.X >= 44 && l.EndBaseLine.X <= 552 && l.StartBaseLine.Y >= 46 && l.StartBaseLine.Y <= 795),
            "PDF text stays inside A4 page margins");
        var wide = "| 物料 | 一 | 二 | 三 | 四 | 五 | 六 | 七 | 八 | 九 |\n" +
            "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n" +
            "| 中号 | 壹 | 贰 | 叁 | 肆 | 伍 | 陆 | 柒 | 捌 | 玖 |";
        var detail = ArtifactFormats.Preview("横向明细.pdf", ArtifactFormats.FromText("横向明细.pdf", wide));
        Verify(detail.Contains("玖") && detail.Split("中号").Length == 3, "wide tables carry row labels into the next column group");
        var fenced = ArtifactFormats.Preview("文稿.pdf", ArtifactFormats.FromText("文稿.pdf", "~~~markdown\n# 中文标题\n- **列表内容**\n~~~"));
        Verify(fenced.Contains("中文标题") && fenced.Contains("列表内容") && !fenced.Contains('#') && !fenced.Contains('*'),
            "a Markdown envelope around the entire document does not change its layout");
        Console.WriteLine("Verified native PDF tables, Chinese text, readable wrapping, repeated headers and oversized row continuation.");
    }
}
