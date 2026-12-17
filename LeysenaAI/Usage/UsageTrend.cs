namespace LeysenaAI;

public enum TrendPeriod { Day, Week, Month }
public enum TrendMetric { Calls, Tokens, Cost }

internal sealed class UsageTrend : ObservableModel
{
    internal sealed record Point(string Label, decimal? Value, double Height, string Detail, bool Incomplete);

    private sealed class Bucket(DateTime start, DateTime end)
    {
        public DateTime Start => start;
        public DateTime End => end;
        public int Calls, Plans, Unpriced, Unreported;
        public long Tokens;
        public decimal Cost;

        public void Add(ApiUsage call)
        {
            Calls++;
            if (call.Reported) Tokens += call.Total;
            else Unreported++;
            if (call.ChatGptPlan) Plans++;
            else if (call.Cost is { } cost) Cost += cost;
            else Unpriced++;
        }

        public decimal? Value(TrendMetric metric) => metric switch
        {
            TrendMetric.Cost => Calls > Plans + Unpriced ? Cost : null,
            TrendMetric.Tokens => Calls > Unreported ? Tokens : null,
            _ => Calls
        };

        public string Detail(Func<decimal, string> money)
        {
            var date = start.ToString("yyyy 年 M 月 d 日") + (start == end ? "" : $" – {end:d 日}");
            if (Calls == 0) return $"{date}\n暂无调用";
            var calls = $"调用 {Calls:N0} 次" + (Plans == 0 ? "" : $"  ·  会员 {Plans:N0} 次");
            var tokens = Calls == Unreported ? "Token 未返回" : $"Token {Tokens:N0}" +
                (Unreported == 0 ? "" : $"  ·  {Unreported:N0} 次未返回");
            var cost = Calls == Plans ? "会员调用不计入 API 费用" :
                Calls == Plans + Unpriced ? "API 费用未估价" :
                $"API 预估费用 {money(Cost)}" + (Unpriced == 0 ? "" : $"  ·  {Unpriced:N0} 次未估价");
            return $"{date}\n{calls}\n{tokens}\n{cost}";
        }
    }

    private Bucket[] _days = [], _weeks = [], _months = [];
    private Func<decimal, string> _money = ApiUsage.Money;
    private string? _noCallsMessage;
    private TrendPeriod _period;
    private TrendMetric _metric;

    public TrendPeriod Period { get => _period; set { if (Set(ref _period, value)) Render(); } }
    public TrendMetric Metric { get => _metric; set { if (Set(ref _metric, value)) Render(); } }
    public IReadOnlyList<Point> Points { get; private set; } = [];
    public string Range { get; private set; } = "";
    public string Top { get; private set; } = "";
    public string Middle { get; private set; } = "";
    public string Note { get; private set; } = "";
    public string EmptyMessage { get; private set; } = "所选时段暂无调用";
    public bool HasNote => Note.Length > 0;
    public bool HasChart => EmptyMessage.Length == 0;

    // Calendar weeks start on Monday, clipped at both ends of the selected month.
    private static int WeekOffset(DateTime day) => ((int)day.DayOfWeek + 6) % 7;

    internal void Update(IReadOnlyList<ApiUsage> records, DateTime selectedMonth, Func<decimal, string> formatMoney,
        string? noCallsMessage = null)
    {
        _money = formatMoney;
        _noCallsMessage = noCallsMessage;
        var month = new DateTime(selectedMonth.Year, selectedMonth.Month, 1);
        var first = month.AddMonths(-11);
        var end = month.AddMonths(1).AddDays(-1);
        var today = DateTime.Today;
        if (end > today) end = today;
        _days = Buckets(month, end, TrendPeriod.Day);
        _weeks = Buckets(month, end, TrendPeriod.Week);
        _months = Buckets(first, end, TrendPeriod.Month);

        // Keep only aggregate values so switching the chart never scans the annual log again.
        var offset = WeekOffset(month);
        foreach (var record in records)
        {
            var date = record.At.LocalDateTime.Date;
            if (date < first || date > end) continue;
            _months[(date.Year - first.Year) * 12 + date.Month - first.Month].Add(record);
            if (date < month) continue;
            _days[date.Day - 1].Add(record);
            _weeks[(date.Day - 1 + offset) / 7].Add(record);
        }
        Render();
    }

