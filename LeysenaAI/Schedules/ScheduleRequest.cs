using System.Globalization;
using System.Text.RegularExpressions;

namespace LeysenaAI;

internal static partial class ScheduleRequest
{
    public static bool IsCreationRequest(string text) => CreationRequest().IsMatch(text.TrimStart());

    public static bool IsTimingReply(string text) =>
        Interval().IsMatch(text) || ClockTime().IsMatch(text) || CalendarWord().IsMatch(text) ||
        Weekday().IsMatch(text) || AbsoluteDate().IsMatch(text);

    public static ScheduledJob? Parse(string prompt, string? clarification, DateTime now, out string issue)
    {
        var timing = clarification == null ? prompt : prompt + "\n" + clarification;
        var interval = Interval().Matches(timing).LastOrDefault();
        var minutes = interval == null ? 0 : ReadMinutes(interval.Groups[1].Value);
        if (interval?.Groups[2].Value == "小时" && minutes > 0 && minutes <= int.MaxValue / 60)
            minutes *= 60;
        else if (interval != null && (minutes <= 0 || interval.Groups[2].Value == "小时"))
        {
            issue = "请告诉我有效的执行间隔，例如「每隔 5 分钟」。";
            return null;
        }

        var frequency = minutes > 0 ? ScheduleFrequency.Interval :
            timing.Contains("工作日", StringComparison.Ordinal) || Workweek().IsMatch(timing) ? ScheduleFrequency.Weekdays :
            timing.Contains("每周", StringComparison.Ordinal) ? ScheduleFrequency.Weekly :
            timing.Contains("每天", StringComparison.Ordinal) ? ScheduleFrequency.Daily : ScheduleFrequency.Once;
        var date = now.Date;
        var time = TimeOnly.FromDateTime(now);
        if (frequency == ScheduleFrequency.Interval)
        {
            var first = now.AddMinutes(minutes);
            date = first.Date;
            time = TimeOnly.FromDateTime(first);
        }
        else
        {
            // In “每周一下午三点” and “每周二九点”, the weekday is not part of the clock.
            var clockText = Weekday().Replace(Workweek().Replace(timing, " "), " ");
            var clock = ClockTime().Matches(clockText).LastOrDefault();
            if (clock == null || !TryReadClock(clock, out time))
            {
                issue = "你希望什么时候执行？例如「明天 09:00」「每天上午九点」或「每隔 5 分钟」。";
                return null;
            }

            if (frequency == ScheduleFrequency.Weekly)
            {
                var weekday = Weekday().Matches(timing).LastOrDefault();
                if (weekday == null)
                {
                    issue = "你希望每周哪一天执行？例如「每周一 09:00」。";
                    return null;
                }
                const string days = "日一二三四五六";
                var day = weekday.Groups[1].Value[0];
                var target = day == '天' ? 0 : days.IndexOf(day);
                date = date.AddDays((target - (int)date.DayOfWeek + 7) % 7);
            }
            else if (frequency == ScheduleFrequency.Once)
            {
                var calendar = CalendarWord().Matches(timing).LastOrDefault();
                var explicitDate = AbsoluteDate().Matches(timing).LastOrDefault();
                if (explicitDate != null && (calendar == null || explicitDate.Index > calendar.Index))
                {
                    var normalized = explicitDate.Value.Replace('年', '-').Replace('月', '-').TrimEnd('日').Replace('/', '-');
                    if (!DateOnly.TryParseExact(normalized, "yyyy-M-d", CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsedDate))
                    {
                        issue = "请告诉我有效的日期和时间，例如「2027-01-05 09:00」。";
                        return null;
                    }
                    date = parsedDate.ToDateTime(TimeOnly.MinValue);
                }
                else
                {
                    date = calendar?.Value switch
                    {
                        "后天" => date.AddDays(2),
                        "明天" or "明早" or "明晚" => date.AddDays(1),
                        null when time <= TimeOnly.FromDateTime(now) => date.AddDays(1),
                        _ => date
                    };
                }
            }
        }

        var name = TaskName().Match(prompt);
        var title = name.Success ? name.Groups[1].Value : prompt.Split('\n', 2)[0].Trim();
        var elements = new StringInfo(title);
        issue = "";
        return new ScheduledJob
        {
            Name = elements.LengthInTextElements > 24 ? elements.SubstringByTextElements(0, 24) + "…" : title,
            Prompt = prompt,
            Frequency = frequency,
            IntervalMinutes = minutes > 0 ? minutes : 5,
            FirstDate = DateOnly.FromDateTime(date),
            Time = time
        };
    }

