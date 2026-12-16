using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Microsoft.Win32;

namespace LeysenaAI;

public partial class MainWindow : Window
{
    private readonly WorkspaceSession _workspace;
    private readonly DispatcherTimer _scheduleTimer = new(DispatcherPriority.Background) { Interval = TimeSpan.FromSeconds(2) };
    private bool _closeWhenIdle;
    private bool _isExporting;

    internal MainWindow(WorkspaceStore store, Func<CancellationToken, Task<PlanQuotaSnapshot>>? quotaReader = null)
    {
        _workspace = new WorkspaceSession(store, quotaReader);
        if (Application.Current is App app)
            app.ApplyAppearance(_workspace.Appearance);
        InitializeComponent();
        UpdateAppearanceLabel();
        _workspace.PropertyChanged += Workspace_PropertyChanged;
        _workspace.ScheduledMessageAdded += ScheduledMessageAdded;
        _workspace.Automation.PropertyChanged += BackgroundWork_Changed;
        _workspace.Library.PropertyChanged += BackgroundWork_Changed;
        ComposerModelPicker.Accepted += AcceptComposerModel;
        ComposerModelPicker.Dismiss += DismissComposerModel;
        ComposerModelPicker.ManageConnections += OpenModelSettings;
        DataContext = _workspace;
        CodePanel.Dismiss += () => SetCodePanelVisibility(false);
        CodePanel.ShowConversation(_workspace.Current.Id);
        RefreshChatRuns();
        RefreshChatAssets();
        RefreshChatFollowUps();
        CommandManager.AddPreviewCanExecuteHandler(DraftBox, Draft_PreviewCanExecute);
        CommandManager.AddPreviewExecutedHandler(DraftBox, Draft_PreviewExecuted);
        _scheduleTimer.Tick += ScheduleTimer_Tick;
        Loaded += (_, _) =>
        {
            _scheduleTimer.Start();
            if (IsActive) _workspace.UpdateVisibleQuota();
        };
        Deactivated += (_, _) => CloseComposerMenu();
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        base.OnClosing(e);
        _scheduleTimer.Stop();
        _voiceStop?.Cancel();
        _downloadStop?.Cancel();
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
        _workspace.ScheduledMessageAdded -= ScheduledMessageAdded;
        _workspace.Automation.PropertyChanged -= BackgroundWork_Changed;
        _workspace.Library.PropertyChanged -= BackgroundWork_Changed;
        ComposerModelPicker.ResetCatalog();
        _scheduleTimer.Tick -= ScheduleTimer_Tick;
        _workspace.Dispose();
        base.OnClosed(e);
    }

