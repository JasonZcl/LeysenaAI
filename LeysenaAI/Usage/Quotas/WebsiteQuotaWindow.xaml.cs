using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace LeysenaAI;

public partial class WebsiteQuotaWindow : Window
{
    private readonly WorkspaceSession _workspace;
    private readonly Guid _accountId;
    private WebView2? _browser;
    private bool _closed, _reading;
    private static string UsageUrl => OpenAiPlatform.Url("plan")!;
    private const string Fallback = "可在浏览器打开官网，复制额度周期、已用或剩余百分比及重置时间，点击「粘贴额度」。";

    internal WebsiteQuotaWindow(WorkspaceSession workspace)
    {
        InitializeComponent();
        _workspace = workspace;
        _accountId = workspace.Quota.AccountId;
        var masked = workspace.Quota.AccountHint;
        Hint.Text = (masked == "" ? "请核对网页账号和工作区。" : $"请确认网页账号为 {masked}，并核对工作区。") +
            "仅在点击读取时识别页面上显示的用量。";
        Loaded += OpenWebsite;
    }

    private async void OpenWebsite(object sender, RoutedEventArgs e)
    {
        Loaded -= OpenWebsite;
        Status.Text = "正在连接 ChatGPT…";
        try
        {
            var proxy = _workspace.Proxy;
            if (proxy.Mode == ProxyMode.Unavailable ||
                proxy.Mode == ProxyMode.Custom && (proxy.Password.Length > 0 || proxy.Username.Length > 0))
            {
                Unavailable("内置网页无法使用当前代理配置。");
                return;
            }
            var options = new CoreWebView2EnvironmentOptions
            {
                AdditionalBrowserArguments = proxy.Mode switch
                {
                    ProxyMode.Direct => "--no-proxy-server",
                    ProxyMode.Custom => "--proxy-server=" + ProxySettings.Normalize(proxy.Address),
                    _ => ""
                }
            };
            var env = await CoreWebView2Environment.CreateAsync(null, _workspace.UsageBrowserFolder, options);
            if (_closed) return;
            var browser = _browser = new WebView2();
            WebHost.Children.Add(browser);
            await browser.EnsureCoreWebView2Async(env);
            if (_closed) return;
            var core = browser.CoreWebView2;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.NewWindowRequested += (_, args) =>
            {
                args.Handled = true;
                Status.Text = "若登录需要新窗口，请改用系统浏览器。";
            };
            core.DownloadStarting += (_, args) => args.Cancel = true;
            core.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
            core.NavigationStarting += (_, args) =>
            {
                if (!Allowed(args.Uri))
                {
                    args.Cancel = true;
                    Status.Text = "此窗口仅打开 ChatGPT 及其登录页面。可改用系统浏览器登录。";
                    return;
                }
                ImportButton.IsEnabled = false;
                Status.Text = "正在加载页面…";
            };
            core.SourceChanged += (_, _) =>
            {
                if (_closed) return;
                HostLabel.Text = Allowed(core.Source) ? new Uri(core.Source).Host : "ChatGPT 用量";
                UpdatePage(core);
            };
            core.NavigationCompleted += (_, args) =>
            {
                if (_closed) return;
                if (args.IsSuccess) UpdatePage(core);
                else if (args.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                {
                    ImportButton.IsEnabled = false;
                    Status.Text = "网页未能加载。" + Fallback;
                }
            };
            ClearButton.IsEnabled = true;
            core.Navigate(UsageUrl);
        }
        catch (Exception error) when (error is WebView2RuntimeNotFoundException or IOException or UnauthorizedAccessException
            or COMException or InvalidOperationException or ArgumentException or AssistantException or DllNotFoundException)
        {
            if (!_closed) Unavailable("无法启动内置网页，请检查 Microsoft Edge WebView2 运行时和网络设置。");
        }
    }

    private void Unavailable(string message)
    {
        if (_browser != null)
        {
            WebHost.Children.Remove(_browser);
            _browser.Dispose();
            _browser = null;
        }
        Placeholder.Text = message;
        Status.Text = Fallback;
        ImportButton.IsEnabled = ClearButton.IsEnabled = false;
    }

    internal static bool Allowed(string url) => Uri.TryCreate(url, UriKind.Absolute, out var uri) &&
        uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort && uri.UserInfo.Length == 0 &&
        uri.IdnHost is "chatgpt.com" or "auth.openai.com" or "auth.chatgpt.com" or "login.openai.com"
            or "accounts.google.com" or "login.microsoftonline.com" or "login.live.com" or "appleid.apple.com" or "account.apple.com";

    internal static bool IsUsagePage(string url)
    {
        if (!Allowed(url)) return false;
        var uri = new Uri(url);
        if (uri.IdnHost != "chatgpt.com") return false;
        var path = uri.AbsolutePath.TrimEnd('/');
        return path is "/settings/usage" or "/codex/settings/usage" ||
            path.Length == 0 && uri.Fragment.Equals("#settings/usage", StringComparison.OrdinalIgnoreCase);
    }

    private void UpdatePage(CoreWebView2 core)
    {
        var usage = IsUsagePage(core.Source);
        ImportButton.IsEnabled = usage && !_reading;
        Status.Text = usage ? "等待官网显示额度后，点击「读取当前页」。" : "请在官网完成登录，然后点「回到用量页」。";
    }

    // No page hooks, cookies, storage or private endpoints. Recheck the document after any navigation.
    internal const string VisibleUsage = """
        (() => {
          if (location.origin !== 'https://chatgpt.com' ||
              !(/^\/(?:codex\/)?settings\/usage\/?$/.test(location.pathname) ||
                (location.pathname === '/' && location.hash.toLowerCase() === '#settings/usage'))) return null;
          const panels = Array.from(document.querySelectorAll('[role="dialog"],dialog[open]'));
          const panel = panels.reverse().find(p => p.getClientRects().length) ||
                        document.querySelector('main,[role="main"]');
          if (!panel || !panel.getClientRects().length || panel.querySelector('input[type=password], [data-message-author-role]')) return null;
          const lines = [];
          for (const part of panel.innerText.slice(0, 24000).split(/\n/)) {
            const line = part.trim();
            if (/^(?:app(?:lication)?s? (?:weekly )?(?:limits?|usage|caps?)|limits for apps|connected apps|应用(?:程序)?(?:的)?(?:每周|周)?(?:限制|限额|上限|用量|额度)|已连接的应用)/i.test(line)) break;
            if (!line || line.length > 180 || /@|https?:\/\/|[A-Za-z0-9_-]{35,}/.test(line)) continue;
            if (/额度|上限|限额|限制|剩余|用量|套餐|方案|每月|已用|使用|小时|每周|本周|周期|重置|重设|恢复|刷新|天|分钟|点数|积分|余额|代码审查|%|％|[0-9]|weekly|daily|hours?|remaining|used|resets?|limit|usage|left|today|tomorrow|credits?|code review|plan|chatgpt|month/i.test(line)) lines.push(line);
          }
          return lines.join('\n').slice(0, 8000);
        })()
        """;

    internal static async Task<string?> ReadVisibleAsync(CoreWebView2 core)
    {
        var source = core.Source;
        if (!IsUsagePage(source)) return null;
        var json = await core.ExecuteScriptAsync(VisibleUsage).WaitAsync(TimeSpan.FromSeconds(5));
        return source == core.Source && IsUsagePage(core.Source) && json.Length <= 60000
            ? JsonSerializer.Deserialize<string>(json) : null;
    }

    private async void Read_Click(object sender, RoutedEventArgs e)
    {
        if (_reading || _browser?.CoreWebView2 is not { } core) return;
        _reading = true;
        ImportButton.IsEnabled = false;
        try
        {
            var text = await ReadVisibleAsync(core);
            if (!_closed) Import(text, false);
        }
        catch (Exception error) when (error is COMException or InvalidOperationException or TimeoutException or JsonException)
        {
            if (!_closed) Status.Text = "读取未完成，请稍后重试。" + Fallback;
        }
        finally
        {
            _reading = false;
            if (!_closed) ImportButton.IsEnabled = IsUsagePage(core.Source);
        }
    }

    private void Paste_Click(object sender, RoutedEventArgs e)
    {
        try { Import(Clipboard.GetText(), true); }
        catch (ExternalException) { Status.Text = "暂时无法读取剪贴板，请重新复制额度文字。"; }
    }

    private void Import(string? text, bool pasted)
    {
        if (string.IsNullOrWhiteSpace(text) || WebsiteQuotaParser.Parse(text, DateTimeOffset.Now) is not { } snapshot)
        {
            Status.Text = "未识别出明确的额度周期和百分比。请只复制用量卡片中的文字，再点「粘贴额度」。";
            return;
        }
        _workspace.RefreshQuotaAccount();
        if (!_workspace.Quota.ImportWebsite(snapshot, _accountId, pasted))
        {
            Status.Text = "当前账号或额度来源已切换，请关闭后重新打开。";
            return;
        }
        Close();
    }

    private void Usage_Click(object sender, RoutedEventArgs e)
    {
        if (_browser?.CoreWebView2 is { } core) core.Navigate(UsageUrl);
        else External_Click(sender, e);
    }

    private void External_Click(object sender, RoutedEventArgs e) =>
        Status.Text = OpenAiPlatform.TryOpen("plan") ? Fallback : "无法打开默认浏览器，请访问 chatgpt.com/settings/usage。";

    private async void Clear_Click(object sender, RoutedEventArgs e)
    {
        if (_browser?.CoreWebView2 is not { } core) return;
        ClearButton.IsEnabled = ImportButton.IsEnabled = false;
        try
        {
            await core.Profile.ClearBrowsingDataAsync();
            if (_closed) return;
            _workspace.ChatGpt.ClearWebsite(_accountId);
            _workspace.Quota.ClearWebsite();
            Close();
        }
        catch (Exception error) when (error is InvalidOperationException or COMException or NotImplementedException)
        {
            if (_closed) return;
            ClearButton.IsEnabled = true;
            Status.Text = "暂时无法清除网页数据，请在官网退出登录。";
        }
    }

    protected override void OnClosed(EventArgs e)
    {
        _closed = true;
        _browser?.Dispose();
        base.OnClosed(e);
    }
}
