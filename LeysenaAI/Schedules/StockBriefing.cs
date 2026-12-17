using System.Globalization;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;

namespace LeysenaAI;

internal sealed record StockBriefingResult(ReplyState State, string Text, string Notice);
internal sealed record TradingDayCache(DateOnly Date, bool? IsTradingDay);

internal static partial class StockBriefing
{
    private const string QuoteAddress = "https://qt.gtimg.cn/q=";
    internal static readonly TimeSpan BeijingOffset = TimeSpan.FromHours(8);

    static StockBriefing() => Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);

    public static bool Matches(string prompt) => prompt.Contains(QuoteAddress, StringComparison.OrdinalIgnoreCase) &&
        prompt.Contains("行情", StringComparison.Ordinal) && prompt.Contains("交易日", StringComparison.Ordinal) &&
        prompt.Contains("播报", StringComparison.Ordinal);

    public static async Task<StockBriefingResult> RunAsync(string prompt, DateTimeOffset started, WorkspaceStore store,
        bool allowNetwork, CancellationToken token = default)
    {
        token.ThrowIfCancellationRequested();
        var beijing = started.ToOffset(BeijingOffset);
        var date = DateOnly.FromDateTime(beijing.DateTime);
        var phase = Phase(TimeOnly.FromDateTime(beijing.DateTime));
        if (phase == null)
            return Skipped("北京时间不在播报时段。");
        if (date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday)
            return Skipped("周末休市。");

        var open = store.GetTradingDay(date);
        if (open == false)
            return Skipped("交易所公告休市。");
        if (open == null)
            return Failed(beijing, $"缺少已核验的 {date.Year} 年沪深交易所休市安排。");

        var list = QuoteList().Match(prompt);
        if (!list.Success)
            return Failed(beijing, "腾讯行情地址缺少有效的沪深股票代码。");
        if (!allowNetwork)
            return Skipped("联网需要本次确认。可在定时任务中选择「立即执行」读取行情。");
        var symbols = list.Groups["symbols"].Value.ToLowerInvariant().Split(',').Distinct().ToArray();
        var address = new Uri(QuoteAddress + string.Join(',', symbols));
        try
        {
            using var lease = store.Network.Open();
            using var response = await lease.Http.Quotes.GetAsync(address, token);
            if (!response.IsSuccessStatusCode)
                return Failed(beijing, $"腾讯行情返回 HTTP {(int)response.StatusCode}。", address);
            var bytes = await response.Content.ReadAsByteArrayAsync(token);
            return Format(Encoding.GetEncoding("GB18030").GetString(bytes), symbols, prompt,
                beijing, DateTimeOffset.UtcNow.ToOffset(BeijingOffset), phase, address);
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            return Failed(beijing, "读取腾讯行情超时。", address);
        }
        catch (HttpRequestException error)
        {
            var reason = error.HttpRequestError switch
            {
                HttpRequestError.NameResolutionError => "无法解析腾讯行情域名。",
                HttpRequestError.SecureConnectionError => "与腾讯行情接口建立 HTTPS 连接失败。",
                _ => "无法连接腾讯行情接口。"
            };
            return Failed(beijing, reason, address);
        }
    }

    internal static bool? ScheduledTradingDay(DateOnly date)
    {
        // The SSE and SZSE 2026 holiday notices list the same closure dates.
        if (date.Year != 2026)
            return null;

        if (date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday)
            return false;

        var day = date.Day;
        return date.Month switch
        {
            1 => day is not (>= 1 and <= 3),
            2 => day is not (>= 15 and <= 23),
            4 => day is not (>= 4 and <= 6),
            5 => day is not (>= 1 and <= 5),
            6 => day is not (>= 19 and <= 21),
            9 => day is not (>= 25 and <= 27),
            10 => day is not (>= 1 and <= 7),
            _ => true
        };
    }

    internal static string? Phase(TimeOnly time)
    {
        if (time < new TimeOnly(9, 15))
            return null;
        if (time < new TimeOnly(9, 25))
            return "集合竞价（竞价参考价）";
        if (time < new TimeOnly(9, 30))
            return "开盘前";
        if (time < new TimeOnly(11, 30))
            return "连续交易";
        if (time <= new TimeOnly(12, 0))
            return "午间休市（上午最后有效行情，无新成交）";
        if (time < new TimeOnly(13, 0))
            return null;
        if (time < new TimeOnly(14, 57))
            return "连续交易";
        return time <= new TimeOnly(15, 0) ? "收盘集合竞价（参考值）" : null;
    }

    internal static StockBriefingResult Format(string response, string[] symbols, string prompt, DateTimeOffset started,
        DateTimeOffset received, string phase, Uri address)
    {
        var expected = symbols.ToHashSet(StringComparer.Ordinal);
        var data = new Dictionary<string, (string Name, decimal Price, decimal Change, DateTime Time)>();
        foreach (Match match in QuoteRow().Matches(response))
        {
            var ticker = match.Groups[1].Value;
            var fields = match.Groups[2].Value.Split('~');
            if (!expected.Contains(ticker) || fields.Length <= 32 || fields[2] != ticker[2..] ||
                !decimal.TryParse(fields[3], NumberStyles.Number, CultureInfo.InvariantCulture, out var price) || price <= 0 ||
                !decimal.TryParse(fields[4], NumberStyles.Number, CultureInfo.InvariantCulture, out var priorClose) || priorClose <= 0 ||
                !decimal.TryParse(fields[32], NumberStyles.Number, CultureInfo.InvariantCulture, out var change) ||
                !DateTime.TryParseExact(fields[30], "yyyyMMddHHmmss", CultureInfo.InvariantCulture, DateTimeStyles.None, out var timestamp) ||
                timestamp.Date != started.Date || timestamp > received.DateTime)
                continue;
            if (!data.TryGetValue(ticker, out var prior) || timestamp > prior.Time)
                data[ticker] = (fields[1].Trim().Replace('|', '｜'), price, change, timestamp);
        }

        if (data.Count == 0)
            return Failed(started, "腾讯接口返回了响应，但清单里没有通过校验的当日报价。", address);

        var labels = StockLabel().Matches(prompt).GroupBy(match => match.Groups[2].Value + match.Groups[3].Value.ToUpperInvariant())
            .ToDictionary(group => group.Key, group => group.First().Groups[1].Value, StringComparer.Ordinal);
        var text = new StringBuilder();
        text.AppendLine("# 股票行情").AppendLine().AppendLine($"北京时间 {started:yyyy-MM-dd HH:mm:ss} · {phase}").AppendLine();
        text.AppendLine("| 股票（代码） | 最新价（元） | 当日涨跌幅 | 报价时间 |").AppendLine("| --- | ---: | ---: | --- |");
        foreach (var ticker in symbols)
        {
            var code = ticker[2..] + "." + ticker[..2].ToUpperInvariant();
            if (!data.TryGetValue(ticker, out var quote))
            {
                var label = labels.TryGetValue(code, out var name) ? $"{name}（{code}）" : code;
                text.AppendLine($"| {label} | 暂未获取 | — | — |");
                continue;
            }

            var delayed = phase == "连续交易" && received.DateTime - quote.Time > TimeSpan.FromMinutes(5) ? "（延迟）" : "";
            text.AppendLine(FormattableString.Invariant($"| {quote.Name}（{code}） | {quote.Price:0.00} | {quote.Change:+0.00;-0.00;0.00}% | {quote.Time:yyyy-MM-dd HH:mm:ss}{delayed} |"));
        }
        text.AppendLine().Append("来源 [腾讯批量行情](").Append(address.AbsoluteUri).Append(')');
        return data.Count == symbols.Length
            ? new StockBriefingResult(ReplyState.Complete, text.ToString(), "")
            : new StockBriefingResult(ReplyState.Partial, text.ToString(), $"收到 {data.Count}/{symbols.Length} 条有效报价。");
    }

    private static StockBriefingResult Skipped(string reason) => new(ReplyState.Skipped, "", reason);

    private static StockBriefingResult Failed(DateTimeOffset time, string reason, Uri? address = null) =>
        new(ReplyState.Failed, $"# 股票行情未取得\n\n北京时间 {time:yyyy-MM-dd HH:mm:ss}。\n\n{reason}" +
            (address == null ? "" : $"\n\n待读取来源 [腾讯批量行情]({address.AbsoluteUri})"), reason);

    [GeneratedRegex(@"https://qt\.gtimg\.cn/q=(?<symbols>(?:(?:sh|sz)[0-9]{6})(?:,(?:sh|sz)[0-9]{6})*)(?![0-9A-Za-z,/?&._%-])", RegexOptions.IgnoreCase)]
    private static partial Regex QuoteList();

    [GeneratedRegex(@"v_((?:sh|sz)[0-9]{6})=""([^""\r\n]*)""")]
    private static partial Regex QuoteRow();

    [GeneratedRegex(@"([\p{L}\p{N}*]+)[（(]([0-9]{6})\.(SH|SZ)[）)]", RegexOptions.IgnoreCase)]
    private static partial Regex StockLabel();
}
