using System.Globalization;
using System.Windows;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class ModelSettingsWindow
{
    private (ModelProvider Provider, string Address)? _balanceScope;
    private CancellationTokenSource? _balancePreview;

    private void LoadBalanceOptions(ModelSettings? profile)
    {
        var config = profile != null && CustomBalanceReader.Supports(profile) ? profile.CustomBalance : null;
        BalancePathBox.Text = config?.Path ?? "";
        BalanceFieldBox.Text = config?.Field ?? "data.balance";
        BalanceCurrencyBox.SelectedValue = config?.Currency ?? "CNY";
        BalanceMultiplierBox.Text = config?.Multiplier.ToString(CultureInfo.InvariantCulture) ?? "1";
        BalanceEnabled.IsChecked = config != null;
        _balanceScope = null;
        ShowBalanceOptions();
    }

    private void BalanceToggled(object sender, RoutedEventArgs e)
    {
        if (_refreshing) return;
        ClearStatus();
        ShowBalanceOptions();
        if (BalanceEnabled.IsChecked == true)
        {
            BalanceEditor.BringIntoView();
            BalancePathBox.Focus();
        }
        else if (_editing?.CustomBalance != null)
        {
            BalanceNotice.Text = "保存连接后将移除自定义余额查询。";
            BalanceNotice.Visibility = Visibility.Visible;
        }
    }

    private void ShowBalanceOptions()
    {
        CancelBalancePreview();
        BalanceNotice.Visibility = Visibility.Collapsed;
        var enabled = BalanceEnabled.IsChecked == true;
        BalanceEditor.Visibility = enabled ? Visibility.Visible : Visibility.Collapsed;
        if (!enabled) return;
        var address = EditorAddress();
        _balanceScope = (Provider, address);
        BalanceOrigin.Text = ModelSettings.TryGetAddress(address, out var endpoint)
            ? $"使用当前密钥，仅向 {endpoint.GetLeftPart(UriPartial.Authority)} 发送 GET 请求。"
            : "请先填写有效的 API 基础地址。";
    }

    private void CheckBalanceScope(string address)
    {
        if (_balanceScope == null || _balanceScope == (Provider, address)) return;
        LoadBalanceOptions(null);
        BalanceNotice.Text = "地址或协议已变更，请重新启用并配置余额查询。";
        BalanceNotice.Visibility = Visibility.Visible;
    }

    private ModelSettings? ReadBalanceOptions(ModelSettings profile)
    {
        if (BalanceEnabled.IsChecked != true) return profile;
        if (_balanceScope != (profile.Provider, profile.BaseUrl))
            return Invalid("地址或协议已变更，请重新启用余额查询。", BalanceEnabled);
        if (!decimal.TryParse(BalanceMultiplierBox.Text.Trim(), NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture,
            out var multiplier) || multiplier <= 0)
            return Invalid("换算乘数必须大于 0，例如 1 或 0.01。", BalanceMultiplierBox);

        var settings = profile with
        {
            CustomBalance = CustomBalanceSettings.For(profile, BalancePathBox.Text.Trim(), BalanceFieldBox.Text.Trim(),
                BalanceCurrencyBox.SelectedValue as string ?? "", multiplier)
        };
        if (CustomBalanceReader.Validate(settings, out _) is { } reason)
        {
            ShowStatus(reason, error: true);
            BalanceEditor.BringIntoView();
            return null;
        }
        return settings;
    }

    private void BalanceInputChanged(object sender, RoutedEventArgs e)
    {
        if (_refreshing) return;
        CancelBalancePreview();
        ClearStatus();
    }

    private void CancelBalancePreview()
    {
        var request = _balancePreview;
        _balancePreview = null;
        request?.Cancel();
        BalancePreviewButton.Content = "测试查询";
        BalanceResult.Text = "保存后在聊天框自动查询。";
        BalanceResult.SetResourceReference(TextBlock.ForegroundProperty, "MutedBrush");
    }

    private async void BalancePreview_Click(object sender, RoutedEventArgs e)
    {
        if (_balancePreview != null)
        {
            CancelBalancePreview();
            return;
        }
        ClearStatus();
        if (ReadEditor(needKey: false, needModel: false) is not { } profile ||
            ReadBalanceOptions(profile) is not { CustomBalance: not null } settings) return;
        using var request = new CancellationTokenSource();
        _balancePreview = request;
        BalancePreviewButton.Content = "取消查询";
        BalanceResult.Text = "正在查询网关余额…";
        BalanceResult.SetResourceReference(TextBlock.ForegroundProperty, "MutedBrush");
        try
        {
            var result = await _workspace.PreviewBalanceAsync(settings, request.Token);
            if (_balancePreview != request) return;
            BalanceResult.Text = $"查询成功 · 余额 {result.Display}";
            BalanceResult.SetResourceReference(TextBlock.ForegroundProperty, "AccentBrush");
        }
        catch (OperationCanceledException) when (request.IsCancellationRequested) { }
        catch (AssistantException error)
        {
            if (_balancePreview != request) return;
            BalanceResult.Text = error.Message;
            BalanceResult.SetResourceReference(TextBlock.ForegroundProperty, "ErrorBrush");
        }
        finally
        {
            if (_balancePreview == request)
            {
                _balancePreview = null;
                BalancePreviewButton.Content = "测试查询";
            }
        }
    }
}
