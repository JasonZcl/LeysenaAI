using LeysenaAI;

internal static partial class Checks
{
    private static void OfficeIntentChecks()
    {
        (WorkflowKind Kind, string Prompt)[] requests =
        [
            (WorkflowKind.Excel, "帮我做一个包含商品、单价和数量的 Excel 表格"),
            (WorkflowKind.Excel, "请生成 Excel 采购明细"),
            (WorkflowKind.Excel, "请做一张包括商品，单价，数量的 eXceL 表格。"),
            (WorkflowKind.Excel, "请用 Excel 做个采购清单"),
            (WorkflowKind.Excel, "制作一份按类别分组的 Excel 表格"),
            (WorkflowKind.Excel, "把上面的数据保存为 .XLSX"),
            (WorkflowKind.Excel, "可以帮我生成一份采购工作簿吗？"),
            (WorkflowKind.Excel, "生成一份电子表格"),
            (WorkflowKind.Excel, "Create an Excel workbook from the supplied CSV file."),
            (WorkflowKind.Excel, "Convert this Word file to an Excel spreadsheet."),
            (WorkflowKind.Word, "写一份 Word 格式的采购报告"),
            (WorkflowKind.Word, "把 PPT 转成 Word 文档"),
            (WorkflowKind.Word, "把 PDF 转为 .DoCx"),
            (WorkflowKind.Word, "请用 Word 格式输出"),
            (WorkflowKind.Word, "用 Word 写一份采购合同"),
            (WorkflowKind.Word, "Export this report as a Word document."),
            (WorkflowKind.Pdf, "生成一份采购流程说明，导出为 PDF 文件"),
            (WorkflowKind.Pdf, "Word 转 PDF"),
            (WorkflowKind.Pdf, "不要 Excel，帮我生成 PDF。"),
            (WorkflowKind.Pdf, "Export the Excel workbook as a PDF."),
            (WorkflowKind.Pdf, "Turn an existing CSV into a PDF."),
            (WorkflowKind.Csv, "把 Excel 另存为 CSV"),
            (WorkflowKind.Csv, "请导出 Excel 中的数据为 CSV。"),
            (WorkflowKind.Csv, "请生成一个 csv 文件"),
            (WorkflowKind.Csv, "Please export the table as .CSV."),
            (WorkflowKind.Presentation, "把采购记录从 Word 转成一份 PPT")
        ];
        foreach (var selected in new WorkflowKind?[] { null, WorkflowKind.Document })
        {
            foreach (var (kind, prompt) in requests)
                Verify(OfficeWorkflows.Resolve(selected, prompt, ChatTool.None) == kind, $"office file target: {prompt}");
            foreach (var prompt in new[]
            {
                "幻灯片没问题了   你检查一下生成excel word这些有没有问题",
                "请分析这份 Excel 表格", "Excel 生成错误怎么办？", "你能做 Excel 吗？",
                "帮我检查生成 PDF 的问题", "如何生成 Word 文档", "不要生成 PDF，直接回复",
                "请生成一份 Word 大纲", "给我写一个 Excel 公式", "写个导出 Word 的脚本",
                "用 Python 创建 xlsx 文件", "请写一个生成 PDF 的程序", "修复生成 CSV 的功能",
                "开发 Excel 导出工具", "请生成 WordPress 文档", "导出 PDF 的方法",
                "Write a 300-word summary.", "Write a 200 word article about procurement.",
                "Write a Python script to create a CSV file.", "How do I generate a spreadsheet?",
                "Generate a Word document outline", "Write an Excel formula to add two columns."
            })
                Verify(OfficeWorkflows.Resolve(selected, prompt, ChatTool.None) == selected, $"respect normal chat: {prompt}");
        }
        foreach (var selected in Enum.GetValues<WorkflowKind>().Where(k => k != WorkflowKind.Document))
            Verify(OfficeWorkflows.Resolve(selected, "帮我生成 Excel 表格", ChatTool.None) == selected, "respect explicit workflow");
        foreach (var tool in Enum.GetValues<ChatTool>().Where(t => t != ChatTool.None))
            Verify(OfficeWorkflows.Resolve(null, "帮我生成 Excel 表格", tool) == null, "respect explicit chat tool");
        foreach (var (kind, suffix) in new[] { (WorkflowKind.Excel, ".xlsx"), (WorkflowKind.Csv, ".csv"),
            (WorkflowKind.Word, ".docx"), (WorkflowKind.Pdf, ".pdf") })
        {
            var flow = OfficeWorkflows.Get(kind);
            Verify(flow.FileName.EndsWith(suffix) && flow.Format.Contains(kind == WorkflowKind.Csv ? "纯 CSV" : "# ") &&
                !OfficeWorkflows.HasMaterial(kind, flow.Prompt, []) && OfficeWorkflows.HasMaterial(kind, flow.Example, []),
                $"dedicated file prompt and example: {kind}");
        }
        Console.WriteLine("Verified Word, Excel, PDF and CSV request detection, conversions and workflow preservation.");
    }
}
