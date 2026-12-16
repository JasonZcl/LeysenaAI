using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Windows;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class ModelSettingsWindow : Window
{
    private const string ManualModelHint = "可从网关控制台复制模型 ID，再点「测试连接」。";
    private sealed record CatalogRequest(CancellationTokenSource Cancellation, bool UsesAccountKey);

    private readonly WorkspaceSession _workspace;
    private ModelClient _client => _workspace.Client;
    private ModelSettings? _editing;
    private CatalogRequest? _catalogLoad;
    private CancellationTokenSource? _connectionTest;
    private bool _hasAccountModelOptions;
    private bool _refreshing = true;
    private (ModelProvider Provider, string Address)? _enteredKeyScope;
    private bool _keyCleared;

    internal ModelSettingsWindow(WorkspaceSession workspace)
    {
        _workspace = workspace;
        InitializeComponent();
        ProxyButton.DataContext = workspace;
        PresetBox.ItemsSource = ModelPresets.All;
        ModelBox.AddHandler(System.Windows.Controls.Primitives.TextBoxBase.TextChangedEvent,
            new TextChangedEventHandler((_, _) => { if (!_refreshing && PresetBox.SelectedItem != null) RefreshHints(); }));
        RefreshProfiles(workspace.ConfiguredModels.FirstOrDefault(profile => profile.Id == workspace.Settings.Id)
            ?? workspace.ConfiguredModels.FirstOrDefault());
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
        LoadPlanOptions(profile);
        EditorTitle.Text = profile == null ? "添加连接" : "编辑连接";
        RemoveButton.Visibility = profile == null ? Visibility.Collapsed : Visibility.Visible;
        PresetBox.SelectedItem = profile?.Preset ?? (profile == null ? ModelPresets.OpenAi : ModelPresets.Find("custom"));
        SelectProtocol(profile?.Provider ?? Preset.Provider);
        AddressBox.Text = profile?.BaseUrl ?? Preset.BaseUrl;
        ResetModelOptions(profile?.Model ?? Preset.SuggestedModel);
        NameBox.Text = profile?.Name ?? "";
        _keyCleared = false;
        KeyBox.Clear();
        RememberKeyBox.IsChecked = profile?.RememberKey ?? false;
        StreamUsageBox.IsChecked = profile?.RequestStreamUsage ?? false;
        LoadBalanceOptions(profile);
        SelectPerformanceOption(SpeedBox, profile?.ServiceTier);
        SelectPerformanceOption(EffortBox, profile?.ReasoningEffort);
        _refreshing = false;
        RefreshHints();
        RefreshCatalogHint();
        ClearStatus();
    }

    private void SelectProtocol(ModelProvider provider) =>
        ProtocolBox.SelectedItem = ProtocolBox.Items.OfType<ComboBoxItem>().FirstOrDefault(item => Equals(item.Tag, provider));

    private static void SelectPerformanceOption(ComboBox box, string? value) =>
        box.SelectedItem = box.Items.OfType<ComboBoxItem>().FirstOrDefault(item => Equals(item.Tag, value)) ?? box.Items[0];

    private void Add_Click(object sender, RoutedEventArgs e) => AddConnection();

    private void Proxy_Click(object sender, RoutedEventArgs e)
    {
        if (CancelCatalogLoad()) RefreshCatalogHint();
        CancelBalancePreview();
        new ProxySettingsWindow(_workspace) { Owner = this }.ShowDialog();
    }

    internal void AddConnection()
    {
        if (_connectionTest != null || _accountRequest != null)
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
        LoadPlanOptions(null);
        AddressBox.Text = preset.BaseUrl;
        ResetModelOptions(preset.SuggestedModel);
        _keyCleared = false;
        KeyBox.Clear();
        RememberKeyBox.IsChecked = _editing?.RememberKey == true && CanReuseKey(preset.BaseUrl);
        StreamUsageBox.IsChecked = false;
        LoadBalanceOptions(null);
        SpeedBox.SelectedIndex = 0;
        EffortBox.SelectedIndex = 0;
        _refreshing = false;
        RefreshHints();
        RefreshCatalogHint();
        ClearStatus();
    }

    private void Endpoint_Changed(object sender, RoutedEventArgs e)
    {
        if (_refreshing)
            return;

        var address = EditorAddress();
        CheckBalanceScope(address);
        if (_enteredKeyScope is { } scope && scope != (Provider, address))
        {
            KeyBox.Clear();
            _keyCleared = true;
            RememberKeyBox.IsChecked = false;
        }
        else if (_enteredKeyScope == null)
            RememberKeyBox.IsChecked = _editing?.RememberKey == true && CanReuseKey(address);

        if (OfficialModelCatalog.Find(Preset.Id) == null || _catalogLoad?.UsesAccountKey == true || _hasAccountModelOptions)
        {
            CancelCatalogLoad();
            ResetModelOptions(ModelBox.Text);
            RefreshCatalogHint();
            ClearStatus();
        }

        RefreshHints();
    }

    private void ResetModelOptions(string entered)
    {
        _hasAccountModelOptions = false;
        var service = ModelSettings.TryGetAddress(EditorAddress(), out var endpoint) ? ModelAvailability.Service(endpoint) : Preset.Id;
        var suggestions = new[] { entered, Preset.SuggestedModel }
            .Where(id => ModelSettings.IsModelName(id) && (SelectedBilling == ChatGptBilling.PlanOnly ||
                !ModelAvailability.IsRetired(id, service, DateTimeOffset.UtcNow)))
            .Distinct(ModelAvailability.IdComparer)
            .ToArray();
        SetModelOptions(suggestions, entered);
    }

    private void Key_Changed(object sender, RoutedEventArgs e)
    {
        _enteredKeyScope = null;
        if (_refreshing)
            return;

        CancelBalancePreview();
        using var password = KeyBox.SecurePassword;
        if (password.Length > 0)
            _enteredKeyScope = (Provider, EditorAddress());
        if (_keyCleared)
        {
            _keyCleared = false;
            RefreshHints();
        }
        var canceled = _catalogLoad is { UsesAccountKey: true } && CancelCatalogLoad();
        var hadAccountOptions = _hasAccountModelOptions;
        if (hadAccountOptions)
            ResetModelOptions(ModelBox.Text);
        if ((canceled || hadAccountOptions) && _catalogLoad == null)
            RefreshCatalogHint();
    }

    private void SetModelOptions(IReadOnlyList<string> models, string entered)
    {
        entered = ModelAvailability.ResolveSpelling(models, entered);
        ModelBox.ItemsSource = models;
        ModelBox.SelectedItem = models.Contains(entered, StringComparer.Ordinal) ? entered : null;
        ModelBox.Text = entered;
    }

    private void RefreshHints()
    {
        CustomProtocol.Visibility = Preset.Id == "custom" ? Visibility.Visible : Visibility.Collapsed;
        var address = EditorAddress();
        var service = new ModelSettings { PresetId = Preset.Id, Provider = Provider, BaseUrl = address, Model = ModelBox.Text.Trim() };
        var options = service.Efforts();
        var speed = service.CanSetSpeed() && !(service.IsOfficialOpenAI && SelectedBilling == ChatGptBilling.PlanOnly);
        PerformanceOptions.Visibility = speed || options.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        SpeedSection.Visibility = speed ? Visibility.Visible : Visibility.Collapsed;
        EffortSection.Visibility = options.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        Grid.SetColumn(EffortSection, speed ? 1 : 0);
        Grid.SetColumnSpan(EffortSection, speed ? 1 : 2);
        foreach (var item in EffortBox.Items.OfType<ComboBoxItem>())
            item.Visibility = item.Tag is not string tag || options.Contains(tag) ? Visibility.Visible : Visibility.Collapsed;
        if (EffortBox.SelectedItem is ComboBoxItem { Visibility: Visibility.Collapsed }) EffortBox.SelectedIndex = 0;
        ProtocolHint.Text = service.Service() == "hunyuan-legacy" ? "旧版混元连接。联网搜索请单独添加腾讯云 TokenHub。" : service.CapabilityHint();
        var isOfficial = service.IsOfficialOpenAI;
        OpenAiLinks.Visibility = isOfficial ? Visibility.Visible : Visibility.Collapsed;
        StreamUsageBox.Visibility = Provider == ModelProvider.Compatible && !isOfficial ? Visibility.Visible : Visibility.Collapsed;
        BalanceSection.Visibility = CustomBalanceReader.CanConfigure(service) ? Visibility.Visible : Visibility.Collapsed;
        BalanceEnabled.IsEnabled = service.IsConnectionValid;
        CreditHint.Visibility = isOfficial || Preset.Id is "custom" or "openai" ? Visibility.Visible : Visibility.Collapsed;
        CreditHint.Text = isOfficial ? "ChatGPT 对话额度与 API 余额分开计算。领取赠金后，请使用接收赠金的组织下的项目密钥。"
            : "第三方连接独立计费。请使用该服务商的密钥，勿填入 OpenAI 官方密钥。";
        CreditHint.SetResourceReference(TextBlock.ForegroundProperty, isOfficial ? "MutedBrush" : "WarmBrush");
        UpdatePlanOptions(isOfficial);
        if (CanReuseKey(address))
        {
            KeyHint.Text = "留空沿用此配置的现有密钥。";
        }
        else if (_keyCleared)
        {
            KeyHint.Text = "地址或协议已更换，已清空刚输入的密钥。请按需填写新密钥。";
        }
        else if (Preset.EnvironmentKey is { } variable && address == Preset.BaseUrl)
        {
            KeyHint.Text = $"也可通过 {variable} 环境变量提供密钥。";
        }
        else
        {
            KeyHint.Text = service.Service() == "hunyuan-legacy" ? "旧版混元连接可继续使用 HUNYUAN_API_KEY。" :
                service.RequiresKey ? "请填写当前 API 地址对应的服务密钥。" : "服务无需鉴权时，可将密钥留空。";
        }
    }

    private void RefreshCatalogHint()
    {
        var hasOfficialCatalog = OfficialModelCatalog.Find(Preset.Id) != null;
        AccountCatalogButton.Visibility = hasOfficialCatalog ? Visibility.Visible : Visibility.Collapsed;
        CatalogActionButton.Content = hasOfficialCatalog ? "打开官网目录" : "查账号模型";
        CatalogActionButton.ToolTip = hasOfficialCatalog ? "在浏览器中查看服务商官网目录" : "使用当前密钥查询网关的账号模型列表";
        ShowCatalogStatus(PlanPanel.Visibility == Visibility.Visible && SelectedBilling != ChatGptBilling.ApiOnly ? "点击「查会员模型」核对账号支持的型号。" :
            hasOfficialCatalog ? "从服务商官网获取公开型号，无需填写密钥。" :
            "按所选协议查询网关目录。需要授权时，可点「查账号模型」。");
    }

    private bool CanReuseKey(string address) => _editing is { ApiKey.Length: > 0 } previous &&
        Provider == previous.Provider && address.Equals(previous.BaseUrl.TrimEnd('/'), StringComparison.Ordinal);

    private string EditorAddress()
    {
        var address = NormalizeAddress(AddressBox.Text, Provider);
        return ModelSettings.TryGetAddress(address, out var endpoint) ? endpoint.AbsoluteUri.TrimEnd('/') : address;
    }

    private static string NormalizeAddress(string address, ModelProvider provider)
    {
        address = address.Trim().TrimEnd('/');
        if (!Uri.TryCreate(address, UriKind.Absolute, out var endpoint) ||
            endpoint.UserInfo.Length > 0 || endpoint.Fragment.Length > 0 ||
            !ModelSettings.TryGetAddress(endpoint.GetLeftPart(UriPartial.Path), out _))
            return address;

        var path = endpoint.AbsolutePath.TrimEnd('/');
        var origin = endpoint.GetLeftPart(UriPartial.Authority);
        if (path.EndsWith("/models", StringComparison.Ordinal))
            return origin + path[..^"/models".Length];
        if (provider == ModelProvider.Gemini)
        {
            var modelsSegment = path.LastIndexOf("/models/", StringComparison.Ordinal);
            if (modelsSegment >= 0 && (path.EndsWith(":generateContent", StringComparison.Ordinal) ||
                path.EndsWith(":streamGenerateContent", StringComparison.Ordinal)))
                return origin + path[..modelsSegment];
        }

        var suffix = provider switch
        {
            ModelProvider.Compatible => "/chat/completions",
            ModelProvider.OpenAI => "/responses",
            ModelProvider.Claude => "/messages",
            _ => ""
        };
        return suffix.Length > 0 && endpoint.Query.Length == 0 && path.EndsWith(suffix, StringComparison.Ordinal)
            ? origin + path[..^suffix.Length] : address;
    }

    private ModelSettings? ReadEditor(bool needKey, bool needModel = true)
    {
        var address = NormalizeAddress(AddressBox.Text, Provider);
        if (!ModelSettings.TryGetAddress(address, out var endpoint))
            return Invalid("请输入 HTTPS 基础地址。本机服务也可使用 localhost 的 HTTP 地址。", AddressBox);

        address = endpoint.AbsoluteUri.TrimEnd('/');
        var name = ModelAvailability.ResolveSpelling(ModelBox.Items.OfType<string>(), ModelBox.Text.Trim());
        if ((needModel || name.Length > 0) && !ModelSettings.IsModelName(name))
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
            RememberKey = key.Length > 0 && RememberKeyBox.IsChecked == true,
            RequestStreamUsage = StreamUsageBox.Visibility == Visibility.Visible && StreamUsageBox.IsChecked == true,
            ServiceTier = SpeedSection.Visibility == Visibility.Visible ? (SpeedBox.SelectedItem as ComboBoxItem)?.Tag as string : null,
            ReasoningEffort = EffortSection.Visibility == Visibility.Visible ? (EffortBox.SelectedItem as ComboBoxItem)?.Tag as string : null
        };
        if (settings.IsOfficialOpenAI && SelectedBilling != ChatGptBilling.ApiOnly)
        {
            if (SelectedAccount is not { Granted: true } account)
                return Invalid("请先登录 ChatGPT 并允许使用会员额度，或选择「仅使用 API」。", SignInButton);
            settings = settings with { Billing = SelectedBilling, ChatGptAccountId = account.Id };
        }
        return needKey && !settings.HasChatGptPlan && settings.RequiresKey && settings.ResolveKey().Length == 0
            ? Invalid("请填写该服务商的 API 密钥。", KeyBox)
            : settings;
    }

    private string ReadKeyFor(string address)
    {
        var key = _enteredKeyScope == (Provider, address) ? KeyBox.Password.Trim() : "";
        return key.Length == 0 && CanReuseKey(address) ? _editing!.ApiKey : key;
    }

    private ModelSettings? Invalid(string message, Control control)
    {
        ShowStatus(message, error: true);
        control.Focus();
        return null;
    }

    private async void FindModels_Click(object sender, RoutedEventArgs e) => await LoadCatalogAsync(useAccountKey: false);
    private async void AccountCatalog_Click(object sender, RoutedEventArgs e) => await LoadCatalogAsync(useAccountKey: true);

    private async Task LoadCatalogAsync(bool useAccountKey)
    {
        if (CancelCatalogLoad())
        {
            ShowCatalogStatus("已取消拉取模型。");
            return;
        }

        if (PlanPanel.Visibility == Visibility.Visible && SelectedBilling != ChatGptBilling.ApiOnly &&
            (useAccountKey || SelectedBilling == ChatGptBilling.PlanOnly || ReadKeyFor(EditorAddress()).Length == 0))
        {
            await LoadPlanModelsAsync();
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
            var endpoint = address!.AbsoluteUri.TrimEnd('/');
            key = ReadKeyFor(endpoint);
            if (key.Length == 0)
                key = new ModelSettings { PresetId = Preset.Id, Provider = provider, BaseUrl = endpoint }.EnvironmentKey();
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
        ShowCatalogStatus(useAccountKey ? "正在按所选协议查询账号模型…" :
            source == null ? "正在按所选协议查询网关的公开模型…" : "正在读取服务商官网…");
        try
        {
            var gateway = source == null
                ? await _client.ListGatewayModelsAsync(provider, address!, key, cancellation.Token)
                : null;
            var catalog = gateway?.Catalog ?? await OfficialModelCatalog.FetchDirectoryAsync(_client, source!, cancellation.Token);
            var models = catalog.Models;

            if (_catalogLoad != load)
                return;

            var openOptions = IsActive && ModelBox.IsEnabled && FetchModelsButton.IsKeyboardFocusWithin;
            var entered = ModelBox.Text.Trim();
            SetModelOptions(models, entered.Length == 0 ? models.FirstOrDefault() ?? "" : entered);
            _hasAccountModelOptions = useAccountKey;
            if (models.Count == 0)
            {
                ShowCatalogStatus(catalog.HasExclusions ? "已过滤停用或不可用的型号，当前目录没有可选模型。" :
                    useAccountKey ? "网关没有为此账号返回模型。" + ManualModelHint :
                    source == null ? "网关未返回公开型号。可点「查账号模型」，或手动填写模型 ID。" :
                    "官网未返回可读取的型号，可以打开官网目录查看。");
                return;
            }

            var kind = useAccountKey ? "账号模型" : "公开模型";
            var message = gateway == null ? $"已从官网获取 {models.Count} 个公开型号。" :
                $"已从 {gateway.Address.AbsolutePath} 获取 {models.Count} 个{kind}。";
            var retired = catalog.IsExcluded(entered) || ModelAvailability.IsRetired(entered,
                gateway == null ? Preset.Id : ModelAvailability.Service(gateway.Address), DateTimeOffset.UtcNow);
            ShowCatalogStatus(retired ? "当前型号已停用或不可用，请重新选择。" :
                message + (catalog.HasExclusions ? $" 已过滤 {catalog.Excluded!.Count} 个不可用型号。" : ""));
            if (openOptions)
                ModelBox.IsDropDownOpen = true;
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
        catch (AssistantException error)
        {
            if (_catalogLoad == load)
            {
                var hint = source != null ? " 可打开官网目录查看型号。" :
                    error.StatusCode is (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
                        ? useAccountKey ? " 请检查密钥和模型查询权限。" : " 可点击「查账号模型」。"
                        : " " + ManualModelHint;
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
        AccountCatalogButton.IsEnabled = !loading;
        CatalogProgress.Visibility = loading ? Visibility.Visible : Visibility.Collapsed;
        CatalogProgress.IsIndeterminate = loading;
    }

    private void ShowCatalogStatus(string message, bool error = false)
    {
        CatalogHint.Text = message;
        CatalogHint.SetResourceReference(TextBlock.ForegroundProperty, error ? "ErrorBrush" : "MutedBrush");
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

    private void OpenAiPlatform_Click(object sender, RoutedEventArgs e)
    {
        if (!OpenAiPlatform.TryOpen(((Button)sender).Tag as string))
            ShowStatus("无法打开浏览器，请检查系统默认浏览器。", error: true);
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
            var usedPlan = false;
            await _client.ReplyAsync(settings, [], request, _ => { }, cancellation.Token,
                exchange: new ModelExchange(settings, "测试连接", call =>
                {
                    usedPlan = call.ChatGptPlan;
                    _workspace.Usage.Record(call);
                }, status => ShowStatus(status), _workspace.Usage.PriceFor(settings)));
            if (!cancellation.IsCancellationRequested)
                ShowStatus(usedPlan ? "连接成功，已使用 ChatGPT 会员额度。" : "API 连接成功，模型已返回文本。");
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
        if (!enabled) CancelBalancePreview();
        Editor.IsEnabled = enabled;
        ProfilesBox.IsEnabled = enabled;
        SaveButton.IsEnabled = enabled;
        TestButton.IsEnabled = enabled;
        RemoveButton.IsEnabled = enabled;
    }

    private void Save_Click(object sender, RoutedEventArgs e) => SaveProfile(use: false);
    private void SaveAndUse_Click(object sender, RoutedEventArgs e) => SaveProfile(use: true);

    private void SaveProfile(bool use)
    {
        if (ReadEditor(needKey: use, needModel: use) is not { } profile ||
            ReadBalanceOptions(profile) is not { } settings)
            return;

        if (!WriteProfiles(() => _workspace.SaveModel(settings, use)))
            return;

        if (use)
            Close();
        else
        {
            RefreshProfiles(settings);
            ShowStatus("连接已保存，可在聊天输入框中选择模型。");
        }
    }

    private void Remove_Click(object sender, RoutedEventArgs e)
    {
        if (_editing is not { } profile ||
            MessageBox.Show(this, $"移除「{profile.Label}」的连接？", "移除连接",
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
        StatusLine.SetResourceReference(TextBlock.ForegroundProperty, error ? "ErrorBrush" : "AccentBrush");
        StatusLine.Visibility = Visibility.Visible;
    }

    protected override void OnClosed(EventArgs e)
    {
        CancelCatalogLoad();
        CancelBalancePreview();
        _connectionTest?.Cancel();
        _accountRequest?.Cancel();
        base.OnClosed(e);
    }
}
