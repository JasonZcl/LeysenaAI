using System.IO;
using System.Text;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Interop;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using LeysenaAI;

internal static partial class Checks
{
    private static void WebsiteQuotaSourceChecks(string root)
    {
        var now = DateTimeOffset.Now;
        Verify(SystemUsagePageReader.ParseVisible(["test@example.org", "Weekly limit", "80% remaining"], "test@example.org", now)
            is { Email: "test@example.org", Windows: [{ UsedPercent: 20 }] } &&
            SystemUsagePageReader.ParseVisible(["someone@example.org", "Weekly limit", "80% remaining"], "test@example.org", now) == null &&
            SystemUsagePageReader.ParseVisible(["Weekly limit", "80% remaining"], "test@example.org", now) is { Email: "" },
            "verify visible website identity when available and reject conflicting accounts");
        Verify(WebsiteQuotaWindow.IsUsagePage(OpenAiPlatform.Url("plan")!) &&
            WebsiteQuotaWindow.IsUsagePage("https://chatgpt.com/#settings/Usage") &&
            !WebsiteQuotaWindow.IsUsagePage("https://chatgpt.com/") &&
            !WebsiteQuotaWindow.IsUsagePage("https://chatgpt.com/c/conversation") &&
            !WebsiteQuotaWindow.IsUsagePage("https://auth.openai.com/settings/usage") &&
            !WebsiteQuotaWindow.IsUsagePage("https://chatgpt.com.example.org/settings/usage") &&
            !WebsiteQuotaWindow.IsUsagePage("http://chatgpt.com/settings/usage") &&
            !WebsiteQuotaWindow.IsUsagePage("https://chatgpt.com:1234/settings/usage"),
            "only official usage routes can be read");
        var path = Path.Combine(root, "web-quota");
        var window = Open(path);
        var session = (WorkspaceSession)window.DataContext;
        Verify(session.Quota.UseWebsite && session.Quota.RefreshLabel == "读取官网", "default to the website");
        window.Width = 980;
        window.Height = 640;
        var snapshot = WebsiteQuotaParser.Parse("每周用量限制\n剩余 74%\n2 天 9 小时后重置", DateTimeOffset.Now)!;
        Verify(session.Quota.ImportWebsite(snapshot, Guid.Empty, false) && session.Quota.Meters.Single().Remaining == "74%",
            "read an explicit website value without a local Codex account");
        Capture((FrameworkElement)window.Content, Path.Combine(root, "website-quota.png"));
        session.SelectQuotaSource(true);
        Verify(!session.Quota.HasData && session.Quota.UseCodex, "switching to Codex discards the website reading");
        window.Close();
        using (var next = new WorkspaceSession(new WorkspaceStore(path)))
        {
            Verify(next.Quota.UseCodex, "source selection persists");
            next.SelectQuotaSource(false);
            Verify(next.Quota.ImportWebsite(snapshot, Guid.Empty, true) && next.Quota.Source.Contains("粘贴"), "clipboard source marked");
        }
        using var restored = new WorkspaceSession(new WorkspaceStore(path));
        Verify(restored.Quota.UseWebsite && !restored.Quota.HasData, "website snapshots never persisted");
    }

