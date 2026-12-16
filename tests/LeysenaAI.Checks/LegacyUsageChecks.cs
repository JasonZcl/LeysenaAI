using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using LeysenaAI;

internal static partial class Checks
{
    private static async Task LegacyUsageChecks(string root)
    {
        var folder = Path.Combine(root, "legacy-usage");
        var profile = new ModelSettings { Provider = ModelProvider.OpenAI, PresetId = "openai", Model = "gpt-6.3-astra" };
        var other = profile with { Id = Guid.NewGuid(), Name = "另一连接" };
        var now = DateTimeOffset.Now;
        var api = new ApiUsage(now, "OpenAI", profile.Model, "测试连接", 0, 0, 0, false, true, null);
        var plan = api with { Provider = "ChatGPT 会员", ChatGptPlan = true };
        ApiUsage[] history =
        [
            api, api, api, api with { Activity = "聊天" },
            plan, plan with { Reported = true, Input = 111, Output = 43 },
            plan with { Activity = "聊天", Reported = true, Input = 405, Output = 557 },
            plan with { Activity = "聊天", Reported = true, Input = 503, Output = 475 },
            api with { Provider = "DeepSeek", Official = false, Model = "deepseek-flash", Reported = true, Input = 9, Cost = 3m }
        ];
        string path;
        using (var store = new WorkspaceStore(folder))
        {
            store.SaveAppearance(Appearance.Dark);
            store.SaveModelProfiles(new(profile.Id, [profile, other]));
            path = store.UsagePath(now.LocalDateTime);
            File.WriteAllLines(path, history.Select(item => JsonSerializer.Serialize(item)));
        }
        var original = File.ReadAllText(path);
        Verify(!original.Contains("ConnectionId"), "fixture has pre-connection usage records");
        var window = Open(folder);
        try
        {
            var session = (WorkspaceSession)window.DataContext;
            var ledger = session.Usage;
            var page = window.UsageOverview;
            var key = UsageLedger.ConnectionKey(profile.Id);
            static void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));

            Click(window.UsageAnalysis);
            await Task.Delay(70);
            Verify(session.ShowUsage && ledger.Scope == "p:OpenAI" && page.ConnectionFilter.SelectedIndex == 0 &&
                ledger.Calls == "8" && ledger.PlanCalls == "4" && ledger.Tokens == 2094.ToString("N0") &&
                ledger.TokenLabel.Contains("3/8") && ledger.CallBreakdown.Contains("测试连接 5 次") &&
                ledger.MonthlyCost == "未估价" && ledger.Trend.Points.Sum(p => p.Value) == 8,
                "chat shows legacy API and plan calls for this provider only, with actual reported tokens");
            Capture((FrameworkElement)window.Content, Path.Combine(root, "usage-legacy.png"));

            page.ConnectionFilter.SelectedItem = ledger.Connections.Single(c => c.Key == key);
            await Task.Delay(60);
            Verify(ledger.Scope == key && ledger.Empty && !ledger.ShowUsageTotals && page.ShowProviderUsage.IsVisible,
                "manual filter keeps an empty connection separate and offers access to provider history");
            Capture((FrameworkElement)window.Content, Path.Combine(root, "usage-legacy-connection.png"));
            Click(page.ShowProviderUsage);
            await Task.Yield();
            Verify(ledger.Scope == "p:OpenAI" && ledger.Calls == "8" && ledger.ShowUsageTotals &&
                !page.ShowProviderUsage.IsVisible && File.ReadAllText(path) == original,
                "provider shortcut restores the old data without changing the stored records");

            ledger.Record(api with { Reported = true, Input = 10, Cost = 12m });
            ledger.Record(api with { ConnectionId = other.Id, Reported = true, Input = 11, Cost = 10m });
            ledger.Record(api with { ConnectionId = profile.Id, Reported = true, Input = 12, Cost = 2m });
            session.OpenConversation(session.Current);
            Click(window.UsageAnalysis);
            await Task.Yield();
            Verify(ledger.Scope == key && ledger.Calls == "1" && ledger.Tokens == "12" && ledger.MonthlyCost == "$2.00" &&
                ledger.ShowUsageTotals && page.ShowProviderUsage.IsVisible, "new identified calls take precedence in the chat shortcut");
            ledger.BudgetText = "10";
            ledger.SaveBudget();
            Verify(ledger.BudgetPercent == 20 && !ledger.HasAlert, "connection budget excludes legacy charges and other connections");
            Click(page.ShowProviderUsage);
            await Task.Yield();
            Verify(ledger.Scope == "p:OpenAI" && ledger.Calls == "11" && ledger.MonthlyCost == "$24.00" &&
                ledger.Trend.Points.Sum(p => p.Value) == 11, "provider view counts each old and new call exactly once");
            session.OpenUsage();
            Verify(ledger.Scope == UsageLedger.All && ledger.Calls == "12" && ledger.MonthlyCost == "$27.00",
                "settings still opens all providers");
        }
        finally { window.Close(); }
        Console.WriteLine("Verified legacy usage in the chat shortcut, manual filter, provider link and independent budgets.");
    }
}
