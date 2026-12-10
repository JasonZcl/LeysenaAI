using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;
using Microsoft.Win32;

namespace LeysenaAI;

public partial class MainWindow : Window
{
    private readonly WorkspaceSession _workspace;
    private readonly DispatcherTimer _scheduleTimer = new(DispatcherPriority.Background) { Interval = TimeSpan.FromSeconds(2) };
    private bool _closeWhenIdle;
    private bool _isExporting;

    internal MainWindow(WorkspaceStore store)
    {
        InitializeComponent();
        _workspace = new WorkspaceSession(store);
        _workspace.PropertyChanged += Workspace_PropertyChanged;
        _workspace.Automation.PropertyChanged += BackgroundWork_Changed;
        _workspace.Library.PropertyChanged += BackgroundWork_Changed;
        DataContext = _workspace;
        _scheduleTimer.Tick += ScheduleTimer_Tick;
        Loaded += (_, _) => _scheduleTimer.Start();
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        base.OnClosing(e);
        _scheduleTimer.Stop();
        if (HasPendingWork)
        {
            e.Cancel = true;
            _closeWhenIdle = true;
            _workspace.Stop();
        }
    }

    protected override void OnClosed(EventArgs e)
    {
        _workspace.PropertyChanged -= Workspace_PropertyChanged;
        _workspace.Automation.PropertyChanged -= BackgroundWork_Changed;
        _workspace.Library.PropertyChanged -= BackgroundWork_Changed;
        _scheduleTimer.Tick -= ScheduleTimer_Tick;
        _workspace.Dispose();
        base.OnClosed(e);
    }

