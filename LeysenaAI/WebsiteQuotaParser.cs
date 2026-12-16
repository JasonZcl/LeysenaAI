using System.Globalization;
using System.Text.RegularExpressions;

namespace LeysenaAI;

// Visible usage cards only. A bare percentage or a configurable app cap is not a plan reading.
internal static class WebsiteQuotaParser
{
    private static Regex Pattern(string expression) => new(expression,
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(60));
    private static readonly Regex OtherSection = Pattern(
        @"^(?:app(?:lication)?s? (?:weekly )?(?:limits?|usage|caps?)|connected apps|limits for apps|credits?\b|code reviews?\b|additional usage|recent plan usage|" +
        @"(?:各个?|每个|第三方)?应用(?:程序)?(?:的)?(?:每周|周)?(?:限制|限额|上限|用量|额度)|已连接的应用|点数|积分|余额|额外用量|代码审查|最近的?套餐用量)");
    private static readonly Regex PlanSection = Pattern(
        @"^(?:(?:your |chatgpt |plan |subscription )?(?:usage limits?|plan usage|rate limits?)|plan limits?|(?:会员|套餐|订阅|ChatGPT)\s*(?:用量|额度|限额)(?:上限|限制)?)$");
    private static readonly Regex CurrentPlan = Pattern(@"^(?:当前套餐|当前方案|(?:your )?current plan)\s*[:：]?$");
    private const string Tier = @"(?:Pro(?: Lite| [0-9]{1,4})?|Plus|Go|Free|Business|Enterprise|Edu|Team)";
    private static readonly Regex PlanName = Pattern(@"^(?:ChatGPT )?" + Tier + "$");
    private static readonly Regex PlanSource = Pattern(
        @"^(?:额度来源\s*[:：]\s*你的\s*(?<tier>" + Tier + @")\s*套餐|(?:(?:usage|limit) )?source:\s*your (?<tier>" + Tier + @") plan)$");
    private const string Money = @"(?:US\$|[$€£¥￥])\s*[0-9]{1,6}(?:[.,][0-9]{1,2})?";
    private static readonly Regex MonthlyPrice = Pattern(@"^(?:每月\s*" + Money + "|" + Money + @"\s*(?:/|per)\s*(?:mo(?:nth)?|月))$");
    private static readonly Regex Credits = Pattern(
        @"^(?:(?:可用|剩余)?(?:额度|点数|积分)(?:余额)?|(?:remaining |available )?credits?(?: remaining| balance)?)\s*[:：]?\s*(?<balance>[0-9]{1,12}(?:\.[0-9]{1,6})?)$");
    private static readonly Regex ResetCredits = Pattern(
        @"^(?:(?:可用|可|剩余)(?:额度)?重置次数|(?:available |remaining )(?:rate[- ]limit )?reset credits?)\s*[:：]?\s*(?<count>[0-9]{1,5})\s*(?:次)?$");
    private static readonly Regex Header = Pattern(
        @"^(?:(?:ChatGPT|Codex)\s+)?(?:(?<short>5[\s‐‑–-]*(?:hours?|hrs?|h|小时))|7[\s‐‑–-]*(?:days?|d|天)|weekly\b|每周|本周)" +
        @"\s*(?:(?:usage\s+)?limits?|(?:使用量|使用|用量)?(?:上限|限制|限额|额度)|使用量|用量)?[\s:：·,，]*(?<body>.*)$");
    private const string Number = @"[0-9]{1,3}(?:\.[0-9]{1,4})?";
    private const string Used = @"(?:used\b|已使用|已用|已消耗)";
    private const string Left = @"(?:remaining\b|left\b|剩余|还剩)";
    // Try the percentage without a prefix first, so all its digits belong to the reading.
    private static readonly Regex Reading = Pattern(
        @"^(?:(?<before>[^%]{1,120}?)[\s·,，|–]*)??" +
        $@"(?:(?:{Used}\s*[:：]?\s*(?<used>{Number})\s*%|(?<used>{Number})\s*%\s*{Used})|" +
        $@"(?:{Left}\s*[:：]?\s*(?<left>{Number})\s*%|(?<left>{Number})\s*%\s*{Left}))[\s·,，|–-]*(?<tail>.*)$");
    private static readonly Regex ResetStart = Pattern(
        @"^(?:resets?\b(?:\s+(?:time|in|at|on)\b)?|重置(?:时间|倒计时|于)?|将在|于)\s*[:：]?\s*");
    private static readonly Regex ResetEnd = Pattern(@"\s*(?:后重置|重置)$");
    private static readonly Regex Duration = Pattern(
        @"^(?:(?<d>[0-9]{1,2})\s*(?:days?|d|天)\s*)?(?:(?<h>[0-9]{1,3})\s*(?:hours?|hrs?|h|小时)\s*)?" +
        @"(?:(?<m>[0-9]{1,4})\s*(?:minutes?|mins?|m|分钟|分)\s*)?(?:(?<s>[0-9]{1,4})\s*(?:seconds?|secs?|s|秒))?\s*后?$");
    private static readonly string[] LocalFormats = [
        "yyyy-M-d H:mm", "yyyy-M-d H:mm:ss", "yyyy/M/d H:mm", "yyyy/M/d H:mm:ss",
        "yyyy年M月d日 H:mm", "yyyy年M月d日 H:mm:ss", "MMM d, yyyy h:mm tt", "MMMM d, yyyy h:mm tt",
        "MMM d, yyyy, h:mm tt", "MMMM d, yyyy, h:mm tt", "MMM d, yyyy H:mm", "MMMM d, yyyy H:mm"
    ];