    private static bool TryReadClock(Match clock, out TimeOnly time)
    {
        var hour = ReadClockNumber(clock.Groups["hour"].Value);
        var minute = clock.Groups["half"].Success ? 30 :
            clock.Groups["minute"].Success ? ReadClockNumber(clock.Groups["minute"].Value) : 0;
        var period = clock.Groups["period"].Value;
        var afterNoon = period is "下午" or "傍晚" or "晚上" or "今晚" or "明晚" ||
            (period == "中午" && hour is 1 or 2);
        if (hour is >= 1 and < 12 && afterNoon)
            hour += 12;
        if (hour == 12 && period is "凌晨" or "早上" or "上午")
            hour = 0;
        time = default;
        if (hour is < 0 or > 23 || minute is < 0 or > 59)
            return false;
        time = new TimeOnly(hour, minute);
        return true;
    }

    private static int ReadClockNumber(string value)
    {
        // A leading Chinese zero is a placeholder, as in 八点零五分.
        if (value is "零" or "〇") return 0;
        if (value.Length == 2 && value[0] is '零' or '〇')
            return "零一二三四五六七八九".IndexOf(value[1]);
        var number = ReadMinutes(value);
        return number == 0 && value.Any(ch => ch != '0') ? -1 : number;
    }

    private static int ReadMinutes(string value)
    {
        if (int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var number))
            return number;

        const string digits = "零一二三四五六七八九";
        value = value.Replace('两', '二');
        if (value.Length == 1)
            return value[0] == '十' ? 10 : digits.IndexOf(value[0]);
        var tens = value.Split('十', 2);
        if (tens.Length != 2 || tens.Any(part => part.Length > 1))
            return 0;
        return (tens[0].Length == 0 ? 1 : digits.IndexOf(tens[0][0])) * 10 +
            (tens[1].Length == 0 ? 0 : digits.IndexOf(tens[1][0]));
    }

    [GeneratedRegex(@"^(?:(?:请|帮我|给我|麻烦|能否|能不能)\s*)*(?:(?:创建|新建|添加|设置|建)(?:一个|一条|个)?[^。？！?\r\n]{0,55}?(?:定时任务|定时计划|自动化任务|计划任务)(?!的(?:教程|示例|步骤|方法))|(?:每\s*(?:隔\s*)?[0-9一二三四五六七八九十两]+\s*(?:分钟|小时)|每天|每周|每个工作日|今天|明天|后天|今晚|明早|明晚)[^。？！?\r\n]{0,24}?(?:提醒|推送|播报|发送|通知|汇报|汇总|运行|执行|生成|查询|检查)|提醒我)")]
    private static partial Regex CreationRequest();

    [GeneratedRegex(@"每\s*(?:隔\s*)?([0-9]+|[一二三四五六七八九十两]+)\s*(分钟|小时)")]
    private static partial Regex Interval();

    [GeneratedRegex(@"(?:定时任务|任务名(?:称)?|名称|命名为|名为|名字|叫作|叫做|叫)\s*(?:为|是|[：:])?\s*[「『“""]([^」』”""\r\n]{1,80})[」』”""]")]
    private static partial Regex TaskName();

    private const string ClockNumber = @"(?:[0-9]{1,2}|[零〇一二三四五六七八九十两]{1,3})";

    [GeneratedRegex(@"(?<![0-9零〇一二三四五六七八九十两])(?:(?<period>凌晨|早上|上午|中午|下午|傍晚|晚上|今晚|明晚)\s*)?" +
        @"(?<hour>" + ClockNumber + @")(?:[：:](?<minute>[0-9]{2})(?![0-9])|点\s*(?:(?<half>半)|(?<minute>" + ClockNumber + @")\s*分)?)")]
    private static partial Regex ClockTime();

    [GeneratedRegex(@"今天|明天|后天|今晚|明早|明晚")]
    private static partial Regex CalendarWord();

    [GeneratedRegex(@"(?:每\s*)?周([日天一二三四五六])")]
    private static partial Regex Weekday();

    [GeneratedRegex(@"周一\s*(?:至|到|[-–—~～])\s*(?:周)?五")]
    private static partial Regex Workweek();

    [GeneratedRegex(@"(?<![0-9])[0-9]{4}[-/年][0-9]{1,2}[-/月][0-9]{1,2}日?(?![0-9])")]
    private static partial Regex AbsoluteDate();
}
