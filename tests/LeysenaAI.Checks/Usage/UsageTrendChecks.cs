using System.IO;
using System.Windows;
using LeysenaAI;

internal static partial class Checks
{
    private static void UsageTrendChecks(string root)
    {
        var chart = new UsageTrend();
        var month = new DateTime(2024, 2, 1);
        ApiUsage Call(int day, decimal? cost) =>
            new(new DateTimeOffset(month.AddDays(day - 1)).ToUniversalTime(), "test", "model", "对话",
                20, 12, 5, true, false, cost);
        var records = new[]
        {
            Call(1, 1), Call(4, 3), Call(5, null) with { Reported = false }, Call(6, 0),
            Call(29, null), Call(29, 1.5m), Call(29, 42) with { ChatGptPlan = true },
            Call(0, 2), Call(30, 100), Call(1, 100) with { At = new DateTimeOffset(month.AddYears(-1)) }
        };
        chart.Update(records, month, ApiUsage.Money);
        Verify(chart.Points.Count == 29 && chart.Points[^1].Value == 3 && chart.Points.Sum(p => p.Value) == 7,
            "leap month by local calendar date, no previous or future month leakage");
        chart.Metric = TrendMetric.Cost;
        Verify(chart.Points[4] is { Value: null, Incomplete: true } && chart.Points[5] is { Value: 0, Incomplete: false } &&
            chart.Points[^1] is { Value: 1.5m, Incomplete: true } && chart.Points[^1].Detail.Contains("$1.50") &&
            chart.Points[^1].Detail.Contains("会员 1 次") && chart.Points.Sum(p => p.Value) == 5.5m,
            "unknown and zero costs differ, plan charges never enter estimated API spending");
        chart.Period = TrendPeriod.Week;
        Verify(chart.Points.Select(p => p.Value).SequenceEqual([4m, 0m, null, null, 1.5m]) &&
            chart.Points[0].Label == "1–4 日" && chart.Points[^1].Label == "26–29 日",
            "Monday weeks are clipped to the selected month without neighboring dates");
        chart.Metric = TrendMetric.Tokens;
        Verify(chart.Points[1] is { Value: 32m, Incomplete: true } && chart.Points.Sum(p => p.Value) == 192m,
            "token totals include reported plan usage and exclude missing usage");
        chart.Period = TrendPeriod.Month;
        chart.Metric = TrendMetric.Cost;
        chart.Update(records, month, n => $"¥{n * 7:0.00}");
        Verify(chart.Points.Count == 12 && chart.Points[^2].Value == 2 && chart.Points.Sum(p => p.Value) == 7.5m &&
            chart.Top == "¥38.50" && chart.Points[^1].Detail.Contains("¥38.50"),
            "rolling twelve months end at selected month and use the selected currency");

        chart.Update([Call(1, null)], month, ApiUsage.Money);
        Verify(!chart.HasChart && chart.EmptyMessage.Contains("未估价"), "all unpriced requests do not appear free");
        chart.Update([Call(1, 0), Call(2, null)], month, ApiUsage.Money);
        Verify(!chart.HasChart && chart.EmptyMessage.Contains("$0.00") && chart.HasNote, "priced zero and missing costs are separate");
        chart.Update([Call(1, null) with { ChatGptPlan = true }], month, ApiUsage.Money);
        Verify(!chart.HasChart && chart.EmptyMessage.Contains("会员"), "plan-only estimate is not an API bill");
        chart.Period = TrendPeriod.Day;
        chart.Update([], DateTime.Today, ApiUsage.Money);
        Verify(!chart.HasChart && chart.Points.Count == DateTime.Today.Day, "empty current month stops at today");

        var data = Enumerable.Range(1, 29).Select(day => Call(day, day * 5 % 13 * .15m)).Concat(records).ToArray();
        chart.Update(data, month, ApiUsage.Money);
        var view = new UsageTrendView { DataContext = chart };
        view.SetResourceReference(System.Windows.Controls.Control.BackgroundProperty, "SurfaceBrush");
        view.Measure(new Size(600, double.PositiveInfinity));
        view.Arrange(new Rect(0, 0, 600, view.DesiredSize.Height));
        view.UpdateLayout();
        Verify(view.DesiredSize.Height <= 220 && view.DesiredSize.Width <= 600 &&
            view.MetricSwitch.SelectedValue is TrendMetric.Cost && view.PeriodSwitch.SelectedValue is TrendPeriod.Day,
            "trend view fits narrow cards and reflects selected period and metric");
        Capture(view, Path.Combine(root, "usage-trend.png"));
        view.PeriodSwitch.SelectedIndex = 1;
        view.MetricSwitch.SelectedIndex = 0;
        Verify(chart is { Period: TrendPeriod.Week, Metric: TrendMetric.Calls } && chart.Points.Count == 5,
            "both chart segment controls update the data source");
    }
}