    internal static PlanQuotaSnapshot? Parse(string text, DateTimeOffset now)
    {
        if (string.IsNullOrWhiteSpace(text) || text.Length > 65_536) return null;
        try
        {
            var lines = text.Replace('％', '%').Split(new[] { '\r', '\n' }, StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
            if (lines.Length > 1_024) return null;
            var windows = new Dictionary<int, PlanQuotaWindow>();
            var excluded = false;
            var plan = "ChatGPT";
            var price = "";
            var planUntil = -1;
            string? balance = null;
            int? resets = null;
            for (var i = 0; i < lines.Length; i++)
            {
                var line = lines[i];
                if (line.Length > 512) continue;
                var current = CurrentPlan.IsMatch(line);
                if (PlanSection.IsMatch(line) || current)
                {
                    excluded = false;
                    planUntil = current ? i + 6 : -1;
                    continue;
                }
                if (excluded) continue;
                // Only the current-plan section can supply a price. Ignore upgrade cards and invoices.
                if (i <= planUntil && PlanName.IsMatch(line))
                {
                    plan = line;
                    planUntil = -1;
                    if (i + 1 < lines.Length && lines[i + 1].Length <= 40)
                    {
                        var value = lines[i + 1];
                        if (!MonthlyPrice.IsMatch(value) && i + 2 < lines.Length && lines[i + 2].Length <= 40)
                            value += " " + lines[i + 2];
                        price = MonthlyPrice.IsMatch(value) ? value : "";
                    }
                    continue;
                }
                if (plan == "ChatGPT" && PlanSource.Match(line) is { Success: true } source)
                    plan = source.Groups["tier"].Value;
                var count = ResetCredits.Match(line);
                if (!count.Success && i + 1 < lines.Length && lines[i + 1].Length <= 12)
                    count = ResetCredits.Match(line + " " + lines[i + 1]);
                if (count.Success && int.TryParse(count.Groups["count"].Value, out var available))
                {
                    if (resets != null && resets != available) return null;
                    resets = available;
                    continue;
                }
                var credits = Credits.Match(line);
                var afterCredits = i + 1;
                if (!credits.Success && i + 1 < lines.Length && lines[i + 1].Length <= 24)
                {
                    credits = Credits.Match(line + " " + lines[i + 1]);
                    afterCredits++;
                }
                if (credits.Success && (afterCredits == lines.Length || !lines[afterCredits].StartsWith('%')))
                    balance = credits.Groups["balance"].Value;
                if (OtherSection.IsMatch(line))
                {
                    excluded = true;
                    continue;
                }
                var header = Header.Match(line);
                if (!header.Success) continue;
                var minutes = header.Groups["short"].Success ? 300 : 10080;
                var body = header.Groups["body"].Value;
                var reading = Reading.Match(body);
                // Time, percent and their labels can be separate elements, in either order.
                var last = i;
                var end = Math.Min(lines.Length, i + 8);
                while (!reading.Success && last + 1 < end && lines[last + 1].Length <= 100)
                {
                    var part = lines[last + 1];
                    if ((Header.IsMatch(part) && !ResetEnd.IsMatch(part)) || OtherSection.IsMatch(part) ||
                        PlanSection.IsMatch(part) || CurrentPlan.IsMatch(part)) break;
                    body = (body + " " + part).Trim();
                    last++;
                    reading = Reading.Match(body);
                }
                if (!reading.Success) continue;
                var before = reading.Groups["before"].Value.Trim();
                if (before.Length != 0 && (!HasReset(before) || ParseReset(before, minutes, now) == null)) continue;
                i = last;
                var used = reading.Groups["used"];
                var number = used.Success ? used.Value : reading.Groups["left"].Value;
                if (!decimal.TryParse(number, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var pct) ||
                    pct is < 0 or > 100) return null;

                var tail = reading.Groups["tail"].Value;
                if (tail.Contains('%')) return null;
                if (tail.Length != 0 && !HasReset(tail)) continue;
                if (before.Length != 0 && tail.Length != 0) return null;
                if (before.Length != 0) tail = before;
                if (i + 1 < lines.Length && lines[i + 1].Length <= 120)
                {
                    var next = lines[i + 1];
                    if (next.Contains('%') && !Header.IsMatch(next) && !OtherSection.IsMatch(next)) return null;
                    if (tail.Length == 0 && HasReset(next)) tail = lines[++i];
                }
                if (tail.Length > 0 && ResetStart.Replace(tail, "").Length == 0 &&
                    i + 1 < lines.Length && lines[i + 1].Length <= 100 && !lines[i + 1].Contains('%'))
                    tail += " " + lines[i + 1];
                var window = new PlanQuotaWindow("codex", "", (double)(used.Success ? pct : 100 - pct),
                    minutes, ParseReset(tail, minutes, now));
                if (windows.TryGetValue(minutes, out var previous) && previous != window) return null;
                windows[minutes] = window;
            }

            return windows.Count == 0 ? null :
                new PlanQuotaSnapshot("", plan, now, windows.Values.OrderBy(w => w.Minutes).ToArray(), resets, balance)
                    { PlanPrice = price };
        }
        catch (RegexMatchTimeoutException) { return null; }
    }

    private static bool HasReset(string text) => ResetStart.IsMatch(text) || ResetEnd.IsMatch(text);

    private static DateTimeOffset? ParseReset(string text, int minutes, DateTimeOffset now)
    {
        if (text.Length == 0) return null;
        var value = ResetEnd.Replace(ResetStart.Replace(text, ""), "").Trim()
            .Replace("（本地时间）", "").Replace("(本地时间)", "").Replace(" at ", " ", StringComparison.OrdinalIgnoreCase).Trim();
        var duration = Duration.Match(value);
        if (duration.Success)
        {
            int Part(string name) => int.TryParse(duration.Groups[name].Value, CultureInfo.InvariantCulture, out var n) ? n : 0;
            var span = new TimeSpan(Part("d"), Part("h"), Part("m"), Part("s"));
            if (span <= TimeSpan.Zero || span > TimeSpan.FromMinutes(minutes) ||
                now.UtcDateTime > DateTime.MaxValue - span || now.DateTime > DateTime.MaxValue - span) return null;
            return now + span;
        }
        // A clock with no date is ambiguous. Do not assume a reset today or infer a calendar year.
        if (!DateTime.TryParseExact(value, LocalFormats, CultureInfo.InvariantCulture, DateTimeStyles.AllowWhiteSpaces,
            out var local) || local.Year is 1 or 9999 || TimeZoneInfo.Local.IsAmbiguousTime(local) || TimeZoneInfo.Local.IsInvalidTime(local)) return null;
        return new DateTimeOffset(local);
    }
}
