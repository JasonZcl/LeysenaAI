using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace LeysenaAI;

public partial class ModelSettingsWindow : Window
{
    private sealed record CatalogRequest(CancellationTokenSource Cancellation, bool UsesAccountKey);

    private readonly WorkspaceSession _workspace;
    private readonly ModelClient _client = new();
    private ModelSettings? _editing;
    private CatalogRequest? _catalogLoad;
    private CancellationTokenSource? _connectionTest;
    private bool _hasAccountModelOptions;
    private bool _refreshing = true;

    internal ModelSettingsWindow(WorkspaceSession workspace)
    {
        _workspace = workspace;
        InitializeComponent();
        PresetBox.ItemsSource = ModelPresets.All;
        var settings = workspace.Settings;
        RefreshProfiles(settings.Id != Guid.Empty ? settings : workspace.ConfiguredModels.FirstOrDefault());
    }

    private ModelPreset Preset => (ModelPreset)PresetBox.SelectedItem;

    private ModelProvider Provider => Preset.Id == "custom" && ProtocolBox.SelectedItem is ComboBoxItem { Tag: ModelProvider custom }
        ? custom : Preset.Provider;

    private void RefreshProfiles(ModelSettings? selected)
    {
        _refreshing = true;
        ProfilesBox.ItemsSource = _workspace.ConfiguredModels;
        ProfilesBox.SelectedItem = selected;
        var hasProfiles = _workspace.ConfiguredModels.Count > 0;
        ProfilesBox.Visibility = hasProfiles ? Visibility.Visible : Visibility.Collapsed;
        EmptyProfiles.Visibility = hasProfiles ? Visibility.Collapsed : Visibility.Visible;
        _refreshing = false;
        Edit(selected);
    }

    private void Edit(ModelSettings? profile)
    {
        CancelCatalogLoad();
        _refreshing = true;
        _editing = profile;
        EditorTitle.Text = profile == null ? "添加模型" : "编辑模型";
        RemoveButton.Visibility = profile == null ? Visibility.Collapsed : Visibility.Visible;
        PresetBox.SelectedItem = profile?.Preset ?? (profile == null ? ModelPresets.OpenAi : ModelPresets.Find("custom"));
        SelectProtocol(profile?.Provider ?? Preset.Provider);
        AddressBox.Text = profile?.BaseUrl ?? Preset.BaseUrl;
        ResetModelOptions(profile?.Model ?? Preset.SuggestedModel);
        NameBox.Text = profile?.Name ?? "";
        KeyBox.Clear();
        RememberKeyBox.IsChecked = profile?.RememberKey ?? false;
        _refreshing = false;
        RefreshHints();
        RefreshCatalogHint();
        ClearStatus();
    }

    private void SelectProtocol(ModelProvider provider) =>
        ProtocolBox.SelectedItem = ProtocolBox.Items.OfType<ComboBoxItem>().FirstOrDefault(item => Equals(item.Tag, provider));

    private void Add_Click(object sender, RoutedEventArgs e)
    {
        if (_connectionTest != null)
            return;

        _refreshing = true;
        ProfilesBox.SelectedItem = null;
        _refreshing = false;
        Edit(null);
        PresetBox.Focus();
    }

