using LeysenaAI;

internal static partial class Checks
{
    private static void WebsiteQuotaParserChecks()
    {
        var now = new DateTimeOffset(new DateTime(2026, 12, 16, 8, 30, 0));
        PlanQuotaSnapshot? Read(string text) => WebsiteQuotaParser.Parse(text, now);
        Verify(Read("每周限额\n剩余 92%\n可重置次数\n2 次") is { ResetCredits: 2 } web &&
            !web.CanRedeemReset(now) &&
            Read("Weekly limit 92% remaining\nAvailable reset credits: 0") is { ResetCredits: 0 } &&
            Read("每周限额\n剩余 92%\n重置时间 10:53\n额度 5") is { ResetCredits: null },
            "explicit website reset counts are informational only");
        var english = Read("""
            Plan usage
            5-hour usage limit
            87.5% remaining
            Resets in 2h 10m
            Weekly usage limit
            6% used
            Resets Dec 22, 2026 at 8:24 AM
            App limits
            Weekly usage limit 55% used
            10%
            20%
            """);
        Verify(english is { Email: "", Plan: "ChatGPT", Balance: null, ResetCredits: null } &&
            english.FetchedAt == now && english.Windows is [
                { Bucket: "codex", Label: "", Minutes: 300, UsedPercent: 12.5 }, { Minutes: 10080, UsedPercent: 6 }] &&
            english.Windows[0].ResetsAt == now.AddMinutes(130) &&
            english.Windows[1].ResetsAt?.LocalDateTime == new DateTime(2026, 12, 22, 8, 24, 0),
            "website usage cards report only explicit percentages and local reset timestamps");

        var chinese = Read("""
            7 天额度
            剩余
            94％
            重置时间：
            2026/12/22 08:24:41（本地时间）
            5小时用量上限 已使用 3% · 2 小时 12 分钟后重置
            """);
        Verify(chinese?.Windows is [{ UsedPercent: 3 }, { UsedPercent: 6 }] &&
            chinese.Windows[0].ResetsAt == now.AddMinutes(132) &&
            chinese.Windows[1].ResetsAt?.LocalDateTime == new DateTime(2026, 12, 22, 8, 24, 41),
            "localized labels, non-ASCII percent and wrapped fields");
        var overview = Read("""
            使用情况和计费
            概览
            当前套餐
            你的订阅通过你的 Apple 账户管理。
            ChatGPT Pro 100
            每月 $100
            查看套餐
            套餐限额
            ChatGPT 和 Codex 共用此额度。
            每周限额
            5天22小时后重置
            剩余 92%
            最近的套餐用量
            每周限额 10% 已用
            """);
        Verify(overview is { Plan: "ChatGPT Pro 100", PlanPrice: "每月 $100", Balance: null,
                Windows: [{ Minutes: 10080, UsedPercent: 8 }] } &&
            overview.Windows[0].ResetsAt == now.AddHours(142), "billing overview reads plan and reset before remaining percent");
        Verify(Read("额度来源：你的 Pro 套餐\n每周限额 · 剩余 92%\n额度\n额度：0\n管理用量")
                is { Plan: "Pro", PlanPrice: "", Balance: "0", Windows: [{ UsedPercent: 8 }] } &&
            Read("每周限额\n5天\n22小时\n后重置\n剩余\n92\n%\n积分\n0") is { Balance: "0", Windows: [{ UsedPercent: 8 }] } &&
            Read("Usage source: Your Pro plan\nWeekly limit · 92% remaining\nCredits: 0") is { Plan: "Pro", Balance: "0" } &&
            Read("每周限额 5天22小时后重置 剩余 92%")?.Windows[0].ResetsAt == now.AddHours(142),
            "visible summary, zero balance and wrapped reset-first readings");
        var billing = Read("""
            Usage and billing
            Current plan
            ChatGPT Plus
            $20 / month
            Plan limits
            5-hour limit
            Resets in 2h 20m
            40% remaining
            Weekly limit
            Resets in 5d 22h · 92% remaining
            Credits: 0
            """);
        Verify(billing is { Plan: "ChatGPT Plus", PlanPrice: "$20 / month", Balance: "0",
                Windows: [{ UsedPercent: 60 }, { UsedPercent: 8 }] } &&
            billing.Windows[0].ResetsAt == now.AddMinutes(140) && billing.Windows[1].ResetsAt == now.AddHours(142),
            "English reset-first billing and supplied zero credit balance");
        Verify(Read("ChatGPT Pro 100\n每月 $100\n每周限额 剩余 92%\n应用限额\n额度：12")
                is { Plan: "ChatGPT", PlanPrice: "", Balance: null } &&
            Read("当前套餐\nSomebody's Secret\n每月 $100\n套餐限额\n每周限额 剩余 92%\n积分：20%")
                is { Plan: "ChatGPT", PlanPrice: "", Balance: null } &&
            Read("每周限额 剩余 92%\n积分\n20\n%")
                is { Plan: "ChatGPT", PlanPrice: "", Balance: null },
            "never infer a price or tier from an unknown name, an upgrade offer, or an app limit");
        Verify(Read("5 hours\n100% left\nResets at 8:30 AM")?.Windows is [{ UsedPercent: 0, ResetsAt: null }] &&
            Read("每周使用量上限\n剩余 94%")?.Windows is [{ Minutes: 10080, UsedPercent: 6 }] &&
            Read("每周用量限制：已用 100%")?.Windows is [{ Minutes: 10080, UsedPercent: 100, ResetsAt: null }] &&
            Read("7-day limit: used 1.3%")?.Windows is [{ UsedPercent: 1.3 }] &&
            Read("7 days 20% used\nResets at 0001-01-01 00:00")?.Windows is [{ ResetsAt: null }],
            "website parser keeps absolute boundaries and does not invent a reset date");
        foreach (var invalid in new[]
        {
            "", "Weekly usage limit\n70%", "5-hour usage limit\n100%\n10%\n20%", "Credits\n7 days 80% left",
            "应用限制\n每周额度 已用 10%", "App limits\nExample\nWeekly limit\nUsed 40%",
            "应用每周限制\n7 天用量上限\n剩余 90%", "App weekly limits\nWeekly usage limit\n70% left",
            "最近的套餐用量\n每周限额\n5天22小时后重置\n剩余 92%", "Recent plan usage\nWeekly limit\n92% remaining",
            "Weekly usage limit\n60% used\nResets 20% left",
            "Weekly usage limit for other apps 50% used", "7天 60% 已用，45% 剩余", "5小时额度 剩余101%",
            "5 hours -1% used", "Weekly limit\nUsed: NaN%", "5h 45% used\n5h 35% used", "5h 45% used\n40% left",
            "7 天额度 80% 用于应用", "输入 5000 tokens", new string('x', 65_537) + "\n5h 45% used"
        })
            Verify(Read(invalid) == null, "website parser rejects unrelated, incomplete or conflicting readings");
    }
}