    private void Workspace_PropertyChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(WorkspaceSession.Settings))
        {
            QuotaPopup.IsOpen = false;
            if (IsActive) _workspace.UpdateVisibleQuota();
        }
        if (e.PropertyName == nameof(WorkspaceSession.ProxyLabel))
            ComposerModelPicker.ResetCatalog();
        if (e.PropertyName == nameof(WorkspaceSession.IsIdle))
            CloseWhenIdle();
        else if (e.PropertyName == nameof(WorkspaceSession.SelectedArtifact))
            ArtifactPreviewScroll.ScrollToTop();
        else if (e.PropertyName == nameof(WorkspaceSession.ConfiguredModels))
            ComposerModelPicker.ResetCatalog();
        else if (e.PropertyName == nameof(WorkspaceSession.IsSearchingHistory))
            SidebarConversationsScroll.ScrollToTop();
        else if (e.PropertyName == nameof(WorkspaceSession.ActiveProject) && _workspace.HasActiveProject && !_workspace.IsSearchingHistory)
            RevealSidebarSelection();
        else if (e.PropertyName is nameof(WorkspaceSession.IsWorkbench) or nameof(WorkspaceSession.Current))
        {
            QuotaPopup.IsOpen = false;
            if (!_workspace.IsWorkbench || e.PropertyName == nameof(WorkspaceSession.Current))
                CloseVoicePanel();
            if (e.PropertyName == nameof(WorkspaceSession.Current))
            {
                CloseChatRuns();
                ChatAssetsPanel.Visibility = Visibility.Collapsed;
                SetCodePanelVisibility(false);
                CodePanel.ShowConversation(_workspace.Current.Id);
            }
            else if (!_workspace.IsWorkbench)
                SetCodePanelVisibility(false);
            CloseComposerMenu();
            _dismissedToken = null;
            RefreshChatRuns();
            RefreshChatAssets();
            RefreshChatFollowUps();
            UpdateLatestButton();
        }
        else if (e.PropertyName == nameof(WorkspaceSession.Artifacts))
            RefreshChatAssets();
        if (e.PropertyName == nameof(WorkspaceSession.IsIdle))
        {
            if (!_workspace.IsIdle)
                CloseComposerMenu();
            RefreshChatFollowUps();
        }
    }

    private void CloseWhenIdle()
    {
        if (_closeWhenIdle && !HasPendingWork)
        {
            _closeWhenIdle = false;
            Dispatcher.BeginInvoke(Close, DispatcherPriority.Normal);
        }
    }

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

    private bool HasPendingWork => !_workspace.IsIdle || _workspace.Automation.IsExecuting || _workspace.Library.IsImporting || _isExporting;

    private void BackgroundWork_Changed(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName is nameof(ScheduledTasks.IsExecuting) or nameof(KnowledgeLibrary.IsImporting))
            CloseWhenIdle();
        if (sender == _workspace.Automation && e.PropertyName is nameof(ScheduledTasks.Jobs) or nameof(ScheduledTasks.Runs))
            RefreshChatRuns();
    }

    private async void ScheduleTimer_Tick(object? sender, EventArgs e)
    {
        _workspace.Usage.RefreshDate();
        if (!_closeWhenIdle && IsActive && WindowState != WindowState.Minimized)
            _workspace.UpdateVisibleQuota();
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

    private void Appearance_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { ContextMenu: { } menu } button)
        {
            AppearanceError.Visibility = Visibility.Collapsed;
            menu.PlacementTarget = button;
            menu.IsOpen = true;
        }
    }

    private void SetAppearance_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not MenuItem { Tag: Appearance appearance })
            return;

        AppearanceButton.ContextMenu.IsOpen = false;
        try
        {
            _workspace.SetAppearance(appearance);
            if (Application.Current is App app)
                app.ApplyAppearance(appearance);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            AppearanceError.Visibility = Visibility.Visible;
        }
        UpdateAppearanceLabel();
    }

    private void UpdateAppearanceLabel()
    {
        AppearanceLabel.Text = _workspace.Appearance == Appearance.Dark ? "深色" : "标准";
        foreach (var item in AppearanceButton.ContextMenu.Items.OfType<MenuItem>())
            item.IsChecked = item.Tag is Appearance choice && choice == _workspace.Appearance;
    }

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
            var fromSearch = _workspace.IsSearchingHistory;
            if (fromSearch) _workspace.HistoryQuery = "";
            OpenProjectConversation(conversation);
            if (fromSearch && !_workspace.HasActiveProject) RevealSidebarSelection();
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

    private void Settings_Click(object sender, RoutedEventArgs e) => OpenModelSettings(add: false);

    private void PlanSetup_Click(object sender, RoutedEventArgs e) => OpenPlanSetup();

    internal void OpenPlanSetup()
    {
        ModelPickerPopup.IsOpen = false;
        var window = new ModelSettingsWindow(_workspace) { Owner = this };
        window.Loaded += (_, _) => window.SelectPlanSetup();
        window.ShowDialog();
        ComposerModelPicker.ResetCatalog();
    }

    private void Proxy_Click(object sender, RoutedEventArgs e)
    {
        ModelPickerPopup.IsOpen = false;
        new ProxySettingsWindow(_workspace) { Owner = this }.ShowDialog();
    }

    internal void OpenModelSettings(bool add)
    {
        ModelPickerPopup.IsOpen = false;
        var settings = new ModelSettingsWindow(_workspace) { Owner = this };
        if (add)
            settings.Loaded += (_, _) => settings.AddConnection();
        settings.ShowDialog();
        ComposerModelPicker.ResetCatalog();
    }

    private void ModelPicker_Click(object sender, RoutedEventArgs e)
    {
        CloseComposerMenu();
        ModelPickerPopup.IsOpen = !ModelPickerPopup.IsOpen;
        if (ModelPickerPopup.IsOpen)
            ComposerModelPicker.Open(_workspace);
    }

    private void AcceptComposerModel()
    {
        ModelPickerPopup.IsOpen = false;
        FocusDraft();
    }

    private void DismissComposerModel()
    {
        ModelPickerPopup.IsOpen = false;
        ModelPickerButton.Focus();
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

    private void Window_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape && HistorySearchBox.IsKeyboardFocusWithin && HistorySearchBox.Text.Length > 0)
        {
            e.Handled = true;
            ClearHistorySearch_Click(sender, e);
            return;
        }
        if (VoicePanel.IsVisible && e.Key == Key.Escape)
        {
            e.Handled = true;
            CloseVoicePanel();
            return;
        }
        if (ModelPickerPopup.IsOpen && ComposerModelPicker.IsKeyboardFocusWithin)
            return;

        if (e.Key == Key.B && Keyboard.Modifiers == ModifierKeys.Control)
        {
            e.Handled = true;
            SetSidebarCollapsed(SidebarPanel.IsVisible);
        }
        else if (e.Key == Key.K && Keyboard.Modifiers == ModifierKeys.Control)
        {
            e.Handled = true;
            FocusConversationSearch();
        }
        else if (e.Key == Key.N && Keyboard.Modifiers == ModifierKeys.Control)
        {
            e.Handled = true;
            New_Click(sender, e);
        }
        else if (e.Key == Key.F && Keyboard.Modifiers == ModifierKeys.Control)
        {
            e.Handled = true;
            if (_workspace.ShowSchedules)
                SchedulesPage.FocusSearch();
            else
                FocusConversationSearch();
        }
        else if (e.Key == Key.Escape && ModelPickerPopup.IsOpen)
        {
            e.Handled = true;
            DismissComposerModel();
        }
        else if (e.Key == Key.Escape && !ComposerCommandPopup.IsOpen && _workspace.IsRunningHere)
        {
            e.Handled = true;
            _workspace.Stop();
        }
    }

    private async Task SendFromComposerAsync()
    {
        CloseComposerMenu();
        var current = _workspace.Current;
        if (_workspace.IsIdle && _workspace.TryScheduleFromChat())
        {
            ShowLastMessage();
            FocusDraft(atEnd: true);
            return;
        }
        if (_workspace.IsIdle && !_workspace.HasTool && GetCodeMode(current, out var folder) is { } codeMode && codeMode != CodeRequestMode.Chat)
        {
            await SendCodeFromComposerAsync(current, folder, codeMode);
            return;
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
        ShowLastMessage();
        FocusDraft(atEnd: true);
    }

    private void ScheduleFromMessage_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatMessage message })
        {
            _workspace.TryScheduleFromChat(requested: true, source: message);
            ShowLastMessage();
            FocusDraft(atEnd: true);
        }
    }

    private void RefreshOfferedSchedules_Click(object sender, RoutedEventArgs e)
    {
        _workspace.RefreshOfferedSchedules();
        ShowLastMessage();
        FocusDraft(atEnd: true);
    }

    private void BindScheduleChoice_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: ScheduleBindingChoice choice }) return;
        _workspace.ChooseDelivery(choice);
        ShowLastMessage();
        FocusDraft(atEnd: true);
    }

    private void EditScheduledMessage_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatScheduleCard card } && _workspace.CanManageSchedule(card))
            new ScheduleEditorWindow(_workspace, card.Job) { Owner = this }.ShowDialog();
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
            FileName = Path.GetFileNameWithoutExtension(artifact.FileName),
            Filter = "Markdown 文档 (*.md)|*.md|Word 文档 (*.docx)|*.docx",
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

    private void FocusDraft(bool atEnd = false)
    {
        DraftBox.Focus();
        if (atEnd)
            DraftBox.CaretIndex = DraftBox.Text.Length;
    }
}
