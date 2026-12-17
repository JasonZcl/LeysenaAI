using System.Windows;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class ModelSettingsWindow
{
    private CancellationTokenSource? _accountRequest;
    private ChatGptBilling SelectedBilling => BillingBox.SelectedIndex switch
    {
        1 => ChatGptBilling.ApiThenPlan, 2 => ChatGptBilling.PlanOnly, _ => ChatGptBilling.ApiOnly
    };
    private ChatGptAccount? SelectedAccount => AccountBox.SelectedValue is Guid id ? _workspace.ChatGpt.Find(id) : null;

    private void LoadPlanOptions(ModelSettings? profile)
    {
        BillingBox.SelectedIndex = profile?.HasChatGptPlan == true ? (int)profile.Billing : 0;
        BindAccounts(profile?.ChatGptAccountId ?? Guid.Empty);
    }

    private void BindAccounts(Guid selected)
    {
        var before = _refreshing;
        _refreshing = true;
        var accounts = _workspace.ChatGpt.All;
        AccountBox.ItemsSource = accounts;
        AccountBox.SelectedValue = selected != Guid.Empty ? selected :
            (accounts.FirstOrDefault(a => a.Granted) ?? accounts.FirstOrDefault())?.Id;
        _refreshing = before;
    }

    internal void SelectPlanSetup()
    {
        if (!_workspace.Settings.IsOfficialOpenAI)
        {
            var official = _workspace.ConfiguredModels.FirstOrDefault(m => m.IsOfficialOpenAI);
            if (official == null) AddConnection();
            else RefreshProfiles(official);
        }
        else ModelBox.Text = _workspace.Settings.Model;
        if (SelectedBilling == ChatGptBilling.ApiOnly) BillingBox.SelectedIndex = (int)ChatGptBilling.ApiThenPlan;
        PlanPanel.BringIntoView();
        SignInButton.Focus();
    }

    private void UpdatePlanOptions(bool official)
    {
        PlanPanel.Visibility = official ? Visibility.Visible : Visibility.Collapsed;
        SyncAfterLogin.Visibility = _workspace.Quota.UseWebsite ? Visibility.Visible : Visibility.Collapsed;
        var plan = official && SelectedBilling != ChatGptBilling.ApiOnly;
        var only = plan && SelectedBilling == ChatGptBilling.PlanOnly;
        ApiKeySection.Visibility = only ? Visibility.Collapsed : Visibility.Visible;
        AccountRow.Visibility = AccountBox.Items.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        var account = SelectedAccount;
        SignOutButton.Visibility = account?.SignedIn == true ? Visibility.Visible : Visibility.Collapsed;
        SignInButton.Content = account?.Granted == true ? "重新授权" : "使用 ChatGPT 继续";
        AccountCatalogButton.Content = plan ? "查会员模型" : "查账号模型";
        PlanHint.Text = (plan, only) switch
        {
            (false, _) => "登录 ChatGPT 并授权后，可在 API 余额耗尽时自动使用会员额度。",
            (_, true) => "仅使用会员额度，无需 API 密钥。支持对话、截图和可用的联网搜索，绘图、语音和云端计算需单独配置。",
            _ => "先用 API 赠金，再用已购余额，余额耗尽后自动转会员。未配置密钥时直接使用会员。"
        };
        if (plan && account?.Granted != true) PlanHint.Text += " 请先登录并允许使用会员额度。";
        if (only) ProtocolHint.Text = "ChatGPT 会员通过 OpenAI Responses 调用，可用模型以会员目录为准。";
        if (plan && !only) CreditHint.Visibility = Visibility.Collapsed;
    }

    private void Billing_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (_refreshing || PresetBox.SelectedItem == null) return;
        CancelCatalogLoad();
        if (_hasAccountModelOptions) ResetModelOptions(ModelBox.Text);
        RefreshHints();
        RefreshCatalogHint();
        ClearStatus();
    }

    private async void SignIn_Click(object sender, RoutedEventArgs e) => await AccountActionAsync(SelectedAccount, false);
    private async void AddAccount_Click(object sender, RoutedEventArgs e) => await AccountActionAsync(null, false);
    private async void SignOut_Click(object sender, RoutedEventArgs e) => await AccountActionAsync(SelectedAccount, true);

    private async Task AccountActionAsync(ChatGptAccount? selected, bool signOut)
    {
        if (_accountRequest != null || _connectionTest != null) return;
        CancelCatalogLoad();
        using var cancel = new CancellationTokenSource();
        _accountRequest = cancel;
        SetEditingEnabled(false);
        ShowStatus(signOut ? "正在退出 ChatGPT…" : "请在系统浏览器登录 ChatGPT 并允许使用会员额度。关闭本窗口可取消。");
        var loadModels = false;
        try
        {
            if (signOut && selected != null)
            {
                var revoked = await _workspace.ChatGpt.SignOutAsync(selected.Id, cancel.Token);
                BindAccounts(selected.Id);
                ShowStatus(revoked ? "已退出此账号。会员请求需要重新授权。" :
                    "已清除本机授权，未能确认远程撤销。可在 ChatGPT 设置中断开此应用。", !revoked);
            }
            else
            {
                var sync = _workspace.Quota.UseWebsite && SyncAfterLogin.IsChecked == true;
                var account = await _workspace.ChatGpt.SignInAsync(selected?.Id, cancel.Token, showUsage: sync);
                if (cancel.IsCancellationRequested) return;
                BindAccounts(account.Id);
                if (account.Granted && SelectedBilling == ChatGptBilling.ApiOnly)
                    BillingBox.SelectedIndex = (int)ChatGptBilling.ApiThenPlan;
                ShowStatus(account.Granted ? "会员已连接。选好模型并保存后即可使用。" :
                    "已登录，但没有获得会员额度权限。请重新授权或使用 API。", !account.Granted);
                if (sync && account.Granted) _ = _workspace.SyncUsagePageAsync(account);
                loadModels = account.Granted;
            }
            ResetModelOptions(ModelBox.Text);
            RefreshHints();
            RefreshCatalogHint();
        }
        catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
        catch (AssistantException ex) { ShowStatus(ex.Message, true); }
        finally { _workspace.RefreshQuotaAccount(); _accountRequest = null; SetEditingEnabled(true); }
        if (loadModels && IsVisible) await LoadPlanModelsAsync();
    }
}
