using System.Text.RegularExpressions;

namespace LeysenaAI;

internal static partial class ScheduleBindingRequest
{
    private const string Job = @"(?:定时任务|定时计划|计划任务|自动化任务|定时提醒|任务)";
    private const string Here = @"(?:(?:当前的?|本次?|这个?|这次|此|现在的?)(?:会话|对话|聊天)(?:窗口|框|页面)?(?:里面|里|中)?|这里|这儿|这边)";
    private const string Link = @"(?:重新)?(?:绑定|改绑|绑|关联|迁移|转移|移动|挪|移|接入)";
    private const string Action = @"(?<verb>" + Link + @"|转发|推送|发送|发|投递|同步|播报|改发|改成发)";
    private const string Subject = @"(?<subject>[^，,。！!？?\r\n]+?)";
    private const string Prefix = @"^(?:(?:请你?|麻烦你?|你?帮我|帮忙|给我|为我|直接|以后|今后|从现在开始)[，,]?)*(?:将|把|让)?";

    internal static bool IsRequest(string text) => ReadSubject(text) != null;

    internal static bool IsListRequest(string text) => text.Length <= 100 && ListRequest().IsMatch(text);

    [GeneratedRegex(@"^\s*(?:请|帮我|给我|麻烦|你|能不能|可以)*(?:列出|显示|查看|看看|查一下|查查|查询|看一下|打开)?(?:一下|我|有|之前|以前|已有|现在|当前|创建过?的|设置过?的|保存过?的|全部|所有|哪些|的|过|了|\s)*(?:定时任务|计划任务|定时计划|自动化任务)(?:列表|有哪些|有几个|是什么|吗|呢|[ ？?。！!])*$")]
    private static partial Regex ListRequest();

    // A one-job workspace is sufficient only for an unqualified request, never a different name.
    internal static bool IsGeneric(string subject) => GenericWords().Replace(subject, "").Length == 0;

    [GeneratedRegex(@"(?:我|之前|以前|先前|原来|原有|历史|旧|现有|已有|已经|刚才|刚刚|上次|创建|设置|保存|过|那|个|这|条|项|唯一|的|定时任务|计划任务|定时计划|自动化任务|定时提醒|任务|以后|今后|后续|运行|执行|结果|消息|通知|播报|推送|重新|[，,\s])")]
    private static partial Regex GenericWords();

    internal static bool Names(string input, string name)
    {
        var quoted = QuotedName().Matches(input);
        if (quoted.Count != 0)
            return quoted.Count == 1 && string.Equals(quoted[0].Value[1..^1].Trim(), name, StringComparison.OrdinalIgnoreCase)
                && ReadSubject(input) is { } subject && IsGeneric(subject.Replace("「名称」", ""));
        if (!input.Contains(name, StringComparison.OrdinalIgnoreCase)) return false;
        var replaced = input.Replace(name, "「名称」", StringComparison.OrdinalIgnoreCase);
        return ReadSubject(replaced) is { } named && IsGeneric(named.Replace("「名称」", ""));
    }

    [GeneratedRegex(@"^(?:绑定|选择|选)?第?([0-9]{1,6}|[一二三四五六七八九十两])(?:个|项|条|号)?$")]
    private static partial Regex Ordinal();

    internal static int? ChoiceNumber(string text)
    {
        var match = Ordinal().Match(text);
        if (!match.Success) return null;
        var token = match.Groups[1].Value;
        return int.TryParse(token, out var number) ? number : "零一二三四五六七八九十".IndexOf(token.Replace('两', '二'), StringComparison.Ordinal);
    }

    internal static bool RefersToAll(string text) =>
        ReadSubject(text) is { } subject && AllJobs().IsMatch(subject);

    internal static string? ReadSubject(string text)
    {
        if (string.IsNullOrWhiteSpace(text) || text.Length > 320) return null;
        // A quoted name can contain command words and quantifiers. Never treat them as instructions.
        var command = Spaces().Replace(QuotedName().Replace(text.Trim(), "「名称」"), "").TrimEnd('。', '！', '!', '.');
        if (NonRequest().IsMatch(command) || ScheduleRequest.IsCreationRequest(command)) return null;
        var match = Binding().Match(command);
        if (!match.Success) return null;
        var subject = match.Groups["subject"].Value;
        if (TaskReference().IsMatch(subject)) return subject;
        // Quoted task names can omit “定时任务” for explicit links, but not for generic “发送…” requests.
        return subject == "「名称」" && LinkVerb().IsMatch(match.Groups["verb"].Value) ? subject : null;
    }

    [GeneratedRegex(@"[ \t　]+")]
    private static partial Regex Spaces();

    [GeneratedRegex(@"[「『“""《【][^」』”""》】\r\n]+[」』”""》】]")]
    private static partial Regex QuotedName();

    [GeneratedRegex(@"不|没|别|勿|禁止|取消|停止|解除|解绑|已(?:经)?(?:改?绑|关联|迁移)|是否|能否|可以|如何|怎么|为何|为什么|教程|步骤|方法|示例|解释|说明|告诉我|教我|如果|假如|支持|实现|开发|功能|能把|能将|[？?]|(?:新建|创建|新增|添加|设置|建立)(?!过?的)")]
    private static partial Regex NonRequest();

    [GeneratedRegex(Prefix + @"(?:" +
        Subject + @"[，,]?" + Action + @"(?:一下)?(?:到|至|在|给|进|回|入)?" + Here + "|" +
        Action + Subject + @"(?:到|至|在|给|进)" + Here + "|" +
        Subject + @"(?:与|跟|和)" + Here + @"(?<verb>" + Link + @")(?:起来)?|" +
        Here + @"(?:与|跟|和)" + Subject + @"(?<verb>" + Link + @")(?:起来)?" +
        @")(?:吧|一下|[，,]?谢谢|就行了?)?$")]
    private static partial Regex Binding();

    [GeneratedRegex(Job)]
    private static partial Regex TaskReference();

    [GeneratedRegex("^" + Link + "$")]
    private static partial Regex LinkVerb();

    // Only an unqualified set of jobs counts as “all”, never all *results* or a named subset.
    private const string Previous = @"(?:(?:我|之前|以前|原来|已有|现有|历史|之前创建|已经创建|之前设置)的?)*";
    private const string Outputs = @"(?:的?(?:执行|运行|推送)?(?:结果|消息|通知))?";
    [GeneratedRegex("^" + Previous + @"(?:(?:全部|所有|每一个|每个)的?" + Previous + Job +
        Outputs + @"(?:全部|全都|都|全)?|" + Job + @"(?:全部|全都|都|全))(?:重新)?$")]
    private static partial Regex AllJobs();
}
