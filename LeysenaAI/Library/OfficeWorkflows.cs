namespace LeysenaAI;

internal sealed record OfficeWorkflow(string Title, string FileName, string Prompt, string Format, string Example);

internal static partial class OfficeWorkflows
{
    private static readonly OfficeWorkflow Meeting = new("整理会议纪要", "会议纪要.md",
        "请整理这次会议的纪要，提取关键决定和行动项。",
        "按会议要点、关键决定、行动项、待确认事项组织。只在原文提供时标注负责人和截止时间。",
        "产品周会\n讨论了新版首页、试用反馈和上线节奏。\n决定先向 20 位种子用户开放新版首页。\n林悦负责周三前更新引导文案。\n陈晨负责周五前汇总试用反馈。\n待确认正式上线日期。");

    private static readonly OfficeWorkflow Summary = new("提炼资料摘要", "资料摘要.md",
        "请把这份资料整理成一页摘要，突出重点和待确认的问题。",
        "先写一段总体摘要，再列出关键事实、风险和待确认问题。保留原文中重要的数据与限定条件。",
        "新用户访谈小结\n本轮访谈覆盖 8 位试用用户。\n5 位用户提到首次配置时间过长。\n3 位用户希望能复用已有模板。\n当前样本来自同一行业，需补充其他行业的访谈。");

    private static readonly OfficeWorkflow Weekly = new("起草工作周报", "工作周报.md",
        "请根据这些记录整理一份工作周报。",
        "按本周进展、问题与风险、下周计划组织。保留项目名、数字和来源中的承诺。",
        "本周完成新版首页方案和内部评审。\n已整理 8 条用户反馈，其中 3 条进入设计排期。\n风险：埋点口径仍待数据团队确认。\n下周计划完成试用入口、补充引导文案并安排走查。");

    private static readonly OfficeWorkflow Document = new("生成办公文档", "工作文档.md", "",
        "按用户要求组织文档，确保标题和小节清晰。", Meeting.Example);

    private const string DocumentFormat =
        "首行以 # 标题 写出文档名称，其后用 ## 小节、段落、列表和必要的 Markdown 表格组织完整正文。不要虚构事实、数字、日期或负责人。";

    private const string DataFormat =
        "表头使用清晰的列名，单位写在表头。每行对应一条记录，每行列数一致。数值不用千位分隔符，保留编号的前导零。缺失值留空，计算结果用数值，不输出公式。除非用户要求示例，不虚构数据。";

    private const string DataExample =
        "将采购明细整理为表格，列出物料编号、名称、数量、单价和小计。\n001 文件夹 20 个，单价 3.5 元。\n002 记事本 15 本，单价 6 元。";

    private static readonly OfficeWorkflow Word = new("生成 Word 文档", "Word 文档.docx",
        "请根据以下要求生成 Word 文档。", DocumentFormat + "客户端会将各级标题和表格转换成可编辑的 Word 元素。", Meeting.Example);

    private static readonly OfficeWorkflow Excel = new("生成 Excel 表格", "Excel 表格.xlsx",
        "请根据以下要求生成 Excel 表格。",
        "首行使用 # 工作簿标题，换行后直接输出一张完整的 Markdown 表格，包括表头、分隔行和数据行。不要在表格前后添加解释或小节。" + DataFormat, DataExample);

    private static readonly OfficeWorkflow Pdf = new("生成 PDF 文档", "PDF 文档.pdf",
        "请根据以下要求生成 PDF 文档。", DocumentFormat + "按纸面阅读习惯编排，避免过宽的表格和过长的单行内容。", Summary.Example);

    private static readonly OfficeWorkflow Csv = new("生成 CSV 表格", "数据表.csv",
        "请根据以下要求生成 CSV 表格。",
        "只返回纯 CSV 内容，第一行即表头。用半角逗号分列，含逗号、换行或双引号的字段用双引号包围，字段内部的双引号写成两个双引号。不要添加标题、分隔行或代码围栏。" + DataFormat,
        DataExample);

    private static readonly OfficeWorkflow Presentation = new("生成幻灯片", "幻灯片.pptx",
        "请根据以下主题或资料制作演示文稿。",
        """
        客户端会将你返回的逐页内容制作成可编辑的 PowerPoint 文件（.pptx）。只输出幻灯片正文，不要写制作步骤、代码围栏、下载链接、文件路径或完成说明。
        首行用一个一级标题（# 标题）作为封面，可紧接一行简短副标题。此后每页以一个二级标题（## 本页标题）开始，下面用 2 至 4 条简短的“- ”要点说明，每条独立一行。不要使用表格、分隔线或“第 N 页”等页码前缀。
        用户指定页数时严格遵守，总页数包含封面。如果仅要求一页，在一级标题下直接列要点，不要另加封面。没有指定时根据主题安排清晰的开场、核心内容和结论。
        围绕目标受众和用户提供的素材展开，给出具体内容，不虚构数据、客户、日期或来源。
        """,
        "面向采购团队负责人介绍采购智能体。用 6 页说明采购痛点、需求归类、比价与审批、人工复核和试点计划。");

    public static OfficeWorkflow Get(WorkflowKind kind) => kind switch
    {
        WorkflowKind.Meeting => Meeting,
        WorkflowKind.Summary => Summary,
        WorkflowKind.Weekly => Weekly,
        WorkflowKind.Presentation => Presentation,
        WorkflowKind.Word => Word,
        WorkflowKind.Excel => Excel,
        WorkflowKind.Pdf => Pdf,
        WorkflowKind.Csv => Csv,
        _ => Document
    };

    public static bool HasMaterial(WorkflowKind kind, string prompt, IReadOnlyList<TextAttachment> attachments)
    {
        if (attachments.Count > 0)
            return true;

        var suggestedPrompt = Get(kind).Prompt;
        return !string.IsNullOrWhiteSpace(prompt) && !string.Equals(prompt.Trim(), suggestedPrompt, StringComparison.Ordinal);
    }
}
