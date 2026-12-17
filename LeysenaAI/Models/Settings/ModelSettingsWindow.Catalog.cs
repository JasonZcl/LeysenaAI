using System.ComponentModel;
using System.Diagnostics;
using System.Net;
using System.Windows;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class ModelSettingsWindow
{
    private const string ManualModelHint = "可从网关控制台复制模型 ID，再点「测试连接」。";
    private enum CatalogSource { Website, PublicGateway, AccountGateway, Membership }

    private sealed record CatalogRequest(CancellationTokenSource Cancellation, CatalogSource Source)
    {
        public bool UsesAccountKey => Source is CatalogSource.AccountGateway or CatalogSource.Membership;
    }

    private CatalogRequest? _catalogLoad;
    private bool _hasAccountModelOptions;
    private bool MembershipEnabled => PlanPanel.Visibility == Visibility.Visible && SelectedBilling != ChatGptBilling.ApiOnly;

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

    private void SetModelOptions(IReadOnlyList<string> models, string entered)
    {
        entered = ModelAvailability.ResolveSpelling(models, entered);
        ModelBox.ItemsSource = models;
        ModelBox.SelectedItem = models.Contains(entered, StringComparer.Ordinal) ? entered : null;
        ModelBox.Text = entered;
    }

    private void RefreshCatalogHint()
    {
        var hasWebsite = OfficialModelCatalog.Find(Preset.Id) != null;
        AccountCatalogButton.Visibility = hasWebsite ? Visibility.Visible : Visibility.Collapsed;
        CatalogActionButton.Content = hasWebsite ? "打开官网目录" : "查账号模型";
        CatalogActionButton.ToolTip = hasWebsite ? "在浏览器中查看服务商官网目录" : "使用当前密钥查询网关的账号模型列表";
        var hint = hasWebsite ? "从服务商官网获取公开型号，无需填写密钥。" : "按所选协议查询网关目录。需要授权时，可点「查账号模型」。";
        ShowCatalogStatus(MembershipEnabled ? "点击「查会员模型」核对账号支持的型号。" : hint);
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

        if (MembershipEnabled && (useAccountKey || SelectedBilling == ChatGptBilling.PlanOnly || ReadKeyFor(EditorAddress()).Length == 0))
        {
            await LoadPlanModelsAsync();
            return;
        }

        // Public documentation requests never receive the connection's URL or credentials.
        if (!useAccountKey && OfficialModelCatalog.Find(Preset.Id) is { } website)
        {
            await RunCatalogQueryAsync(CatalogSource.Website, async token =>
                (await OfficialModelCatalog.FetchDirectoryAsync(_client, website, token), null));
            return;
        }

        var provider = Provider;
        if (!ModelSettings.TryGetAddress(NormalizeAddress(AddressBox.Text, provider), out var address))
        {
            ShowCatalogStatus("请先填写服务的 API 基础地址。", error: true);
            AddressBox.Focus();
            return;
        }

        var key = "";
        if (useAccountKey)
        {
            var endpoint = address.AbsoluteUri.TrimEnd('/');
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

        var source = useAccountKey ? CatalogSource.AccountGateway : CatalogSource.PublicGateway;
        await RunCatalogQueryAsync(source, async token =>
        {
            var gateway = await _client.ListGatewayModelsAsync(provider, address, key, token);
            return (gateway.Catalog, gateway.Address);
        });
    }

    private async Task LoadPlanModelsAsync()
    {
        if (SelectedAccount is not { Granted: true } account)
        {
            ShowCatalogStatus("请先授权 ChatGPT 会员。", true);
            SignInButton.Focus();
            return;
        }

        await RunCatalogQueryAsync(CatalogSource.Membership, async token =>
            (await _workspace.ChatGpt.CatalogAsync(account.Id, token), null));
    }

    private async Task RunCatalogQueryAsync(CatalogSource source, Func<CancellationToken, Task<(ModelDirectory Catalog, Uri? Gateway)>> fetch)
    {
        using var cancellation = new CancellationTokenSource();
        var load = new CatalogRequest(cancellation, source);
        _catalogLoad = load;
        SetCatalogLoading(true);
        ShowCatalogStatus(source switch
        {
            CatalogSource.Website => "正在读取服务商官网…",
            CatalogSource.AccountGateway => "正在按所选协议查询账号模型…",
            CatalogSource.PublicGateway => "正在按所选协议查询网关的公开模型…",
            CatalogSource.Membership => "正在获取会员可用模型…",
            _ => throw new ArgumentOutOfRangeException(nameof(source))
        });
        try
        {
            var (catalog, gateway) = await fetch(cancellation.Token);
            // Changing provider or credentials invalidates in-flight results and their UI state.
            if (_catalogLoad == load)
                ApplyCatalog(load, catalog, gateway);
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
        catch (AssistantException error)
        {
            if (_catalogLoad == load)
                ShowCatalogStatus(error.Message + CatalogErrorHint(source, error.StatusCode), error: true);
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

    private void ApplyCatalog(CatalogRequest load, ModelDirectory catalog, Uri? gateway)
    {
        var openOptions = IsActive && ModelBox.IsEnabled && FetchModelsButton.IsKeyboardFocusWithin;
        var entered = ModelBox.Text.Trim();
        var models = catalog.Models;
        SetModelOptions(models, entered.Length == 0 ? models.FirstOrDefault() ?? "" : entered);
        _hasAccountModelOptions = load.UsesAccountKey;

        if (load.Source == CatalogSource.Membership)
        {
            if (models.Count == 0) ShowCatalogStatus("该账号没有返回可选的会员模型。");
            else if (entered.Length > 0 && !models.Contains(entered, ModelAvailability.IdComparer))
                ShowCatalogStatus("当前型号不在会员目录中，请选择可用模型。");
            else ShowCatalogStatus($"已获取 {models.Count} 个会员可用模型。");
            return;
        }

        if (models.Count == 0)
        {
            ShowCatalogStatus(load.Source switch
            {
                _ when catalog.HasExclusions => "已过滤停用或不可用的型号，当前目录没有可选模型。",
                CatalogSource.AccountGateway => "网关没有为此账号返回模型。" + ManualModelHint,
                CatalogSource.PublicGateway => "网关未返回公开型号。可点「查账号模型」，或手动填写模型 ID。",
                _ => "官网未返回可读取的型号，可以打开官网目录查看。"
            });
            return;
        }

        var service = gateway == null ? Preset.Id : ModelAvailability.Service(gateway);
        if (catalog.IsExcluded(entered) || ModelAvailability.IsRetired(entered, service, DateTimeOffset.UtcNow))
            ShowCatalogStatus("当前型号已停用或不可用，请重新选择。");
        else
        {
            var kind = load.UsesAccountKey ? "账号模型" : "公开模型";
            var message = gateway == null ? $"已从官网获取 {models.Count} 个公开型号。" :
                $"已从 {gateway.AbsolutePath} 获取 {models.Count} 个{kind}。";
            if (catalog.Excluded is { Count: > 0 } excluded) message += $" 已过滤 {excluded.Count} 个不可用型号。";
            ShowCatalogStatus(message);
        }
        if (openOptions) ModelBox.IsDropDownOpen = true;
    }

    private static string CatalogErrorHint(CatalogSource source, HttpStatusCode? status) => source switch
    {
        CatalogSource.Membership => "",
        CatalogSource.Website => " 可打开官网目录查看型号。",
        _ when status is not (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden) => " " + ManualModelHint,
        CatalogSource.AccountGateway => " 请检查密钥和模型查询权限。",
        _ => " 可点击「查账号模型」。"
    };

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
}
