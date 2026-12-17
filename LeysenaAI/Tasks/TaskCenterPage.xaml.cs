using System.ComponentModel;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;

namespace LeysenaAI;

public partial class TaskCenterPage : UserControl
{
    private sealed record KindOption(TaskKind Kind, string Label);
    private sealed record FilterTab(TaskView View, string Label, bool Selected);
    private static readonly KindOption[] Kinds =
    [
        new(TaskKind.All, "所有类型"), new(TaskKind.Work, "隐藏普通对话"),
        new(TaskKind.Document, "文档生成"), new(TaskKind.Code, "项目代码"),
        new(TaskKind.Web, "联网与研究"), new(TaskKind.Analysis, "数据分析"), new(TaskKind.File, "文件处理"),
        new(TaskKind.Image, "绘图与编辑"), new(TaskKind.Tool, "智能工具"),
        new(TaskKind.Schedule, "定时任务"), new(TaskKind.Transfer, "后台文件操作"), new(TaskKind.Chat, "普通对话")
    ];
    private static readonly (TaskView View, string Name)[] States =
    [
        (TaskView.All, "全部"), (TaskView.Active, "进行中"), (TaskView.Paused, "已暂停"),
        (TaskView.Completed, "已完成"), (TaskView.Failed, "失败"), (TaskView.Stopped, "已停止"),
        (TaskView.Partial, "部分完成"), (TaskView.Skipped, "已跳过")
    ];
    private readonly DispatcherTimer _timer = new(DispatcherPriority.Background) { Interval = TimeSpan.FromSeconds(1) };
    private WorkspaceSession? _workspace;
    private TaskCenterRow[] _rows = [];
    private TaskCenterRow[] _running = [];
    private TaskView _view;
    private bool _refreshQueued;

    public TaskCenterPage()
    {
        InitializeComponent();
        TypeFilter.ItemsSource = Kinds;
        TypeFilter.SelectedIndex = 0;
        _timer.Tick += (_, _) =>
        {
            foreach (var row in _running) row.Tick();
        };
        DataContextChanged += (_, e) => Attach(e.NewValue as WorkspaceSession);
        Loaded += (_, _) => Attach(DataContext as WorkspaceSession);
        Unloaded += (_, _) => Attach(null);
    }

    private void Attach(WorkspaceSession? workspace)
    {
        if (ReferenceEquals(_workspace, workspace)) return;
        if (_workspace != null)
        {
            _workspace.PropertyChanged -= WorkspaceChanged;
            _workspace.Automation.PropertyChanged -= ScheduleChanged;
        }
        _workspace = workspace;
        if (_workspace != null)
        {
            _workspace.PropertyChanged += WorkspaceChanged;
            _workspace.Automation.PropertyChanged += ScheduleChanged;
        }
        Reload();
    }