    private void Profile_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (!_refreshing && ProfilesBox.SelectedItem is ModelSettings profile)
            Edit(profile);
    }

    private void Preset_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (_refreshing || PresetBox.SelectedItem is not ModelPreset preset)
            return;

        CancelCatalogLoad();
        _refreshing = true;
        SelectProtocol(preset.Provider);
        AddressBox.Text = preset.BaseUrl;
        ResetModelOptions(preset.SuggestedModel);
        KeyBox.Clear();
        RememberKeyBox.IsChecked = _editing?.RememberKey == true && CanReuseKey(preset.BaseUrl);
        _refreshing = false;
        RefreshHints();
        RefreshCatalogHint();
        ClearStatus();
    }

    private void Endpoint_Changed(object sender, RoutedEventArgs e)
    {
        if (_refreshing)
            return;

        if (OfficialModelCatalog.Find(Preset.Id) == null)
        {
            CancelCatalogLoad();
            ResetModelOptions(ModelBox.Text);
            RefreshCatalogHint();
        }

        RefreshHints();
    }

    private void ResetModelOptions(string entered)
    {
        _hasAccountModelOptions = false;
        var suggestions = new[] { entered, Preset.SuggestedModel }
            .Where(ModelSettings.IsModelName)
            .Distinct(StringComparer.Ordinal)
            .ToArray();
        SetModelOptions(suggestions, entered);
    }

    private void Key_Changed(object sender, RoutedEventArgs e)
    {
        if (_refreshing)
            return;

        var canceled = _catalogLoad is { UsesAccountKey: true } && CancelCatalogLoad();
        var hadAccountOptions = _hasAccountModelOptions;
        if (hadAccountOptions)
            ResetModelOptions(ModelBox.Text);
        if ((canceled || hadAccountOptions) && _catalogLoad == null)
            RefreshCatalogHint();
    }

    private void SetModelOptions(IReadOnlyList<string> models, string entered)
    {
        ModelBox.ItemsSource = models;
        ModelBox.SelectedItem = models.Contains(entered, StringComparer.Ordinal) ? entered : null;
        ModelBox.Text = entered;
    }

    private void RefreshHints()
    {
        CustomProtocol.Visibility = Preset.Id == "custom" ? Visibility.Visible : Visibility.Collapsed;
        ProtocolHint.Text = Preset.Id == "custom" ? "可配置自建网关或本机模型服务器。" : Preset.Protocol;
        var address = NormalizeAddress(AddressBox.Text, Provider);
        if (CanReuseKey(address))
        {
            KeyHint.Text = "留空沿用此配置的现有密钥。";
        }
        else if (Preset.EnvironmentKey is { } variable && address == Preset.BaseUrl)
        {
            KeyHint.Text = $"也可通过 {variable} 环境变量提供密钥。";
        }
        else
        {
            KeyHint.Text = "服务无需鉴权时，可将密钥留空。";
        }
    }

    private void RefreshCatalogHint()
    {
        var hasOfficialCatalog = OfficialModelCatalog.Find(Preset.Id) != null;
        CatalogActionButton.Content = hasOfficialCatalog ? "打开官网目录" : "查账号模型";
        CatalogActionButton.ToolTip = hasOfficialCatalog ? "在浏览器中查看服务商官网目录" : "使用当前密钥查询此网关允许调用的模型";
        ShowCatalogStatus(hasOfficialCatalog ? "从服务商官网获取公开型号，无需填写密钥。" : "可拉取公开型号，或查询账号模型。");
    }

    private bool CanReuseKey(string address) => _editing is { ApiKey.Length: > 0 } previous &&
        Provider == previous.Provider && address.Equals(previous.BaseUrl.TrimEnd('/'), StringComparison.Ordinal);

    private static string NormalizeAddress(string address, ModelProvider provider)
    {
        address = address.Trim().TrimEnd('/');
        var suffix = provider switch
        {
            ModelProvider.Compatible => "/chat/completions",
            ModelProvider.OpenAI => "/responses",
            ModelProvider.Claude => "/messages",
            _ => ""
        };
        return suffix.Length > 0 && address.EndsWith(suffix, StringComparison.Ordinal) ? address[..^suffix.Length] : address;
    }

    private ModelSettings? ReadEditor(bool needKey)
    {
        var address = NormalizeAddress(AddressBox.Text, Provider);
        if (!ModelSettings.TryGetAddress(address, out var endpoint))
            return Invalid("请输入 HTTPS 基础地址。本机服务也可使用 localhost 的 HTTP 地址。", AddressBox);

        address = endpoint.AbsoluteUri.TrimEnd('/');
        var name = ModelBox.Text.Trim();
        if (!ModelSettings.IsModelName(name))
            return Invalid("请填写或选择一个有效的模型 ID。", ModelBox);

        var key = ReadKeyFor(address);
        if (key.Any(char.IsWhiteSpace))
            return Invalid("API 密钥应当为一行连续字符。", KeyBox);

        var settings = new ModelSettings
        {
            Id = _editing?.Id ?? Guid.NewGuid(),
            PresetId = Preset.Id,
            Provider = Provider,
            BaseUrl = address,
            Model = name,
            Name = NameBox.Text.Trim(),
            ApiKey = key,
            RememberKey = key.Length > 0 && RememberKeyBox.IsChecked == true
        };
        return needKey && settings.RequiresKey && settings.ResolveKey().Length == 0
            ? Invalid("请填写该服务商的 API 密钥。", KeyBox)
            : settings;
    }

    private string ReadKeyFor(string address)
    {
        var key = KeyBox.Password.Trim();
        return key.Length == 0 && CanReuseKey(address) ? _editing!.ApiKey : key;
    }

    private ModelSettings? Invalid(string message, Control control)
    {
        ShowStatus(message, error: true);
        control.Focus();
        return null;
    }

    private async void FindModels_Click(object sender, RoutedEventArgs e) => await LoadCatalogAsync(useAccountKey: false);

    private async Task LoadCatalogAsync(bool useAccountKey)
    {
        if (CancelCatalogLoad())
        {
            ShowCatalogStatus("已取消拉取模型。");
            return;
        }

        var source = useAccountKey ? null : OfficialModelCatalog.Find(Preset.Id);
        var provider = Provider;
        Uri? address = null;
        if (source == null && !ModelSettings.TryGetAddress(NormalizeAddress(AddressBox.Text, provider), out address))
        {
            ShowCatalogStatus("请先填写服务的 API 基础地址。", error: true);
            AddressBox.Focus();
            return;
        }

        var key = "";
        if (useAccountKey)
        {
            key = ReadKeyFor(address!.AbsoluteUri.TrimEnd('/'));
            if (key.Length == 0 || key.Any(char.IsWhiteSpace))
            {
                ShowCatalogStatus("请填写当前网关的 API 密钥，再查询账号模型。", error: true);
                KeyBox.Focus();
                return;
            }

            FetchModelsButton.Focus();
        }

        using var cancellation = new CancellationTokenSource();
        var load = new CatalogRequest(cancellation, useAccountKey);
        _catalogLoad = load;
        SetCatalogLoading(true);
        ShowCatalogStatus(useAccountKey ? "正在查询账号可用的模型…" :
            source == null ? "正在读取公开模型列表…" : "正在读取服务商官网…");
        try
        {
            IReadOnlyList<string> models;
            if (source != null)
                models = await OfficialModelCatalog.FetchAsync(source, cancellation.Token);
            else if (useAccountKey)
                models = await ModelClient.ListAccountModelsAsync(provider, address!, key, cancellation.Token);
            else
                models = await ModelClient.ListPublicModelsAsync(provider, address!, cancellation.Token);

            if (_catalogLoad != load)
                return;

            if (models.Count == 0)
            {
                ShowCatalogStatus(useAccountKey ? "网关没有为此账号返回模型，请检查账号权限。" :
                    source == null ? "服务未返回公开型号，可手动填写模型 ID。" :
                    "官网未返回可读取的型号，可以打开官网目录查看。");
                return;
            }

            var openOptions = IsActive && ModelBox.IsEnabled && FetchModelsButton.IsKeyboardFocusWithin;
            var entered = ModelBox.Text;
            SetModelOptions(models, entered.Length == 0 ? models[0] : entered);
            _hasAccountModelOptions = useAccountKey;
            ShowCatalogStatus(useAccountKey ? $"已查到 {models.Count} 个账号模型，可从列表选择完整 ID。" :
                source == null ? $"已获取 {models.Count} 个公开型号。" : $"已从官网获取 {models.Count} 个公开型号。");
            if (openOptions)
                ModelBox.IsDropDownOpen = true;
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
        catch (AssistantException error)
        {
            if (_catalogLoad == load)
            {
                var hint = source != null ? " 可打开官网目录查看型号。" :
                    !useAccountKey && error.StatusCode is (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
                        ? " 可点击「查账号模型」。" : "";
                ShowCatalogStatus(error.Message + hint, error: true);
            }
        }
        finally
        {
            if (_catalogLoad == load)
            {
                _catalogLoad = null;
                SetCatalogLoading(false);
            }
        }
    }

    private bool CancelCatalogLoad()
    {
        if (_catalogLoad is not { } load)
            return false;

        _catalogLoad = null;
        load.Cancellation.Cancel();
        SetCatalogLoading(false);
        return true;
    }

    private void SetCatalogLoading(bool loading)
    {
        FetchModelsButton.Content = loading ? "取消拉取" : "拉取模型";
        CatalogActionButton.IsEnabled = !loading || OfficialModelCatalog.Find(Preset.Id) != null;
        CatalogProgress.Visibility = loading ? Visibility.Visible : Visibility.Collapsed;
        CatalogProgress.IsIndeterminate = loading;
    }

    private void ShowCatalogStatus(string message, bool error = false)
    {
        CatalogHint.Text = message;
        CatalogHint.Foreground = error ? Brushes.DarkRed : (Brush)FindResource("MutedBrush");
    }

    private async void CatalogAction_Click(object sender, RoutedEventArgs e)
    {
        if (OfficialModelCatalog.Find(Preset.Id) is not { } source)
        {
            await LoadCatalogAsync(useAccountKey: true);
            return;
        }

        try
        {
            Process.Start(new ProcessStartInfo(source.Website) { UseShellExecute = true })?.Dispose();
        }
        catch (Exception error) when (error is Win32Exception or InvalidOperationException)
        {
            ShowStatus("无法启动浏览器，请检查系统默认浏览器。", error: true);
        }
    }

    private async void Test_Click(object sender, RoutedEventArgs e)
    {
        if (_connectionTest != null || ReadEditor(needKey: true) is not { } settings)
            return;

        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(40));
        _connectionTest = cancellation;
        SetEditingEnabled(false);
        ShowStatus("正在发送一条测试消息…");
        try
        {
            var request = new ChatMessage { IsUser = true, Text = "请用一个词回复：连接成功。" };
            await _client.ReplyAsync(settings, [], request, _ => { }, cancellation.Token);
            if (!cancellation.IsCancellationRequested)
                ShowStatus("连接成功，模型已返回文本。");
        }
        catch (AssistantException error) { ShowStatus(error.Message, error: true); }
        catch (OperationCanceledException)
        {
            if (IsVisible)
                ShowStatus("连接等待超时，请检查接口后重试。", error: true);
        }
        finally
        {
            _connectionTest = null;
            SetEditingEnabled(true);
        }
    }

    private void SetEditingEnabled(bool enabled)
    {
        Editor.IsEnabled = enabled;
        ProfilesBox.IsEnabled = enabled;
        SaveButton.IsEnabled = enabled;
        SaveAndUseButton.IsEnabled = enabled;
        TestButton.IsEnabled = enabled;
        RemoveButton.IsEnabled = enabled;
    }

    private void Save_Click(object sender, RoutedEventArgs e) => SaveProfile(use: false);
    private void SaveAndUse_Click(object sender, RoutedEventArgs e) => SaveProfile(use: true);

    private void SaveProfile(bool use)
    {
        if (ReadEditor(needKey: use) is not { } settings)
            return;

        if (!WriteProfiles(() => _workspace.SaveModel(settings, use)))
            return;

        if (use)
            Close();
        else
        {
            RefreshProfiles(settings);
            ShowStatus("配置已保存。");
        }
    }

    private void Remove_Click(object sender, RoutedEventArgs e)
    {
        if (_editing is not { } profile ||
            MessageBox.Show(this, $"移除「{profile.Label}」的模型配置？", "移除配置",
                MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes)
            return;

        if (WriteProfiles(() => _workspace.RemoveModel(profile)))
            RefreshProfiles(_workspace.ConfiguredModels.FirstOrDefault());
    }

    private bool WriteProfiles(Action save)
    {
        try { save(); return true; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or CryptographicException)
        {
            ShowStatus("无法保存模型配置，请检查工作区权限和 Windows 密钥存储。", error: true);
            return false;
        }
    }

    private void ClearStatus() => StatusLine.Visibility = Visibility.Collapsed;

    private void ShowStatus(string text, bool error = false)
    {
        StatusLine.Text = text;
        StatusLine.Foreground = error ? Brushes.DarkRed : (Brush)FindResource("AccentBrush");
        StatusLine.Visibility = Visibility.Visible;
    }

    protected override void OnClosed(EventArgs e)
    {
        CancelCatalogLoad();
        _connectionTest?.Cancel();
        base.OnClosed(e);
    }
}
