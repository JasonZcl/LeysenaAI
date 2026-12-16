using System.IO;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Xml;
using LeysenaAI;

internal static partial class Checks
{
    private static async Task UsageScopeChecks(string root)
    {
        var folder = Path.Combine(root, "usage-scopes");
        var profile = new ModelSettings
        {
            Provider = ModelProvider.Compatible, PresetId = "deepseek", Model = "deepseek-flash",
            Name = "工作账号", BaseUrl = "https://api.deepseek.com"
        };
        var second = profile with { Id = Guid.NewGuid() };
        var claude = new ModelSettings { Provider = ModelProvider.Claude, PresetId = "claude",
            Name = "日常", Model = "claude-test", BaseUrl = ModelPresets.Find("claude")!.BaseUrl };
        var now = DateTimeOffset.Now;
        var id = UsageLedger.ConnectionKey(profile.Id);
        var other = UsageLedger.ConnectionKey(second.Id);
        using (var store = new WorkspaceStore(folder))
        {
            store.SaveModelProfiles(new(profile.Id, [profile, second, claude]));
            store.SaveBudget(20);
            var historical = new ApiUsage(now, "DeepSeek", profile.Model, "聊天", 111, 11, 10, true, false, 1);
            File.WriteAllText(store.UsagePath(DateTime.Today), JsonSerializer.Serialize(historical) + "\n");
            var usage = new UsageLedger(store);
            usage.SetConnections([profile, second, claude]);
            Verify(usage.BudgetText == "20" && usage.MonthlyCost == "$1.00" && usage.BudgetPercent == 5, "read legacy budget and usage");
            var first = historical with { ConnectionId = profile.Id, Cost = 8m };
            usage.Record(first);
            usage.Record(first with { ConnectionId = second.Id, Cost = 2m, Activity = "定时任务" });
            usage.Record(first with { Provider = claude.ConnectionLabel, Model = claude.Model, ConnectionId = claude.Id, Cost = null });
            usage.Record(first with { At = now.AddMonths(-1), Cost = 45m });
            usage.Record(first with { At = now.AddMonths(-1), ConnectionId = second.Id, Cost = 12m });
            usage.Record(first with { At = now.AddMonths(-12), Cost = 999m });
            var calls = new List<ApiUsage>();
            var exchange = new ModelExchange(profile with { ApiKey = "fixture-billing-private" }, "工具", calls.Add);
            exchange.Finish();
            Verify(calls.Single().ConnectionId == profile.Id && !JsonSerializer.Serialize(calls).Contains("fixture-billing-private"),
                "meter attaches only the active connection id");
            usage.SelectScope("p:DeepSeek");
            Verify(usage.MonthlyCost == "$11.00" && usage.Calls == "3" && usage.CallBreakdown.Contains("定时任务 1 次") &&
                usage.Connections.Length == 3 && usage.Connections.Select(c => c.Label).Distinct().Count() == 3,
                "provider filter aggregates legacy and new calls, disambiguates duplicate names");
            usage.BudgetText = "13";
            usage.SaveBudget();
            usage.SelectScope(id);
            Verify(usage.Calls == "1" && usage.ShowLegacyHint && usage.MonthlyCost == "$8.00" && usage.BudgetText == "",
                "old calls are never allocated to one of multiple connections");
            usage.RateText = "7";
            usage.SaveRate();
            usage.SetCurrency(true);
            usage.BudgetText = "56";
            usage.SaveBudget();
            Verify(usage.BudgetPercent == 100 && usage.BudgetRows.Length == 3 && usage.AlertKey == id &&
                usage.Alert.Contains("2 项") && usage.CurrentCost == "¥77.00" && usage.MonthlyCost == "¥56.00",
                "provider, connection and global budget warnings are independent");
            usage.SetCurrency(false);
            usage.SaveBudget();
            usage.SetCurrency(true);
            usage.RateText = "7.5";
            usage.SaveRate();
            Verify(usage.BudgetText == "56" && usage.BudgetLabel.Contains("已超出 ¥4.00"), "re-saving converted amount preserves original denomination");
            usage.RateText = "0";
            usage.SaveRate();
            Verify(usage.RateFeedback.Contains("请输入") && usage.MonthlyCost == "¥60.00", "invalid rate does not replace currency settings");
            usage.SavePrice(profile, new(15m, 1.5m, 75m), true);
            Verify(usage.PriceFor(profile) == new TokenRate(2m, .2m, 10m) && usage.PriceEntry(profile)!.Yuan, "yuan-denominated custom tariff");
            usage.SelectScope(other);
            Verify(!usage.HasBudget && usage.BudgetPercent == 0 && usage.HasAlert && usage.MonthlyCost == "¥15.00",
                "inactive connection budget does not leak to another connection");
            usage.SelectScope(UsageLedger.ConnectionKey(claude.Id));
            Verify(usage.MonthlyCost == "未估价" && usage.HasDashboard, "unpriced provider and official console");
            usage.SelectScope(null);
            Verify(usage.BudgetText == "150" && usage.ProviderRows.Count() == 2 && usage.Models.Count() == 4,
                "USD global budget and service breakdown");
            usage.MoveMonth(-1);
            Verify(usage.MonthlyCost == "¥427.50" && !usage.HasBudget && usage.HasAlert, "month changes do not modify current alerts");
            usage.MoveMonth(0);
            var text = File.ReadAllText(store.UsagePath(DateTime.Today));
            Verify(text.Contains("\"Cost\":8") && !text.Contains("工作账号") && !text.Contains(profile.BaseUrl),
                "USD source records are not rewritten with rates, URLs or aliases");
        }

        var window = Open(folder);
        try
        {
            var session = (WorkspaceSession)window.DataContext;
            var ledger = session.Usage;
            Verify(ledger.Yuan && ledger.BudgetRows.Length == 3 && ledger.CurrentCost == "¥82.50" &&
                ledger.PriceFor(profile) == new TokenRate(2m, .2m, 10m), "budget and currency persistence");
            window.Width = 980;
            window.Height = 690;
            window.BudgetAlert.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            var page = window.UsageOverview;
            Verify(session.ShowUsage && ledger.Scope == id && page.AmountBox.Text == "56", "alert opens the affected connection");
            ledger.Trend.Period = TrendPeriod.Month;
            ledger.Trend.Metric = TrendMetric.Cost;
            for (var i = 0; i < 100 && ledger.Trend.Points.Sum(p => p.Value) != 53; i++) await Task.Delay(15);
            Verify(ledger.Trend.Points.Count == 12 && ledger.Trend.Points.Sum(p => p.Value) == 53,
                "annual chart follows connection and excludes 13th calendar month");
            Capture((FrameworkElement)window.Content, Path.Combine(root, "usage-scoped.png"));
            page.ConnectionFilter.SelectedIndex = 0;
            await Task.Yield();
            Verify(ledger.Scope == "p:DeepSeek" && ledger.Trend.Points.Sum(p => p.Value) == 68, "UI resets to provider");
            page.ProviderFilter.SelectedIndex = 0;
            await Task.Yield();
            Verify(ledger.Scope == UsageLedger.All && ledger.Calls == "4", "UI clears the provider selection");
            page.RatePanel.Visibility = Visibility.Visible;
            await Task.Delay(90);
            Capture((FrameworkElement)window.Content, Path.Combine(root, "usage-rate.png"));
            ledger.SelectScope(id);
            ledger.BudgetText = "0";
            ledger.SaveBudget();
            Verify(ledger.BudgetRows.Length == 2 && ledger.AlertKey == "p:DeepSeek", "closing a budget leaves other alerts intact");
            ledger.SelectScope("p:DeepSeek");
            ledger.BudgetText = "4.001";
            ledger.SaveBudget();
            Verify(ledger.Feedback.StartsWith("请输入") && ledger.BudgetRows.Length == 2, "reject fractions smaller than one cent");
            session.OpenToolSettings();
            await Task.Yield();
            Verify(window.SharedTools.PriceConnection.Items.Cast<ToolSettingsPage.Option>().Select(row => row.Label).Distinct().Count() == 3,
                "identical account names remain distinct in the price editor");
            window.SharedTools.ShowPrice(profile.Id);
            Verify(window.SharedTools.PriceCurrency.SelectedIndex == 1 && window.SharedTools.InputPrice.Text == "15",
                "pricing editor restores the original RMB rates");
            window.SharedTools.ShowPrice(second.Id);
            window.SharedTools.InputPrice.Text = "7.5";
            window.SharedTools.CachePrice.Text = "0";
            window.SharedTools.OutputPrice.Text = "15";
            window.SharedTools.SavePrice.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Verify(ledger.PriceFor(second) == new TokenRate(1m, 0m, 2m) && ledger.PriceEntry(second)!.Yuan,
                "saving RMB rates in the editor uses the active currency and correct connection");
            await Task.Delay(60);
            Capture((FrameworkElement)window.Content, Path.Combine(root, "usage-pricing.png"));
        }
        finally { window.Close(); }

        using (var store = new WorkspaceStore(Path.Combine(root, "archived-usage")))
        {
            var ledger = new UsageLedger(store);
            ledger.Record(new ApiUsage(now.AddMonths(-1), "archive.example", "model", "聊天", 1, 2, 0, true, false, 3)
                { ConnectionId = profile.Id });
            ledger.MoveMonth(-1);
            ledger.SelectScope(id);
            ledger.MoveMonth(-1);
            Verify(ledger.Scope == id && ledger.Empty && ledger.Provider.Label == "archive.example",
                "archived connection selection survives months with no matching calls");
            ledger.MoveMonth(0);
            ledger.SetCurrency(true);
            ledger.BudgetText = "0.01";
            ledger.SaveBudget();
            ledger.SetCurrency(false);
            ledger.SaveBudget();
            ledger.SetCurrency(true);
            Verify(ledger.BudgetText == "0.01" && ledger.HasBudget, "a converted sub-cent budget is not disabled by rounding");
        }

        const string xml = """
            <gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
                <Cube><Cube time="2025-12-15"><Cube currency="USD" rate="1.0733"/><Cube currency="CNY" rate="7.1896"/></Cube></Cube>
            </gesmes:Envelope>
            """;
        Verify(UsageExchangeRate.Parse(Encoding.UTF8.GetBytes(xml)) == (6.698593m, new DateOnly(2025, 12, 15)),
            "ECB cross rate comes from a single dated reference");
        try { UsageExchangeRate.Parse(Encoding.UTF8.GetBytes("<!DOCTYPE root>" + xml)); throw new InvalidOperationException("DTD accepted"); }
        catch (XmlException) { }
        Console.WriteLine("Verified multi-provider usage, scoped budgets, currency conversion, archived trends and WPF filters.");
    }
}
