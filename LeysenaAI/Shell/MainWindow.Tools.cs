using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

namespace LeysenaAI;

public partial class MainWindow
{
    private CancellationTokenSource? _downloadStop;
    private CancellationTokenSource? _voiceStop;
    private RealtimeVoice? _voice;

    private void QuotaHint_Opening(object sender, ToolTipEventArgs e)
    {
        e.Handled = QuotaPopup.IsOpen;
        if (!e.Handled) _workspace.UpdateVisibleQuota();
    }

    private void QuotaMenu_Click(object sender, RoutedEventArgs e)
    {
        if (PlanQuotaButton.ToolTip is ToolTip tip) tip.IsOpen = false;
        ModelPickerPopup.IsOpen = false;
        _workspace.UpdateVisibleQuota();
        QuotaPopup.IsOpen = true;
    }

    private void QuotaPopup_Closed(object? sender, EventArgs e) => _workspace.Quota.CancelReset();

    private void QuotaPanel_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Escape) return;
        if (_workspace.Quota.IsConfirming) _workspace.Quota.CancelReset();
        else { QuotaPopup.IsOpen = false; PlanQuotaButton.Focus(); }
        e.Handled = true;
    }

    private async void QuickSync_Click(object sender, RoutedEventArgs e) => await _workspace.RefreshPlanAsync();

    private void QuotaSource_Click(object sender, RoutedEventArgs e)
    {
        if (!_workspace.ChatQuota.Membership) return;
        try { _workspace.SelectQuotaSource(sender != WebsiteSource); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            _workspace.Notice = "无法保存额度来源，请检查工作区权限。";
        }
    }

    private void ImportQuota_Click(object sender, RoutedEventArgs e)
    {
        QuotaPopup.IsOpen = false;
        QuotaSource_Click(WebsiteSource, e);
        if (_workspace.ChatQuota.Membership && _workspace.Quota.UseWebsite)
            new WebsiteQuotaWindow(_workspace) { Owner = this }.ShowDialog();
    }

    private void OpenQuotaSite_Click(object sender, RoutedEventArgs e)
    {
        QuotaPopup.IsOpen = false;
        if (!OpenAiPlatform.TryOpen("plan")) _workspace.Notice = "无法打开官网用量页，请检查系统默认浏览器。";
    }

    private void ProviderSite_Click(object sender, RoutedEventArgs e)
    {
        QuotaPopup.IsOpen = false;
        if (!ProviderDashboard.TryOpen(_workspace.ChatQuota.Dashboard))
            _workspace.Notice = "无法打开服务商控制台，请检查默认浏览器。";
    }

    private void BalanceSettings_Click(object sender, RoutedEventArgs e)
    {
        QuotaPopup.IsOpen = false;
        var settings = new ModelSettingsWindow(_workspace) { Owner = this };
        settings.Loaded += (_, _) =>
        {
            settings.BalanceEnabled.BringIntoView();
            settings.BalanceEnabled.Focus();
        };
        settings.ShowDialog();
        ComposerModelPicker.ResetCatalog();
    }

    private void ResetQuota_Click(object sender, RoutedEventArgs e)
    {
        _workspace.RefreshQuotaAccount();
        if (_workspace.ChatQuota.Membership) _workspace.Quota.BeginReset();
    }

    private void CancelQuotaReset_Click(object sender, RoutedEventArgs e) => _workspace.Quota.CancelReset();

    private async void ConfirmQuotaReset_Click(object sender, RoutedEventArgs e) => await _workspace.ConfirmQuotaResetAsync();

    private void Usage_Click(object sender, RoutedEventArgs e)
    {
        QuotaPopup.IsOpen = false;
        if (sender is MenuItem item && ItemsControl.ItemsControlFromItemContainer(item) is ContextMenu menu)
            menu.IsOpen = false;
        _workspace.OpenUsage(sender == BudgetAlert ? _workspace.Usage.AlertKey : null, fromChat: sender == UsageAnalysis);
    }

    private void OpenAiPlatform_Click(object sender, RoutedEventArgs e)
    {
        if (!OpenAiPlatform.TryOpen(((Button)sender).Tag as string))
            _workspace.Notice = "无法打开官方页面，请检查系统默认浏览器。";
    }

    private void Toolbar_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        var width = e.NewSize.Width;
        PermissionLabel.Visibility = width < 640 ? Visibility.Collapsed : Visibility.Visible;
        ToolsLabel.Visibility = width < 585 ? Visibility.Collapsed : Visibility.Visible;
        ComposerModes.Tag = width < 540 ? "compact" : null;
        ScheduleShortcut.Visibility = width < 480 ? Visibility.Collapsed : Visibility.Visible;
    }

    private void ClearTool_Click(object sender, RoutedEventArgs e)
    {
        _workspace.SelectTool(ChatTool.None);
        FocusDraft();
    }

    private void Citation_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: WebCitation source } && WebCitation.TryUri(source.Url, out var uri))
            OpenResult(uri.AbsoluteUri);
    }

    private void OpenResult(string path)
    {
        try { Process.Start(new ProcessStartInfo(path) { UseShellExecute = true }); }
        catch (Exception error) when (error is Win32Exception or InvalidOperationException or IOException)
        {
            _workspace.Notice = "无法打开结果，请检查文件或默认应用。";
        }
    }

    private void OpenPicture_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatMessage { PicturePath: { } path } }) OpenResult(path);
    }

    private async void EditPicture_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: ChatMessage { PicturePath: { } path } } || !_workspace.IsIdle) return;
        SetCodePanelVisibility(false);
        _workspace.SelectTool(ChatTool.Image);
        if (_workspace.Current.DraftTool != ChatTool.Image) return;
        await _workspace.AttachAsync([path]);
        FocusDraft(atEnd: true);
    }

    private void CopyPicture_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: ChatMessage { PicturePath: { } path } }) return;
        try
        {
            using var stream = File.OpenRead(path);
            var frame = BitmapFrame.Create(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
            Clipboard.SetImage(frame);
            _workspace.Notice = "已复制图片。";
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ExternalException or NotSupportedException or FileFormatException)
        {
            _workspace.Notice = "无法复制图片，请检查文件和剪贴板。";
        }
    }

    private void SavePicture_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: ChatMessage { PicturePath: { } path } }) return;
        var picker = new SaveFileDialog { Title = "图片另存为", FileName = "LeysenaAI.png", Filter = "PNG 图片|*.png" };
        if (picker.ShowDialog(this) != true) return;
        try
        {
            File.Copy(path, picker.FileName, true);
            _workspace.Notice = "已保存图片。";
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            _workspace.Notice = "无法保存图片，请检查文件和目标目录。";
        }
    }

    private async void DownloadSandbox_Click(object sender, RoutedEventArgs e)
    {
        if (_isExporting || sender is not Button { DataContext: SandboxFile { Valid: true } file } button) return;
        var profile = _workspace.ConfiguredModels.FirstOrDefault(model => model.Id == file.Connection);
        if (profile?.IsAvailable != true || profile.BaseUrl != file.BaseUrl)
        {
            _workspace.Notice = "请先恢复生成该文件时使用的模型连接。";
            return;
        }
        var picker = new SaveFileDialog { Title = "保存云端计算结果", FileName = file.Name, Filter = "所有文件|*.*" };
        if (picker.ShowDialog(this) != true) return;
        _isExporting = true;
        button.IsEnabled = false;
        _workspace.Notice = "正在下载计算结果…";
        using var activity = _workspace.Transfers.Start(picker.FileName, "下载文件", _workspace.Notice, download: file);
        using var stop = _downloadStop = CancellationTokenSource.CreateLinkedTokenSource(activity.Token);
        try
        {
            var bytes = await _workspace.Client.DownloadSandboxFileAsync(profile, file, stop.Token);
            activity.Report("正在保存计算结果…");
            await WorkspaceStore.ExportFileAsync(picker.FileName, bytes, stop.Token);
            _workspace.Notice = "已保存计算结果。";
            activity.Finish(ReplyState.Complete, _workspace.Notice);
        }
        catch (AssistantException error)
        {
            _workspace.Notice = error.Message + " 云端文件可能已过期。";
            activity.Finish(ReplyState.Failed, _workspace.Notice);
        }
        catch (OperationCanceledException)
        {
            _workspace.Notice = stop.IsCancellationRequested ? "下载已取消。" : "下载超时，请重试。";
            activity.Finish(stop.IsCancellationRequested ? ReplyState.Canceled : ReplyState.Failed, _workspace.Notice);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            _workspace.Notice = "无法保存计算结果，请检查目标目录。";
            activity.Finish(ReplyState.Failed, _workspace.Notice);
        }
        finally
        {
            _downloadStop = null;
            button.IsEnabled = true;
            _isExporting = false;
            CloseWhenIdle();
        }
    }

    private void Voice_Click(object sender, RoutedEventArgs e) => OpenVoice();

    private void OpenVoice()
    {
        if (!_workspace.IsIdle) return;
        CloseComposerMenu();
        ModelPickerPopup.IsOpen = false;
        ModelSettings voice;
        try { voice = _workspace.ResolveTool(ChatTool.Voice); }
        catch (AssistantException) { _workspace.OpenToolSettings(); return; }
        _workspace.Notice = "";
        VoiceHint.Text = "开始后，麦克风音频会实时发送到 OpenAI，按语音用量计费。仅在本次通话内保留上下文，不保存录音。";
        VoiceStatus.Text = $"{voice.ConnectionLabel}  ·  {RealtimeVoice.Model}  ·  麦克风未开启";
        VoiceTranscript.Text = "";
        VoicePanel.Visibility = Visibility.Visible;
        ComposerSurface.Visibility = Visibility.Collapsed;
        WelcomeActions.SetCurrentValue(VisibilityProperty, Visibility.Collapsed);
        VoiceAction.Focus();
    }

    private async void VoiceAction_Click(object sender, RoutedEventArgs e)
    {
        if (_voiceStop != null)
        {
            _voiceStop.Cancel();
            return;
        }
        if (!_workspace.IsIdle || !VoicePanel.IsVisible) return;
        using var stop = _voiceStop = new CancellationTokenSource();
        _voice = new RealtimeVoice();
        _workspace.MarkVoiceRunning(true);
        VoiceTranscript.Text = "";
        VoiceAction.Content = "结束通话";
        VoiceMute.Content = "静音";
        VoiceMute.Visibility = Visibility.Visible;
        VoiceHint.Text = "AI 合成语音  ·  播放回答时暂停发送麦克风音频  ·  按 Esc 退出";
        try
        {
            var voice = _workspace.ResolveTool(ChatTool.Voice);
            await _voice.RunAsync(voice, _workspace.Proxy, status =>
            {
                if (_voice is { Muted: false }) VoiceStatus.Text = status;
            }, text =>
            {
                VoiceTranscript.Text = text;
                VoiceScroll.ScrollToEnd();
            }, _workspace.Usage.Record, stop.Token, _workspace.Usage.PriceFor(voice));
            VoiceStatus.Text = "通话已结束。";
        }
        catch (Exception) when (stop.IsCancellationRequested) { VoiceStatus.Text = "通话已结束。"; }
        catch (OperationCanceledException) { VoiceStatus.Text = "连接超时或已到 30 分钟通话时限。"; }
        catch (AssistantException error) { VoiceStatus.Text = error.Message; }
        catch (Exception error) when (error is System.Net.WebSockets.WebSocketException or System.Net.Http.HttpRequestException)
        {
            VoiceStatus.Text = "无法连接实时语音，请检查网络、API 密钥和模型权限。";
        }
        catch (Exception error) when (error is NAudio.MmException or InvalidOperationException or ArgumentException or
            UnauthorizedAccessException or IOException or System.Text.Json.JsonException or ExternalException)
        {
            VoiceStatus.Text = "语音连接异常，请检查麦克风、扬声器及系统录音权限。";
        }
        finally
        {
            VoiceAction.Content = "开始通话";
            VoiceHint.Text = "麦克风已关闭。再次开始会建立新通话，按语音用量计费。";
            VoiceMute.Visibility = Visibility.Collapsed;
            _voiceStop = null;
            _voice = null;
            _workspace.MarkVoiceRunning(false);
        }
    }

    private void VoiceMute_Click(object sender, RoutedEventArgs e)
    {
        if (_voice == null) return;
        _voice.Muted = !_voice.Muted;
        VoiceMute.Content = _voice.Muted ? "取消静音" : "静音";
        VoiceStatus.Text = _voice.Muted ? "已静音" : "已取消静音";
    }

    private void CloseVoice_Click(object sender, RoutedEventArgs e) => CloseVoicePanel();

    private void CloseVoicePanel()
    {
        _voiceStop?.Cancel();
        VoicePanel.Visibility = Visibility.Collapsed;
        ComposerSurface.Visibility = Visibility.Visible;
        WelcomeActions.GetBindingExpression(VisibilityProperty)?.UpdateTarget();
        VoiceTranscript.Text = "";
    }
}