    // A disposable browser profile. Every request is satisfied locally with a synthetic page.
    private static async Task WebsiteQuotaViewCheck(string root)
    {
        var options = new CoreWebView2EnvironmentOptions
        {
            AdditionalBrowserArguments = "--force-renderer-accessibility --disable-background-networking --host-resolver-rules=\"MAP * ~NOTFOUND\""
        };
        var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(root, "isolated-webview"), options);
        using var view = new WebView2();
        var window = new Window { Content = view, Left = -12000, Top = -12000, Width = 850, Height = 600,
            ShowInTaskbar = false, ShowActivated = false, WindowStartupLocation = WindowStartupLocation.Manual };
        window.Show();
        try
        {
            await view.EnsureCoreWebView2Async(env);
            var web = view.CoreWebView2;
            string html = "";
            web.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            web.WebResourceRequested += (_, e) =>
            {
                var data = e.ResourceContext == CoreWebView2WebResourceContext.Document ? html : "";
                e.Response = env.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(data)), 200, "OK", "Content-Type: text/html; charset=utf-8");
            };
            async Task<string?> Read(string url, string body)
            {
                html = "<!doctype html><html><body>" + body + "</body></html>";
                var wait = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                void Loaded(object? sender, CoreWebView2NavigationCompletedEventArgs args) => wait.TrySetResult(args.IsSuccess);
                web.NavigationCompleted += Loaded;
                web.Navigate(url);
                Verify(await wait.Task.WaitAsync(TimeSpan.FromSeconds(15)), "load isolated usage fixture");
                web.NavigationCompleted -= Loaded;
                return await WebsiteQuotaWindow.ReadVisibleAsync(web);
            }
            const string fixture = """
                <nav>7 天额度 剩余 1%</nav><main><section role="dialog" aria-label="Usage limits"><h2>Usage limits</h2>
                <p>5-hour usage limit</p><p>22% used</p><p>Resets in 1h 30m</p>
                <div>7 天额度</div><span>剩余 94%</span><div>3 天后重置</div>
                <p hidden>Weekly limit 8% remaining</p>
                <p>App limits</p><p>Weekly limit 55% remaining</p></section></main>
                """;
            var site = OpenAiPlatform.Url("plan")!;
            var text = await Read(site, fixture);
            var snapshot = WebsiteQuotaParser.Parse(text ?? "", DateTimeOffset.Now);
            Verify(snapshot?.Windows is [{ UsedPercent: 22 }, { UsedPercent: 6 }] && !text!.Contains("55%"),
                "website reads only visible quota cards");
            var handle = new WindowInteropHelper(window).Handle;
            async Task<PlanQuotaSnapshot?> ReadPanel()
            {
                await Task.Delay(300);
                return await Task.Run(() =>
                {
                    var host = AutomationElement.FromHandle(handle);
                    var document = host.FindFirst(TreeScope.Descendants,
                        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
                    return document == null ? null :
                        SystemUsagePageReader.ReadUsagePanel(document, "", () => true, CancellationToken.None);
                }).WaitAsync(TimeSpan.FromSeconds(12));
            }
            var visible = await ReadPanel();
            Verify(visible?.Windows is [{ UsedPercent: 22 }, { UsedPercent: 6 }], "read the isolated Chromium document using Windows accessibility");
            const string billing = """
                <nav>每周限额 剩余 1%</nav><main><h1>使用情况和计费</h1>
                <section><h2>当前套餐</h2><div>ChatGPT Pro 100</div><div>每月 $100</div></section>
                <section><h2>套餐限额</h2><div>每周限额</div><div>5天22小时后重置</div>
                <div>剩余 92%</div><div>额度：0</div></section>
                <section><h2>最近的套餐用量</h2><div>每周限额 剩余 23%</div></section></main>
                """;
            text = await Read(site + "?billing", billing);
            snapshot = WebsiteQuotaParser.Parse(text ?? "", DateTimeOffset.Now);
            Verify(snapshot is { Plan: "ChatGPT Pro 100", PlanPrice: "每月 $100", Balance: "0", Windows: [{ UsedPercent: 8 }] },
                "billing view reads only the visible plan summary");
            visible = await ReadPanel();
            Verify(visible is { Plan: "ChatGPT Pro 100", PlanPrice: "每月 $100", Balance: "0", Windows: [{ UsedPercent: 8 }] },
                "standalone billing page combines neighbouring current plan and quota sections");
            Verify(await Read(site + "?login", "<main><input type=password>5h 98% remaining</main>") == null,
                "ignore sign-in forms");
            Verify(await Read("https://chatgpt.com/c/fixture", fixture) == null, "ignore chats");
            Console.WriteLine("Verified the website reader in an isolated WebView2 profile using offline fixtures.");
        }
        finally { window.Close(); }
    }
}