    private static Bucket[] Buckets(DateTime start, DateTime end, TrendPeriod period)
    {
        var result = new List<Bucket>();
        while (start <= end)
        {
            var next = period switch
            {
                TrendPeriod.Week => start.AddDays(7 - WeekOffset(start)),
                TrendPeriod.Month => start.AddMonths(1),
                _ => start.AddDays(1)
            };
            result.Add(new Bucket(start, next > end ? end : next.AddDays(-1)));
            start = next;
        }
        return result.ToArray();
    }

    private void Render()
    {
        var buckets = Period switch { TrendPeriod.Week => _weeks, TrendPeriod.Month => _months, _ => _days };
        Range = buckets.Length == 0 ? "" : Period == TrendPeriod.Month
            ? $"{buckets[0].Start:yyyy.M} – {buckets[^1].End:yyyy.M}"
            : buckets[0].Start == buckets[^1].End ? buckets[0].Start.ToString("M 月 d 日")
            : $"{buckets[0].Start:M 月 d 日} – {buckets[^1].End:d 日}";
        var calls = buckets.Sum(b => b.Calls);
        var missing = Metric switch
        {
            TrendMetric.Cost => buckets.Sum(b => b.Unpriced),
            TrendMetric.Tokens => buckets.Sum(b => b.Unreported),
            _ => 0
        };
        var peak = buckets.Max(b => b.Value(Metric));
        EmptyMessage = peak switch
        {
            _ when calls == 0 => _noCallsMessage ?? "所选时段暂无调用",
            null when Metric == TrendMetric.Tokens => "服务商未返回 Token 用量",
            null when missing > 0 => "所选时段的 API 调用尚未估价",
            null => "会员调用不计入 API 费用",
            0 when Metric == TrendMetric.Cost => $"已估价的 API 调用合计 {_money(0)}",
            0 => "已返回的 Token 用量合计为 0",
            _ => ""
        };
        Note = missing == 0 || peak == null ? "" : Metric == TrendMetric.Cost
            ? $"{missing:N0} 次调用未估价" : $"{missing:N0} 次调用未返回 Token";
        var top = peak.GetValueOrDefault();
        if (Metric != TrendMetric.Cost && top > 1) top = decimal.Ceiling(top / 2) * 2;
        string Tick(decimal value) => Metric == TrendMetric.Cost ? _money(value) : value.ToString("N0");
        Top = top > 0 ? Tick(top) : "";
        Middle = top > 0 && (Metric == TrendMetric.Cost || top > 1) ? Tick(top / 2) : "";
        if (Middle == Top) Middle = "";
        Points = buckets.Select(b =>
        {
            var value = b.Value(Metric);
            var height = top > 0 && value > 0 ? Math.Max(2, (double)(value.Value / top) * 94) : 0;
            var incomplete = Metric == TrendMetric.Cost && b.Unpriced > 0 ||
                             Metric == TrendMetric.Tokens && b.Unreported > 0;
            var label = Period switch
            {
                TrendPeriod.Month => b.Start.ToString("M 月"),
                TrendPeriod.Week when b.Start != b.End => $"{b.Start.Day}–{b.End.Day} 日",
                TrendPeriod.Day when buckets.Length > 10 && b.Start.Day != 1 && b.Start.Day != buckets.Length &&
                    (b.Start.Day % 5 != 0 || b.Start.Day > buckets.Length - 3) => "",
                _ => b.Start.Day.ToString()
            };
            return new Point(label, value, height, b.Detail(_money), incomplete);
        }).ToArray();
        Notify("");
    }
}
