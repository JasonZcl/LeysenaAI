using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using Microsoft.Win32;

namespace LeysenaAI;

public partial class MainWindow
{
    private async void Retry_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatMessage reply })
        {
            var retry = _workspace.RetryAsync(reply);
            ShowLastMessage();
            await retry;
        }
    }

    private async void Copy_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: ChatMessage message } button || message.Text.Length == 0)
            return;

        try
        {
            Clipboard.SetText(message.Text);
        }
        catch (ExternalException)
        {
            _workspace.Notice = "剪贴板暂不可用，请再试一次。";
            return;
        }

        if (button.Tag is true)
            return;
        button.Tag = true;
        await Task.Delay(1500);
        button.ClearValue(FrameworkElement.TagProperty);
    }

    private void OpenOfficeFile_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: ChatMessage { Artifact: { IsOfficeFile: true } artifact } }) return;
        OpenOfficeOriginal(artifact);
    }

    internal void OpenOfficeOriginal(WorkArtifact artifact)
    {
        if (!artifact.IsOfficeFile) return;
        // Never pass a filename supplied by a model or a remote source to the shell.
        var file = _workspace.OfficePath(artifact);
        if (File.Exists(file)) OpenResult(file);
        else _workspace.Notice = "原文件已移除，点击「导出」可从已保存的内容重新生成。";
    }

    private void OfficeText_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatMessage { Artifact.IsOfficeFile: true } reply })
            _workspace.OpenArtifacts(new TaskEntry(_workspace.Current, reply));
    }

    private async void Export_Click(object sender, RoutedEventArgs e)
    {
        if (_isExporting || sender is not Button button)
            return;

        var reply = ResultFor(button);

        if (reply?.Artifact is not { } artifact)
            return;

        var original = artifact.Format?.Extension ?? ".md";
        var formats = ArtifactExport.TextFormats.OrderByDescending(ext => ext == original);
        var picker = new SaveFileDialog
        {
            Title = "导出" + (artifact.Format?.Label ?? "任务文档"),
            FileName = ArtifactExport.SafeStem(Path.GetFileNameWithoutExtension(artifact.FileName)),
            Filter = string.Join("|", formats.Select(ext => ArtifactExport.FilterEntry(ext, ext))),
            AddExtension = true,
            OverwritePrompt = true
        };

        if (picker.ShowDialog(this) != true)
            return;

        _isExporting = true;
        button.IsEnabled = false;
        using var activity = _workspace.Transfers.Start(picker.FileName, "导出文档", "正在导出文档…", source: reply);
        try
        {
            if (artifact.IsOfficeFile && Path.GetExtension(picker.FileName).Equals(original, StringComparison.OrdinalIgnoreCase))
            {
                var data = await _workspace.ReadOfficeAsync(reply, activity.Token);
                await WorkspaceStore.ExportFileAsync(picker.FileName, data, activity.Token);
            }
            else await WorkspaceStore.ExportAsync(picker.FileName, reply.Text, activity.Token);
            _workspace.Notice = $"已导出 {Path.GetFileName(picker.FileName)}。";
            activity.Finish(ReplyState.Complete, _workspace.Notice);
        }
        catch (OperationCanceledException) when (activity.Token.IsCancellationRequested)
        {
            _workspace.Notice = "导出已停止。";
            activity.Finish(ReplyState.Canceled, _workspace.Notice);
        }
        catch (Exception error) when (ArtifactErrors.Expected(error))
        {
            _workspace.Notice = error is InvalidDataException or AssistantException ? error.Message :
                "导出失败，请选择一个可写入的位置。";
            activity.Finish(ReplyState.Failed, _workspace.Notice);
        }
        finally
        {
            button.IsEnabled = true;
            _isExporting = false;
            CloseWhenIdle();
        }
    }

    private void SaveArtifactToLibrary_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button button && ResultFor(button) is { } reply)
            _workspace.SaveArtifactToLibrary(reply);
    }

    private static ChatMessage? ResultFor(FrameworkElement element) => element.DataContext switch
    {
        TaskEntry task => task.Reply,
        ChatMessage message => message,
        _ => null
    };

    private void ScheduledMessageAdded(Conversation conversation)
    {
        if (_workspace.IsWorkbench && ReferenceEquals(_workspace.Current, conversation) &&
            ConversationScroll.ScrollableHeight - ConversationScroll.VerticalOffset < 80)
            ShowLastMessage();
    }

    internal void ScrollToMessage(ChatMessage message) =>
        Dispatcher.BeginInvoke(() =>
        {
            if (MessageList.ItemContainerGenerator.ContainerFromItem(message) is FrameworkElement element)
                element.BringIntoView();
        }, DispatcherPriority.Loaded);

    private void Conversation_ScrollChanged(object sender, ScrollChangedEventArgs e)
    {
        if (!ReferenceEquals(e.OriginalSource, ConversationScroll))
            return;
        var previousExtent = e.ExtentHeight - e.ExtentHeightChange;
        var previousViewport = e.ViewportHeight - e.ViewportHeightChange;
        var previousOffset = e.VerticalOffset - e.VerticalChange;
        var distanceFromPreviousBottom = previousExtent - previousViewport - previousOffset;
        if (e.ExtentHeightChange > 0 && _workspace.IsRunningHere && distanceFromPreviousBottom < 60)
            ConversationScroll.ScrollToEnd();
        UpdateLatestButton();
    }

    private void UpdateLatestButton()
    {
        if (JumpToLatest != null)
            JumpToLatest.Visibility = _workspace.ShowConversation &&
                ConversationScroll.ScrollableHeight - ConversationScroll.VerticalOffset > 120
                ? Visibility.Visible : Visibility.Collapsed;
    }

    private void ShowLastMessage() => Dispatcher.BeginInvoke(ConversationScroll.ScrollToEnd, DispatcherPriority.Loaded);
}
