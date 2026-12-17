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
    private void Workflow_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { Tag: WorkflowKind kind })
        {
            _workspace.UseWorkflow(kind, usePrompt: true);
            FocusDraft(atEnd: true);
        }
    }

    private void ChatMode_Click(object sender, RoutedEventArgs e)
    {
        _workspace.UseWorkflow(null);
        FocusDraft();
    }

    private void TaskMode_Click(object sender, RoutedEventArgs e)
    {
        if (!_workspace.IsTaskMode)
            _workspace.UseWorkflow(WorkflowKind.Document);
        FocusDraft();
    }

    private void Example_Click(object sender, RoutedEventArgs e)
    {
        _workspace.AddExample();
        FocusDraft(atEnd: true);
    }

    private async Task PickFilesAsync()
    {
        var picker = new OpenFileDialog
        {
            Title = "添加文件",
            Filter = "文档与图片|*.docx;*.pdf;*.txt;*.md;*.csv;*.jpg;*.jpeg;*.png|图片|*.png;*.jpg;*.jpeg|" + TextAttachments.FileFilter,
            Multiselect = true,
            CheckFileExists = true
        };

        if (picker.ShowDialog(this) == true)
        {
            await _workspace.AttachAsync(picker.FileNames);
            FocusDraft();
        }
    }

    private void RemoveAttachment_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: TextAttachment attachment })
            _workspace.Current.DraftAttachments.Remove(attachment);
    }

    private void RemoveScreenshot_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ImageAttachment attachment })
            _workspace.Current.DraftImages.Remove(attachment);
    }

    private void PickLibraryDocuments()
    {
        if (_workspace.Library.Documents.Count == 0)
        {
            _workspace.OpenLibrary();
            return;
        }

        var picker = new LibraryReferenceWindow(_workspace.Library.Documents, _workspace.Current) { Owner = this };
        if (picker.ShowDialog() == true)
        {
            _workspace.ReferenceLibraryDocuments(picker.SelectedDocuments);
            FocusDraft();
        }
    }

    private async void Send_Click(object sender, RoutedEventArgs e) => await SendFromComposerAsync();

    private void Draft_PreviewCanExecute(object sender, CanExecuteRoutedEventArgs e)
    {
        if (e.Command != ApplicationCommands.Paste || DraftBox.IsReadOnly)
            return;

        try
        {
            if (ClipboardImage.IsAvailable())
            {
                e.CanExecute = true;
                e.Handled = true;
            }
        }
        catch (ExternalException) { }
    }

    private async void Draft_PreviewExecuted(object sender, ExecutedRoutedEventArgs e)
    {
        if (e.Command != ApplicationCommands.Paste || DraftBox.IsReadOnly)
            return;

        BitmapSource? bitmap;
        try
        {
            bitmap = ClipboardImage.Read();
        }
        catch (Exception error) when (error is ExternalException or IOException or FileFormatException or NotSupportedException or ArgumentException)
        {
            e.Handled = true;
            _workspace.Notice = "剪贴板图片暂不可读取，请重新复制后再粘贴。";
            return;
        }

        if (bitmap != null)
        {
            e.Handled = true;
            await _workspace.AttachScreenshotAsync(bitmap);
        }
    }

    private async void Draft_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (HandleComposerMenuKey(e))
            return;

        if (e.Key == Key.Enter && Keyboard.Modifiers == ModifierKeys.None)
        {
            e.Handled = true;
            if (_workspace.IsIdle)
                await SendFromComposerAsync();
        }
    }

    private async Task SendFromComposerAsync()
    {
        CloseComposerMenu();
        var current = _workspace.Current;
        if (_workspace.IsIdle && _workspace.TryScheduleFromChat())
        {
            ShowScheduleReply();
            return;
        }

        if (_workspace.IsIdle && !_workspace.HasTool &&
            !OfficeFileType.IsOfficeWorkflow(OfficeWorkflows.Resolve(current.DraftWorkflow, current.Draft, current.DraftTool)))
        {
            var mode = GetCodeMode(current, out var folder);
            if (mode != CodeRequestMode.Chat)
            {
                await SendCodeFromComposerAsync(current, folder, mode);
                return;
            }
        }

        var count = current.Messages.Count;
        var sending = _workspace.SendAsync();
        if (current.Messages.Count > count)
            ShowLastMessage();

        await sending;
        if (!_closeWhenIdle && ReferenceEquals(current, _workspace.Current) && _workspace.IsWorkbench)
            FocusDraft();
    }

    private void ScheduleFromComposer_Click(object sender, RoutedEventArgs e) => CreateScheduleFromDraft();

    private void CreateScheduleFromDraft()
    {
        _workspace.TryScheduleFromChat(requested: true);
        ShowScheduleReply();
    }

    private void ScheduleFromMessage_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: ChatMessage message }) return;
        _workspace.TryScheduleFromChat(requested: true, source: message);
        ShowScheduleReply();
    }

    private void RefreshOfferedSchedules_Click(object sender, RoutedEventArgs e)
    {
        _workspace.RefreshOfferedSchedules();
        ShowScheduleReply();
    }

    private void BindScheduleChoice_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: ScheduleBindingChoice choice }) return;
        _workspace.ChooseDelivery(choice);
        ShowScheduleReply();
    }

    private void ShowScheduleReply()
    {
        ShowLastMessage();
        FocusDraft(atEnd: true);
    }

    private void EditScheduledMessage_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatScheduleCard card } && _workspace.CanManageSchedule(card))
            new ScheduleEditorWindow(_workspace, card.Job) { Owner = this }.ShowDialog();
    }

    internal void FocusDraft(bool atEnd = false)
    {
        DraftBox.Focus();
        if (atEnd)
            DraftBox.CaretIndex = DraftBox.Text.Length;
    }
}
