using System.Text.RegularExpressions;

namespace LeysenaAI;

internal static partial class ScheduleRemovalRequest
{
    private const string Verb = @"(?:删除|移除|删掉|删去|删了|删)";
    private const string Job = @"(?:定时任务|计划任务|定时计划|自动化任务|定时提醒)";
    private const string Here = @"(?:(?:当前的?|这个?|本次?|此)(?:会话|对话|聊天)(?:窗口|框)?(?:里面|里|中)?|这里|这儿)";
    private const string Bound = @"(?:(?:已|刚刚|刚才)?(?:绑定|关联))";

    // An empty name means the user referred to the current chat's task. Never fall back
    // to that interpretation when a supplied name is malformed or ambiguous.
    internal static bool TryParse(string input, out string name)
    {
        name = "";
        if (string.IsNullOrWhiteSpace(input) || input.Length > 240 || input.Contains('\r') || input.Contains('\n')) return false;
        var command = Command().Match(input.Trim().TrimEnd('。', '！', '!'));
        if (!command.Success) return false;
        var target = Target().Match(command.Groups["target"].Value.Trim());
        if (!target.Success) return false;
        var candidate = target.Groups["name"].Value.Trim();
        if (candidate.Length == 0) return true;

        var quoted = QuotedName().Match(candidate);
        if (quoted.Success)
            candidate = quoted.Groups["title"].Value.Trim();
        else if (!BareName().IsMatch(candidate) || Ambiguous().IsMatch(candidate))
            return false;
        if (candidate.Length is 0 or > 80) return false;
        name = candidate;
        return true;
    }

    [GeneratedRegex(@"^(?:(?:请你?|麻烦你?|你?帮我|给我|为我|帮忙)\s*)*(?:" +
        Verb + @"(?:一下)?\s*(?<target>.+?)|(?:把|将)\s*(?<target>.+?)\s*" + Verb + @")(?:吧)?$")]
    private static partial Regex Command();

    [GeneratedRegex(@"^(?:(?:" + Bound + @"(?:(?:到|在|至)?" + Here + @")?|" + Here + Bound + @"?|当前)的?\s*)?" +
        @"(?:这(?:一个|个|项|条)|此)?\s*(?:" + Job + @"\s*(?<name>.*)|(?<name>.+?)\s*" + Job + @")$")]
    private static partial Regex Target();

    [GeneratedRegex("""^(?:「(?<title>[^「」]+)」|『(?<title>[^『』]+)』|“(?<title>[^“”]+)”|"(?<title>[^"]+)"|《(?<title>[^《》]+)》)$""")]
    private static partial Regex QuotedName();

    [GeneratedRegex(@"^[\p{L}\p{M}\p{N}_ .·-]+$")]
    private static partial Regex BareName();

    [GeneratedRegex(@"^的|的$|不|别|没|勿|禁止|取消|暂停|解除|解绑|绑定|关联|会话|对话|聊天|记录|历史|消息|结果|通知|卡片|推送|" +
        @"所有|全部|每个|批量|这些|那些|其他|其它|任意|[一二三四五六七八九十两多几\d]+[个条项]|和|以及|或者|并|再|也|" +
        @"吗|呢|能否|是否|可以|怎样|怎么|如何|哪里|如果|示例|举例|功能|方法|教程|步骤|说明|" + Verb + "|" + Job)]
    private static partial Regex Ambiguous();
}