    private void WorkspaceChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(WorkspaceSession.ShowTasks))
        {
            if (_workspace?.ShowTasks != true || _rows.Length == 0) Reload();
            if (_running.Length > 0 && !TaskList.Items.OfType<TaskCenterRow>().Any(r => r.IsRunning))
                ResetFiltersAndSearch();
        }
        else if (e.PropertyName is nameof(WorkspaceSession.HasActiveTask) or nameof(WorkspaceSession.IsIdle))
            QueueReload();
        else if (e.PropertyName == nameof(WorkspaceSession.ActiveTaskLabel))
            foreach (var row in _running) row.Tick();
    }

    private void ScheduleChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName is nameof(ScheduledTasks.Jobs) or nameof(ScheduledTasks.Runs) or nameof(ScheduledTasks.IsExecuting))
            QueueReload();
    }

    private void QueueReload()
    {
        if (_workspace?.ShowTasks != true || _refreshQueued) return;
        _refreshQueued = true;
        Dispatcher.BeginInvoke(() =>
        {
            _refreshQueued = false;
            Reload();
        }, DispatcherPriority.DataBind);
    }

    private void Reload()
    {
        _timer.Stop();
        if (_workspace?.ShowTasks != true)
        {
            _rows = _running = [];
            TaskList.ItemsSource = null;
            ShowFeedback("");
            return;
        }
        _rows = _workspace.TaskRows();
        _running = _rows.Where(r => r.IsRunning).ToArray();
        if (_running.Length > 0) _timer.Start();
        Filter();
    }

    internal void SelectView(TaskView view)
    {
        _view = view;
        Filter(scrollToStart: true);
    }

    private void Filter(bool scrollToStart = false)
    {
        if (_workspace?.ShowTasks != true) return;
        var kind = (TypeFilter.SelectedItem as KindOption)?.Kind ?? TaskKind.All;
        var query = SearchBox.Text.Trim();
        var matches = _rows.Where(row => row.Matches(kind, query)).ToArray();
        var counts = matches.CountBy(r => r.View).ToDictionary();
        counts[TaskView.All] = matches.Length;
        Tabs.ItemsSource = States.Where(item => item.View is not (TaskView.Partial or TaskView.Skipped) ||
            counts.ContainsKey(item.View) || _view == item.View)
            .Select(item => new FilterTab(item.View, $"{item.Name}  {counts.GetValueOrDefault(item.View)}", _view == item.View)).ToArray();
        var visible = _view == TaskView.All ? matches : matches.Where(r => r.View == _view).ToArray();
        TaskList.ItemsSource = visible;
        if (scrollToStart && visible.Length != 0) TaskList.ScrollIntoView(visible[0]);
        EmptyPanel.Visibility = visible.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        var filtered = query.Length > 0 || kind != TaskKind.All || _view != TaskView.All;
        EmptyTitle.Text = filtered ? "没有匹配的任务" : "还没有任务";
        EmptyHint.Text = filtered ? "试试其他关键词、类型或状态。" : "新建任务或发送消息后，就能在这里查看进度和结果。";
        ResetFilters.Visibility = filtered ? Visibility.Visible : Visibility.Collapsed;
    }

    private void Tab_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: FilterTab tab }) SelectView(tab.View);
    }

    private void Type_Changed(object sender, SelectionChangedEventArgs e) => Filter(scrollToStart: true);

    private void Search_Changed(object sender, TextChangedEventArgs e)
    {
        ClearSearch.Visibility = SearchBox.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        SearchHint.Visibility = SearchBox.Text.Length > 0 ? Visibility.Collapsed : Visibility.Visible;
        Filter(scrollToStart: true);
    }

    private void ClearSearch_Click(object sender, RoutedEventArgs e)
    {
        SearchBox.Clear();
        SearchBox.Focus();
    }

    private void Reset_Click(object sender, RoutedEventArgs e) => ResetFiltersAndSearch();

    private void ResetFiltersAndSearch()
    {
        TypeFilter.SelectedIndex = 0;
        SearchBox.Clear();
        SelectView(TaskView.All);
    }

    private void ShowFeedback(string message)
    {
        Feedback.Text = message;
        Feedback.Visibility = message.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
    }

    private void Open_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace != null && sender is Button { DataContext: TaskCenterRow { Transfer.DocumentId: { } id } } &&
            _workspace.Library.Find(id) is { } document)
        {
            _workspace.Library.Query = "";
            _workspace.Library.Selected = document;
            _workspace.OpenLibrary();
            return;
        }
        if (_workspace == null || sender is not Button { DataContext: TaskCenterRow { Entry: { } task } row }) return;
        if (row.HasDocument)
        {
            _workspace.SelectedArtifact = task;
            _workspace.OpenArtifacts();
        }
        else Conversation_Click(sender, e);
    }

    private void Conversation_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace == null || sender is not Button { DataContext: TaskCenterRow { Entry: { } task } row }) return;
        if (Window.GetWindow(this) is MainWindow main) main.OpenTaskConversation(task);
        else _workspace.OpenConversation(task.Conversation);
        if (row is { Primary: TaskKind.Code, State: ReplyState.Failed or ReplyState.Canceled, Request: { } request })
        {
            var chat = task.Conversation;
            if (_workspace.IsIdle && chat.Draft.Length == 0 && chat.DraftAttachments.Count == 0 && chat.DraftImages.Count == 0 &&
                chat.DraftWorkflow == null && chat.DraftTool == ChatTool.None)
            {
                chat.Draft = request.Text;
                foreach (var file in request.Attachments) chat.DraftAttachments.Add(file);
                foreach (var image in request.Images) chat.DraftImages.Add(image);
            }
            _workspace.Notice = "请核对项目目录和选中的文件后再发送代码请求。";
        }
    }

    private void Pause_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace == null || sender is not Button { DataContext: TaskCenterRow { Reply: { } reply } }) return;
        if (!_workspace.ToggleTaskPause(reply)) return;
        if (_view is TaskView.Active or TaskView.Paused)
            _view = _workspace.IsTaskPaused(reply) ? TaskView.Paused : TaskView.Active;
    }

    private void Stop_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace == null || sender is not Button { DataContext: TaskCenterRow row }) return;
        if (row.Transfer != null) row.Transfer.Stop();
        else if (row.Run != null) _workspace.Automation.CancelRun(row.Run.Id);
        else if (row.Reply != null) _workspace.StopTask(row.Reply);
        QueueReload();
    }

    private void Plan_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace == null || sender is not Button { DataContext: TaskCenterRow { Job: { } job, CanTogglePlan: true } }) return;
        var automation = _workspace.Automation;
        if (!automation.Jobs.Contains(job)) return;
        var changed = automation.SetEnabled(new HashSet<Guid> { job.Id }, !job.Enabled);
        ShowFeedback(changed ? $"已{(job.Enabled ? "暂停" : "恢复")}计划「{job.Name}」。" : automation.Notice);
    }

    private async void Retry_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace == null || sender is not Button { DataContext: TaskCenterRow { CanStart: true, CanRetry: true } row }) return;
        ResetFiltersAndSearch();
        ShowFeedback("");
        var workspace = _workspace;
        var retry = workspace.RetryTaskAsync(row);
        if (row.Run == null && workspace.IsWorkbench && Window.GetWindow(this) is MainWindow main &&
            workspace.Current.Messages.LastOrDefault() is { } reply) main.ScrollToMessage(reply);
        await retry;
        if (row.Run != null && workspace.ShowTasks && workspace.Automation.Notice.Length > 0)
            ShowFeedback(workspace.Automation.Notice);
    }

    private void Create_Click(object sender, RoutedEventArgs e)
    {
        CreateButton.ContextMenu.PlacementTarget = CreateButton;
        CreateButton.ContextMenu.IsOpen = true;
    }

    private void Start_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace?.IsIdle != true || sender is not MenuItem item) return;
        ResetFiltersAndSearch();
        _workspace.NewConversation();
        if (item.Tag is WorkflowKind workflow) _workspace.UseWorkflow(workflow);
        if (item.Tag is ChatTool tool) _workspace.SelectTool(tool);
        if (Window.GetWindow(this) is MainWindow main) main.FocusDraft();
    }

    private void NewSchedule_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace == null) return;
        _workspace.OpenSchedules();
        new ScheduleEditorWindow(_workspace, null) { Owner = Window.GetWindow(this) }.ShowDialog();
    }
}
