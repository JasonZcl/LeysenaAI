using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Windows;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class ProxySettingsWindow : Window
{
    private readonly WorkspaceSession _workspace;
    private bool _loading = true;
    private CancellationTokenSource? _testing;

    internal ProxySettingsWindow(WorkspaceSession workspace)
    {
        _workspace = workspace;
        InitializeComponent();
        var saved = workspace.Proxy;
        AddressBox.Text = saved.Address;
        UsernameBox.Text = saved.Username;
        Domestic.IsChecked = saved.DirectDomestic;
        UseAuth.IsChecked = saved.Username.Length != 0;
        var initial = saved.Mode switch
        {
            ProxyMode.System => FollowSystem, ProxyMode.Direct => Direct, _ => Custom
        };
        initial.IsChecked = true;
        _loading = false;
        Refresh();
        if (saved.Mode == ProxyMode.Unavailable)
            Status("代理设置无法读取，联网已暂停。请重新选择连接方式并保存。", "ErrorBrush");
    }

    private ProxyMode Mode => Custom.IsChecked == true ? ProxyMode.Custom :
        Direct.IsChecked == true ? ProxyMode.Direct : ProxyMode.System;

    private bool CanReusePassword()
    {
        var previous = _workspace.Proxy;
        if (previous.Password.Length == 0 || previous.Username != UsernameBox.Text.Trim()) return false;
        try { return previous.Address == ProxySettings.Normalize(AddressBox.Text); }
        catch (AssistantException) { return false; }
    }

    private void Endpoint_Changed(object sender, TextChangedEventArgs e)
    {
        if (_loading) return;
        SecretBox.Clear();
        Custom.IsChecked = true;
        Refresh();
    }

    private void Option_Changed(object sender, RoutedEventArgs e)
    {
        if (_loading) return;
        if (sender == Custom && AddressBox.Text.Length == 0)
            AddressBox.Text = (string)HttpExample.Tag;
        if (sender == UseAuth && UseAuth.IsChecked != true) SecretBox.Clear();
        Refresh();
    }

    private void Example_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { Tag: string address }) return;
        Custom.IsChecked = true;
        AddressBox.Text = address;
        AddressBox.Focus();
        AddressBox.Select(AddressBox.Text.LastIndexOf(':') + 1, AddressBox.Text.Length);
    }

    private void Refresh()
    {
        CancelTest();
        var custom = Mode == ProxyMode.Custom;
        var auth = custom && UseAuth.IsChecked == true;
        ModeHint.Text = Mode switch
        {
            ProxyMode.System => "沿用系统或环境变量中的代理设置。编辑下方地址可切换到自定义代理。",
            ProxyMode.Direct => "忽略系统代理，直接连接各项服务。编辑下方地址可切换到自定义代理。",
            _ => "聊天、目录、联网工具、图片、语音和定时任务使用此代理。"
        };
        Credentials.Visibility = auth ? Visibility.Visible : Visibility.Collapsed;
        PasswordLabel.Text = auth && CanReusePassword() ? "密码（留空沿用）" : "密码";
        PrivacyHint.Text = auth ? "代理凭据由 Windows 加密保存。仅使用你信任的代理服务。" :
            custom ? "本机模型始终直连。代理不可用时，不会自动改为直连。" :
            "本机模型始终直连。下方测试仅检查当前所选的连接方式。";
        Status($"测试目标为 {TestTarget().Authority}，不发送模型密钥或聊天内容。");
    }

    private Uri TestTarget()
    {
        // Test the origin only. Never reuse model authorization headers or the model's request path.
        var settings = _workspace.Settings;
        if (settings.Id != Guid.Empty && ModelSettings.TryGetAddress(settings.BaseUrl, out var uri) &&
            uri.Scheme == "https" && !uri.IsLoopback &&
            !(Mode == ProxyMode.Custom && new ProxySettings(Mode, DirectDomestic: Domestic.IsChecked == true).Bypass(uri)))
            return new Uri(uri.GetLeftPart(UriPartial.Authority));
        return new Uri("https://api.openai.com/");
    }

    private ProxySettings ReadSettings()
    {
        if (Mode != ProxyMode.Custom)
            return _workspace.Proxy with { Mode = Mode };
        var auth = UseAuth.IsChecked == true;
        var username = auth ? UsernameBox.Text.Trim() : "";
        if (auth && username.Length == 0) throw new AssistantException("请填写代理用户名，或取消代理认证。");
        var password = auth ? SecretBox.Password : "";
        if (auth && password.Length == 0 && CanReusePassword()) password = _workspace.Proxy.Password;
        if (auth && password.Length == 0) throw new AssistantException("请填写当前代理的密码。");
        return new ProxySettings(Mode, AddressBox.Text, username, password, Domestic.IsChecked == true).Validate();
    }

    private void Status(string message, string brush = "MutedBrush")
    {
        Feedback.Text = message;
        Feedback.SetResourceReference(TextBlock.ForegroundProperty, brush);
    }

    private async void Test_Click(object sender, RoutedEventArgs e)
    {
        if (_testing != null)
        {
            CancelTest();
            Status("已取消测试。");
            return;
        }
        ProxySettings settings;
        try { settings = ReadSettings(); }
        catch (AssistantException error) { Status(error.Message, "ErrorBrush"); return; }
        using var cancel = _testing = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var target = TestTarget();
        TestLabel.Text = "取消测试";
        Status($"正在连接 {target.Authority}…", "AccentBrush");
        try
        {
            var watch = Stopwatch.StartNew();
            var status = await ProbeAsync(settings, target, cancel.Token);
            if (_testing != cancel) return;
            Status($"已连通 {target.Authority}  ·  {watch.ElapsedMilliseconds} ms  ·  HTTP {(int)status}，未测试模型授权。",
                "SuccessBrush");
        }
        catch (OperationCanceledException)
        {
            if (_testing == cancel) Status("连接超时，请检查代理软件是否运行、端口是否正确。", "ErrorBrush");
        }
        catch (Exception error) when (error is HttpRequestException or IOException or AssistantException)
        {
            if (_testing != cancel) return;
            var message = error switch
            {
                AssistantException issue => issue.Message,
                HttpRequestException { HttpRequestError: HttpRequestError.ProxyTunnelError } => "代理隧道未建立，请检查端口、代理认证和访问规则。",
                HttpRequestException { HttpRequestError: HttpRequestError.SecureConnectionError } => "无法建立安全连接，请检查代理协议和证书。",
                _ => settings.Mode == ProxyMode.Custom ? "连接失败，请检查代理是否运行，以及协议、端口和认证设置。" :
                    "连接失败，请检查网络或尝试自定义代理。"
            };
            Status(message, "ErrorBrush");
        }
        finally
        {
            if (_testing == cancel)
            {
                _testing = null;
                TestLabel.Text = "测试连接";
            }
        }
    }

    internal static async Task<HttpStatusCode> ProbeAsync(ProxySettings settings, Uri target, CancellationToken token)
    {
        using var client = new HttpClient(settings.CreateHandler()) { Timeout = Timeout.InfiniteTimeSpan };
        using var request = new HttpRequestMessage(HttpMethod.Head, target.GetLeftPart(UriPartial.Authority));
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
        if (response.StatusCode == HttpStatusCode.ProxyAuthenticationRequired)
            throw new AssistantException("代理认证失败，请检查用户名和密码。");
        return response.StatusCode;
    }

    private void Save_Click(object sender, RoutedEventArgs e)
    {
        CancelTest();
        try
        {
            var settings = ReadSettings();
            _workspace.SaveProxy(settings);
            _loading = true;
            AddressBox.Text = settings.Address;
            UsernameBox.Text = settings.Username;
            Domestic.IsChecked = settings.DirectDomestic;
            UseAuth.IsChecked = settings.Username.Length > 0;
            SecretBox.Clear();
            _loading = false;
            Refresh();
            Status($"已保存 · {settings.Label}。新请求立即生效，正在进行的连接不受影响。", "SuccessBrush");
        }
        catch (AssistantException error) { Status(error.Message, "ErrorBrush"); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or CryptographicException)
        {
            Status("保存失败，原设置未变更。请检查工作区权限和 Windows 加密服务。", "ErrorBrush");
        }
    }

    private void CancelTest()
    {
        if (_testing == null) return;
        var previous = _testing;
        _testing = null;
        previous.Cancel();
        TestLabel.Text = "测试连接";
    }

    protected override void OnClosed(EventArgs e)
    {
        CancelTest();
        _loading = true;
        SecretBox.Clear();
        base.OnClosed(e);
    }
}
