using LeysenaAI;

internal static partial class Checks
{
    private static void ScheduleRemovalRequestChecks()
    {
        foreach (var (input, expected) in new (string, string)[]
        {
            ("删除这个定时任务", ""), ("帮我把绑定到这个会话的定时任务删掉", ""),
            ("删除定时任务", ""), ("删除当前对话的定时任务", ""), ("请移除本会话里绑定的定时计划。", ""),
            ("把定时任务「股票」删除", "股票"), ("删除股票定时任务", "股票"),
            ("帮我删除定时任务每日简报", "每日简报"), ("请将本对话的定时任务 “PingCode 日报” 删掉", "PingCode 日报")
        })
            Verify(ScheduleRemovalRequest.TryParse(input, out var name) && name == expected, "parse chat task removal: " + input);

        foreach (var input in new[]
        {
            "删除", "删掉它", "不要删除定时任务", "请把定时任务解绑", "删除定时任务的绑定",
            "仅删除这个定时任务的历史记录", "删除定时任务消息", "删除当前对话", "删除其他会话的定时任务",
            "如何删除定时任务", "删除定时任务吗", "删除定时任务？", "假如删除定时任务", "删除定时任务的示例",
            "「删除这个定时任务」", "删除定时任务「」", "删除定时任务「股票」和「天气」",
            "删除全部定时任务", "把所有定时任务删掉", "删除这两个定时任务", "删除定时任务\n然后通知我"
        })
            Verify(!ScheduleRemovalRequest.TryParse(input, out _), "do not treat as a single chat task removal: " + input);
    }
}
