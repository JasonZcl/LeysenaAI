using System.ComponentModel;
using System.Windows;
using System.Windows.Input;
using System.Windows.Threading;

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
        ArtifactShelf.ExportFinished += CloseWhenIdle;
        UpdateAppearanceLabel();
        _workspace.PropertyChanged += Workspace_PropertyChanged;
        _workspace.ScheduledMessageAdded += ScheduledMessageAdded;
        _workspace.ArtworkChanged += RefreshChatAssets;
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
        ArtifactShelf.StopExport();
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
        ArtifactShelf.ExportFinished -= CloseWhenIdle;
        _workspace.ScheduledMessageAdded -= ScheduledMessageAdded;
        _workspace.ArtworkChanged -= RefreshChatAssets;
        _workspace.Automation.PropertyChanged -= BackgroundWork_Changed;
        _workspace.Library.PropertyChanged -= BackgroundWork_Changed;
        ComposerModelPicker.ResetCatalog();
        _scheduleTimer.Tick -= ScheduleTimer_Tick;
        _workspace.Dispose();
        base.OnClosed(e);
    }

    private void Workspace_PropertyChanged(object? sender, PropertyChangedEventArgs e)
    {
        switch (e.PropertyName)
        {
            case nameof(WorkspaceSession.Settings):
                QuotaPopup.IsOpen = false;
                if (IsActive) _workspace.UpdateVisibleQuota();
                break;
            case nameof(WorkspaceSession.ProxyLabel):
            case nameof(WorkspaceSession.ConfiguredModels):
                ComposerModelPicker.ResetCatalog();
                break;
            case nameof(WorkspaceSession.IsIdle):
                CloseWhenIdle();
                if (!_workspace.IsIdle) CloseComposerMenu();
                RefreshChatFollowUps();
                break;
            case nameof(WorkspaceSession.IsSearchingHistory):
                SidebarConversationsScroll.ScrollToTop();
                break;
            case nameof(WorkspaceSession.ActiveProject) when _workspace.HasActiveProject && !_workspace.IsSearchingHistory:
                RevealSidebarSelection();
                break;
            case nameof(WorkspaceSession.Current):
                RefreshConversationView(conversationChanged: true);
                break;
            case nameof(WorkspaceSession.IsWorkbench):
                RefreshConversationView(conversationChanged: false);
                break;
            case nameof(WorkspaceSession.Artifacts):
                RefreshChatAssets();
                break;
        }
    }

    private void RefreshConversationView(bool conversationChanged)
    {
        QuotaPopup.IsOpen = false;
        if (conversationChanged || !_workspace.IsWorkbench)
            CloseVoicePanel();
        if (conversationChanged)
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

    private void CloseWhenIdle()
    {
        if (_closeWhenIdle && !HasPendingWork)
        {
            _closeWhenIdle = false;
            Dispatcher.BeginInvoke(Close, DispatcherPriority.Normal);
        }
    }

    private bool HasPendingWork => !_workspace.IsIdle || _workspace.Automation.IsExecuting || _workspace.Library.IsImporting ||
        _isExporting || ArtifactShelf.IsExporting;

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
}
