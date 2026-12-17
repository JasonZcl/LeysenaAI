using System.Text.RegularExpressions;

namespace LeysenaAI;

internal static partial class OfficeWorkflows
{
    // Resolve only this turn. Do not change the conversation's selected mode or
    // infer an action from attachments or a previous model reply.
    internal static WorkflowKind? Resolve(WorkflowKind? selected, string prompt, ChatTool tool)
    {
        if (selected is not (null or WorkflowKind.Document) || tool != ChatTool.None ||
            !FormatName().IsMatch(prompt) || OtherRequest().IsMatch(prompt)) return selected;
        if (QuestionEnding().IsMatch(prompt) && !prompt.Contains("帮我") && !prompt.Contains("替我")) return selected;

        // A conversion target wins over the source ("convert this Word file to PDF").
        // Otherwise keep the first requested format ("create an Excel file from this CSV").
        WorkflowKind? requested = null;
        foreach (Match match in FormatName().Matches(prompt))
        {
            var end = match.Index + match.Length;
            var before = prompt.AsSpan(Math.Max(0, match.Index - 144)..match.Index).TrimEnd();
            var after = prompt.AsSpan(end..Math.Min(end + 80, prompt.Length)).TrimStart();
            if (OtherSubject().IsMatch(after) || OtherOutput().IsMatch(before) || NotACommand().IsMatch(before)) continue;
            if (match.Groups["Word"].Success && WordLimit().IsMatch(before)) continue;
            var target = ConversionTarget().IsMatch(before);
            if (!target && (requested != null || !CreateFile().IsMatch(before) && !FormatRequest().IsMatch(after))) continue;
            requested = match.Groups["Word"].Success ? WorkflowKind.Word :
                match.Groups["Excel"].Success ? WorkflowKind.Excel :
                match.Groups["Pdf"].Success ? WorkflowKind.Pdf :
                match.Groups["Csv"].Success ? WorkflowKind.Csv : WorkflowKind.Presentation;
        }
        return requested ?? selected;
    }

    private const RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;

    // English word boundaries would also treat adjoining Chinese characters as
    // part of a word. Keep "做PPT给客户" valid while excluding "pptxgenjs".
    [GeneratedRegex(@"幻灯片|演示文稿|(?<Excel>电子表格|工作簿)|(?<![a-z0-9_])(?:" +
        @"(?<Word>word|docx?)|(?<Excel>excel|xlsx?|spreadsheet|workbook)|(?<Pdf>pdf)|(?<Csv>csv)|" +
        @"pptx?|power\s*point(?:\s+presentation)?|slide\s*deck|slides?|presentation)(?![a-z0-9_])", Options)]
    private static partial Regex FormatName();

    // Commas are allowed in a list of requested columns preceding the format name.
    [GeneratedRegex(@"(?:生成|制作|创建|做|起草|写|设计|输出|导出|保存为|另存为|制成|整理成|整理为|转成|转为|转换成|转换为|改成|改为|变成|" +
        @"(?:来|给我|我要|想要|需要)(?:一|个|份|套|张)|\b(?:make|create|prepare|generate|design|build|produce|export|write|save as|put together)\b)" +
        @"[^。！？!?；;\r\n]{0,128}$", Options)]
    private static partial Regex CreateFile();

    [GeneratedRegex(@"(?:(?:转(?:换)?(?:成|为)?|做成|变成|改成|整理成|制成|输出为|(?:导出|另存|保存)[^。！？!?；;\r\n]{0,64}[为成])\s*(?:一[份个张套])?|" +
        @"->|→|\b(?:convert|turn|export|save)\b[^。！？!?；;\r\n]{0,96}\b(?:into|to|as)\b(?:\s+an?)?)\s*\.?$", Options)]
    private static partial Regex ConversionTarget();

    [GeneratedRegex(@"^(?:的?(?:格式|形式)|文档|文件|表格)?\s*(?:输出|导出(?!为|成)|交付|发给我|给我做|帮我做|(?:生成|制作|写|做)一?[份个张]|呈现|保存)", Options)]
    private static partial Regex FormatRequest();

    [GeneratedRegex(@"\b[0-9]+[-–]?$", Options)]
    private static partial Regex WordLimit();

    // Questions, negations, and requests for an outline or generator should
    // stay in their original workflow even when a creation verb is present.
    [GeneratedRegex(@"(?:只|仅|先)(?:需要|要|想|给我|提供|生成|写|做|列|输出|返回)?[^。！？!?，,；;\r\n]{0,8}(?:大纲|提纲|文案|讲稿|脚本|思路|建议|文字|文本)|" +
        @"(?:怎么办|怎么做|什么原因|有没有问题|是否有问题|有没有故障)[？?！!。\s]*$|\bonly (?:an? )?outline\b", Options)]
    private static partial Regex OtherRequest();

    [GeneratedRegex(@"(?:吗|么)[？?！!。\s]*$", Options)]
    private static partial Regex QuestionEnding();

    [GeneratedRegex(@"(?:如何|怎么|怎样|为什么|为何|教我|教程|支持(?=生成|制作|导出|做)|无法|(?<!能)不能|不要|不想|不必|不用|无需|别(?=给|帮|生成|制作|做|创建|输出|导出|写|用)|不需要|不做|禁止|是否可以|能否直接|修复|排查|检查(?:一下)?(?:之前)?生成|" +
        @"\b(?:how (?:can|do|to|would)|why|do not|don't|without|teach me)\b)[^。！？!?，,；;\r\n]{0,80}$", Options)]
    private static partial Regex NotACommand();

    [GeneratedRegex(@"^(?:表格|文件|文档|document|file|worksheet|spreadsheet|workbook)?(?:生成|制作|导出)?(?:的|用的|所需的)?\s*(?:大纲|提纲|文案|讲稿|演讲稿|发言稿|脚本|思路|建议|图片|背景图|封面图|插图|图标|" +
        @"方法|教程|步骤|功能|插件|代码|工具|软件|程序|生成器|原理|怎么|如何|失败|报错|转为|转成|转换|改为|改成|宏|公式|函数|(?:python|vba|js)\s*(?:代码|脚本|程序|宏)|" +
        @"outline\b|script\b|generator\b|plugin\b|code\b|formula\b|macro\b|function\b|count\b)", Options)]
    private static partial Regex OtherSubject();

    [GeneratedRegex(@"(?:(?:代码|脚本|插件|程序|函数|工具)(?:来|自动|用于|用来)?(?:生成|导出|制作|做)|" +
        @"(?:生成|写|列|起草|给我)(?:一份|一个|一篇)?(?:大纲|提纲|讲稿|文案)|" +
        @"(?:使用|用)\s*(?:python|vba|js)|\b(?:code|script|function|outline|python|vba)\b)[^。！？!?，,；;\r\n]{0,32}$", Options)]
    private static partial Regex OtherOutput();
}
