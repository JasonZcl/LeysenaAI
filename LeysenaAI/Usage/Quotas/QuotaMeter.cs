using System.Windows.Media;

namespace LeysenaAI;

// A provider window is independent of the month selected in the local API ledger.
internal sealed class QuotaMeter(PlanQuotaWindow window, DateTimeOffset now, bool single = false)
{
    public bool Expired => window.ResetsAt <= now;
    public DateTimeOffset? ResetAt => window.ResetsAt;
    public bool Low => !Expired && window.UsedPercent >= 80;
    public bool Empty => !Expired && window.UsedPercent >= 100;
    public bool MainLimit => window.Bucket == "codex";
    internal bool IsRateLimit => window.Bucket == "api";
    public double RemainingValue => Expired ? 0 : 100 - window.UsedPercent;
    public string Period => window.Minutes switch
    {
        null => "当前周期",
        int m when m % 1440 == 0 => $"{m / 1440} 天",
        int m when m % 60 == 0 => $"{m / 60} 小时",
        int m => $"{m} 分钟"
    };
    public string Title => WithLabel(window.Minutes == 10080 ? "每周限额" : Period + "限额");
    public string CardPeriod => WithLabel(window.Minutes switch
    {
        int m when m % 1440 == 0 => $"{m / 1440}d",
        int m when m % 60 == 0 => $"{m / 60}h",
        _ => Period
    });

    private string WithLabel(string period)
    {
        if (window.Bucket is "api" or "budget") return window.Label;
        return window.Label.Length == 0 ? period : window.Label + " · " + period;
    }

    public string ResetLabel => window.ResetsAt is { } at ? $"{at.LocalDateTime:yyyy/MM/dd HH:mm:ss}（本地时间）" : "服务商未提供";
    public DoubleCollection Arc => [Math.PI * (68 - 6) / 6 * RemainingValue / 100, 44];
    public string RemainingText => Expired ? "等待更新" : "剩余 " + Remaining;
    private static string Percent(double value) => value switch
    {
        > 0 and < 0.1 => "<0.1%",
        > 99.9 and < 100 => ">99.9%",
        _ => $"{value:0.#}%"
    };
    public string Remaining => Expired ? "—" : Percent(100 - window.UsedPercent);
    public string Used => Expired ? "等待更新" : $"已用 {Percent(window.UsedPercent)}";
    public string ResetTime => window.ResetsAt is { } reset ? $"本地时间 {reset.LocalDateTime:MM/dd HH:mm}" : "";
    private TimeSpan TimeLeft => (window.ResetsAt ?? now) - now;
    public bool ShowPace => single && window.Minutes > 0 && TimeLeft.TotalMinutes > 0 && TimeLeft.TotalMinutes <= window.Minutes;
    public double Elapsed => ShowPace ? 100 * (1 - TimeLeft.TotalMinutes / window.Minutes!.Value) : 0;
    public string Pace
    {
        get
        {
            if (Empty) return "当前周期额度已用完";
            if (TimeLeft.TotalDays >= 1) return $"均分剩余额度，每天约用总额度的 {Percent((100 - window.UsedPercent) / TimeLeft.TotalDays)}";
            if (TimeLeft.TotalHours >= 1) return $"均分剩余额度，每小时约用总额度的 {Percent((100 - window.UsedPercent) / TimeLeft.TotalHours)}";
            return "距离本周期重置不足 1 小时";
        }
    }

    public string Countdown
    {
        get
        {
            if (window.ResetsAt is not { } reset) return "未提供重置时间";
            if (Expired) return "已到重置时间";
            var delta = reset - now;
            if (delta.TotalMinutes < 1) return "不到 1 分钟后重置";
            // A just-read "5 days 22 hours" must not lose an hour to the first render.
            var remaining = delta.TotalDays >= 1 ? TimeSpan.FromHours(Math.Ceiling(delta.TotalHours))
                : TimeSpan.FromMinutes(Math.Ceiling(delta.TotalMinutes));
            if (remaining.Days > 0)
                return $"{remaining.Days}天" + (remaining.Hours > 0 ? $"{remaining.Hours}小时" : "") + "后重置";
            if (remaining.Hours > 0)
                return $"{remaining.Hours}小时" + (remaining.Minutes > 0 ? $"{remaining.Minutes}分钟" : "") + "后重置";
            return $"{remaining.Minutes}分钟后重置";
        }
    }

    public string Detail => string.Join("\n", new[] { Used, ResetTime, ShowPace ? $"周期已过 {Percent(Elapsed)}，{Pace}" : "" }.Where(s => s.Length > 0));
}