    private void Workspace_PropertyChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(WorkspaceSession.IsIdle))
            CloseWhenIdle();
        else if (e.PropertyName == nameof(WorkspaceSession.SelectedArtifact))
            ArtifactPreviewScroll.ScrollToTop();
    }

    private void CloseWhenIdle()
    {
        if (_closeWhenIdle && !HasPendingWork)
        {
            _closeWhenIdle = false;
            Dispatcher.BeginInvoke(Close, DispatcherPriority.Normal);
        }
    }

    private bool HasPendingWork => !_workspace.IsIdle || _workspace.Automation.IsExecuting || _workspace.Library.IsImporting || _isExporting;

    private void BackgroundWork_Changed(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName is nameof(ScheduledTasks.IsExecuting) or nameof(KnowledgeLibrary.IsImporting))
            CloseWhenIdle();
    }

    private async void ScheduleTimer_Tick(object? sender, EventArgs e)
    {
        if (!_closeWhenIdle && _workspace.IsIdle)
            await _workspace.Automation.TickAsync(DateTimeOffset.UtcNow);
    }

    private void TitleBar_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ClickCount == 2)
            ToggleMaximized();
        else if (WindowState == WindowState.Normal && e.LeftButton == MouseButtonState.Pressed)
            DragMove();
    }

    private void ToggleMaximized() =>
        WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;

    private void Minimize_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;
    private void Maximize_Click(object sender, RoutedEventArgs e) => ToggleMaximized();
    private void Close_Click(object sender, RoutedEventArgs e) => Close();

    private void New_Click(object sender, RoutedEventArgs e)
    {
        _workspace.NewConversation();
        FocusDraft();
    }

    private void Home_Click(object sender, RoutedEventArgs e) => _workspace.OpenHome();
    private void Tasks_Click(object sender, RoutedEventArgs e) => _workspace.OpenTasks();
    private void Artifacts_Click(object sender, RoutedEventArgs e) => _workspace.OpenArtifacts();
    private void Library_Click(object sender, RoutedEventArgs e) => _workspace.OpenLibrary();
    private void Schedules_Click(object sender, RoutedEventArgs e) => _workspace.OpenSchedules();

    private void TaskFilter_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (_workspace != null && sender is ComboBox filter)
            _workspace.TaskFilter = (filter.SelectedItem as ComboBoxItem)?.Tag as ReplyState?;
    }

    private void Conversation_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: Conversation conversation })
        {
            _workspace.OpenConversation(conversation);
            ShowLastMessage();
        }
    }

    private void Task_Click(object sender, RoutedEventArgs e)
    {
        if (sender is FrameworkElement { DataContext: TaskEntry task })
        {
            _workspace.OpenConversation(task.Conversation);
            Dispatcher.BeginInvoke(() =>
            {
                if (MessageList.ItemContainerGenerator.ContainerFromItem(task.Reply) is FrameworkElement container)
                    container.BringIntoView(new Rect(0, 0, container.ActualWidth, Math.Min(100, container.ActualHeight)));
            }, DispatcherPriority.Loaded);
        }
    }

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

    private async void Attach_Click(object sender, RoutedEventArgs e)
    {
        var picker = new OpenFileDialog
        {
            Title = "添加文本资料",
            Filter = "文本资料 (*.txt;*.md;*.csv)|*.txt;*.md;*.csv",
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

    private void Settings_Click(object sender, RoutedEventArgs e)
    {
        ModelPickerPopup.IsOpen = false;
        new ModelSettingsWindow(_workspace) { Owner = this }.ShowDialog();
    }

    private void ModelPicker_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace.ModelChoices.Count == 0)
        {
            Settings_Click(sender, e);
            return;
        }

        ModelPickerPopup.IsOpen = !ModelPickerPopup.IsOpen;
        if (ModelPickerPopup.IsOpen)
            Dispatcher.BeginInvoke(() => ModelChoicesPanel.MoveFocus(new TraversalRequest(FocusNavigationDirection.First)),
                DispatcherPriority.Input);
    }

    private void UseModel_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ModelSettings model })
        {
            _workspace.UseModel(model);
            ModelPickerPopup.IsOpen = false;
            FocusDraft();
        }
    }

    private async void Send_Click(object sender, RoutedEventArgs e) => await SendFromComposerAsync();

    private async void Draft_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter && Keyboard.Modifiers == ModifierKeys.None)
        {
            e.Handled = true;
            if (_workspace.IsIdle)
                await SendFromComposerAsync();
        }
    }

    private void Window_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.N && Keyboard.Modifiers == ModifierKeys.Control)
        {
            e.Handled = true;
            New_Click(sender, e);
        }
        else if (e.Key == Key.F && Keyboard.Modifiers == ModifierKeys.Control)
        {
            e.Handled = true;
            HistorySearchBox.Focus();
            HistorySearchBox.SelectAll();
        }
        else if (e.Key == Key.Escape && ModelPickerPopup.IsOpen)
        {
            e.Handled = true;
            ModelPickerPopup.IsOpen = false;
            ModelPickerButton.Focus();
        }
        else if (e.Key == Key.Escape && _workspace.IsRunningHere)
        {
            e.Handled = true;
            _workspace.Stop();
        }
    }

    private async Task SendFromComposerAsync()
    {
        var current = _workspace.Current;
        var count = current.Messages.Count;
        var sending = _workspace.SendAsync();
        if (current.Messages.Count > count)
            ShowLastMessage();

        await sending;
        if (!_closeWhenIdle && ReferenceEquals(current, _workspace.Current) && _workspace.IsWorkbench)
            FocusDraft();
    }

    private async void Retry_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatMessage reply })
        {
            var retry = _workspace.RetryAsync(reply);
            ShowLastMessage();
            await retry;
        }
    }

    private void Copy_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatMessage reply })
        {
            try
            {
                Clipboard.SetText(reply.Text);
                _workspace.Notice = "已复制回复。";
            }
            catch (ExternalException)
            {
                _workspace.Notice = "剪贴板暂不可用，请再试一次。";
            }
        }
    }

    private async void Export_Click(object sender, RoutedEventArgs e)
    {
        if (_isExporting || sender is not Button button)
            return;

        var reply = ResultFor(button);

        if (reply?.Artifact is not { } artifact)
            return;

        var picker = new SaveFileDialog
        {
            Title = "导出任务文档",
            FileName = artifact.FileName,
            Filter = "Markdown 文档 (*.md)|*.md",
            DefaultExt = ".md",
            AddExtension = true,
            OverwritePrompt = true
        };

        if (picker.ShowDialog(this) != true)
            return;

        _isExporting = true;
        button.IsEnabled = false;
        try
        {
            await WorkspaceStore.ExportAsync(picker.FileName, reply.Text);
            _workspace.Notice = $"已导出 {Path.GetFileName(picker.FileName)}。";
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            _workspace.Notice = "导出失败，请选择一个可写入的位置。";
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

    private void Conversation_ScrollChanged(object sender, ScrollChangedEventArgs e)
    {
        var distanceFromPreviousBottom = e.ExtentHeight - e.ExtentHeightChange - e.ViewportHeight - e.VerticalOffset;
        if (e.ExtentHeightChange > 0 && _workspace.IsRunningHere && distanceFromPreviousBottom < 60)
            ConversationScroll.ScrollToEnd();
    }

    private void ShowLastMessage() => Dispatcher.BeginInvoke(ConversationScroll.ScrollToEnd, DispatcherPriority.Loaded);

    private void FocusDraft(bool atEnd = false)
    {
        DraftBox.Focus();
        if (atEnd)
            DraftBox.CaretIndex = DraftBox.Text.Length;
    }
}
