namespace LeysenaAI;

internal sealed record OfficeWorkflow(string Title, string FileName, string Prompt, string Format, string Example);

internal static class OfficeWorkflows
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

    public static OfficeWorkflow Get(WorkflowKind kind) => kind switch
    {
        WorkflowKind.Meeting => Meeting,
        WorkflowKind.Summary => Summary,
        WorkflowKind.Weekly => Weekly,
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
