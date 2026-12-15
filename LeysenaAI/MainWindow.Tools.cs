using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

namespace LeysenaAI;

public partial class MainWindow
{
    private CancellationTokenSource? _downloadStop;
    private CancellationTokenSource? _voiceStop;
    private RealtimeVoice? _voice;

    private void Usage_Click(object sender, RoutedEventArgs e)
    {
        _workspace.OpenUsage();
    }

    private void OpenAiPlatform_Click(object sender, RoutedEventArgs e)
    {
        if (!OpenAiPlatform.TryOpen(((Button)sender).Tag as string))
            _workspace.Notice = "无法打开官方页面，请检查系统默认浏览器。";
    }

    private void Toolbar_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        var width = e.NewSize.Width;
        PermissionLabel.Visibility = width < 600 ? Visibility.Collapsed : Visibility.Visible;
        ToolsLabel.Visibility = width < 545 ? Visibility.Collapsed : Visibility.Visible;
        ComposerModes.Tag = width < 500 ? "compact" : null;
        ScheduleShortcut.Visibility = width < 440 ? Visibility.Collapsed : Visibility.Visible;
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
        using var stop = _downloadStop = new CancellationTokenSource();
        _isExporting = true;
        button.IsEnabled = false;
        _workspace.Notice = "正在下载计算结果…";
        try
        {
            var bytes = await _workspace.Client.DownloadSandboxFileAsync(profile, file, stop.Token);
            await WorkspaceStore.ExportFileAsync(picker.FileName, bytes, stop.Token);
            _workspace.Notice = "已保存计算结果。";
        }
        catch (AssistantException error) { _workspace.Notice = error.Message + " 云端文件可能已过期。"; }
        catch (OperationCanceledException) { _workspace.Notice = "下载已取消。"; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            _workspace.Notice = "无法保存计算结果，请检查目标目录。";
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
