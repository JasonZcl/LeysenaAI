using System.ComponentModel;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Threading;

namespace LeysenaAI;

public partial class SchedulePage : UserControl
{
    private sealed class PlanCard(ScheduledJob job, bool batch, bool selected) : ObservableModel
    {
        private string _next = "";
        private bool _selected = selected;
        public ScheduledJob Job { get; } = job;
        public bool InBatch { get; } = batch;
        public bool ShowActions => !InBatch;
        public bool Selected { get => _selected; set => Set(ref _selected, value); }
        public string Preview { get; } = string.Join(" ", job.Prompt.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        public string Next { get => _next; private set => Set(ref _next, value); }

        public void UpdateTime(DateTimeOffset now)
        {
            if (!Job.Enabled || Job.NextRunAt is not { } next)
            {
                Next = Job.StatusLabel;
                return;
            }
            var elapsed = next - now;
            Next = elapsed switch
            {
                { TotalDays: >= 1 } => next.ToLocalTime().ToString("MM-dd HH:mm"),
                { TotalHours: >= 1 } => $"{(int)elapsed.TotalHours} 小时 {elapsed.Minutes} 分后执行",
                { TotalMinutes: >= 1 } => $"{(int)Math.Ceiling(elapsed.TotalMinutes)} 分钟后执行",
                { Ticks: > 0 } => "即将执行",
                _ => "等待执行"
            };
        }
    }

    private sealed record TaskOption(string Name, Guid? Id);

    private readonly DispatcherTimer _clock = new() { Interval = TimeSpan.FromSeconds(15) };
    private ScheduledTasks? _automation;
    private ScheduleStatus? _planFilter;
    private PlanCard[] _cards = [];
    private bool _showRuns;
    private bool _batch;
    private bool _updatingTaskFilters;
    private string _planQuery = "";
    private string _runQuery = "";

    public SchedulePage()
    {
        InitializeComponent();
        DataContextChanged += (_, _) =>
        {
            if (_automation != null)
                _automation.PropertyChanged -= Automation_Changed;
            _automation = (DataContext as WorkspaceSession)?.Automation;
            if (_automation != null)
                _automation.PropertyChanged += Automation_Changed;
            UpdateTaskFilters();
            RefreshPlans();
            RefreshRuns();
        };
        _clock.Tick += (_, _) => UpdateClock();
        IsVisibleChanged += (_, _) => UpdateTimer();
        Loaded += (_, _) => UpdateTimer();
        Unloaded += (_, _) => _clock.Stop();
    }

    private void Automation_Changed(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(ScheduledTasks.Jobs))
            RefreshPlans();
        if (e.PropertyName is nameof(ScheduledTasks.Jobs) or nameof(ScheduledTasks.Runs))
        {
            UpdateTaskFilters();
            RefreshRuns();
        }
    }

    private void UpdateTimer()
    {
        if (IsLoaded && IsVisible && !_showRuns)
        {
            UpdateClock();
            _clock.Start();
        }
        else
            _clock.Stop();
    }

    private void UpdateClock()
    {
        var now = DateTimeOffset.UtcNow;
        foreach (var card in _cards)
            card.UpdateTime(now);
    }

    internal void FocusSearch()
    {
        SearchBar.Visibility = Visibility.Visible;
        SearchBox.Focus();
        SearchBox.SelectAll();
    }

    private void Search_Click(object sender, RoutedEventArgs e)
    {
        if (SearchBar.Visibility == Visibility.Visible)
        {
            SearchBox.Clear();
            SearchBar.Visibility = Visibility.Collapsed;
        }
        else
            FocusSearch();
    }

    private void Search_Changed(object sender, TextChangedEventArgs e)
    {
        if (_automation == null)
            return;
        if (_showRuns)
        {
            _runQuery = SearchBox.Text.Trim();
            RefreshRuns();
        }
        else
        {
            _planQuery = SearchBox.Text.Trim();
            RefreshPlans();
        }
    }

    private void Plans_Click(object sender, RoutedEventArgs e) => SelectTab(showRuns: false);
    private void Runs_Click(object sender, RoutedEventArgs e) => SelectTab(showRuns: true);

    private void SelectTab(bool showRuns)
    {
        _showRuns = showRuns;
        PlansTab.Tag = !showRuns;
        RunsTab.Tag = showRuns;
        PlansView.Visibility = PlanActions.Visibility = Show(!showRuns);
        RunsView.Visibility = RunFilters.Visibility = Show(showRuns);
        SearchBox.Text = showRuns ? _runQuery : _planQuery;
        SearchHint.Text = showRuns ? "搜索任务名称或运行说明" : "搜索任务名称或指令";
        if (SearchBox.Text.Length > 0)
            SearchBar.Visibility = Visibility.Visible;
        UpdateTimer();
    }

    private void PlanFilter_Click(object sender, RoutedEventArgs e)
    {
        if (sender == EnabledPlans) _planFilter = ScheduleStatus.Enabled;
        else if (sender == PausedPlans) _planFilter = ScheduleStatus.Paused;
        else if (sender == FinishedPlans) _planFilter = ScheduleStatus.Finished;
        else _planFilter = null;
        RefreshPlans();
    }

    private void RefreshPlans()
    {
        var jobs = _automation?.Jobs ?? [];
        var counts = jobs.CountBy(job => job.Status).ToDictionary();
        var enabled = counts.GetValueOrDefault(ScheduleStatus.Enabled);
        var paused = counts.GetValueOrDefault(ScheduleStatus.Paused);
        var finished = counts.GetValueOrDefault(ScheduleStatus.Finished);
        AllPlans.Content = $"全部 ({jobs.Count})";
        EnabledPlans.Content = $"已启用 ({enabled})";
        PausedPlans.Content = $"已暂停 ({paused})";
        FinishedPlans.Content = $"已结束 ({finished})";
        FinishedPlans.Visibility = Show(finished > 0 || _planFilter == ScheduleStatus.Finished);
        AllPlans.Tag = _planFilter == null;
        EnabledPlans.Tag = _planFilter == ScheduleStatus.Enabled;
        PausedPlans.Tag = _planFilter == ScheduleStatus.Paused;
        FinishedPlans.Tag = _planFilter == ScheduleStatus.Finished;

        var selected = _cards.Where(card => card.Selected).Select(card => card.Job.Id).ToHashSet();
        _cards = jobs.Where(MatchesPlanFilter)
            .Select(job => new PlanCard(job, _batch, _batch && selected.Contains(job.Id))).ToArray();
        foreach (var card in _cards)
            card.PropertyChanged += (_, e) =>
            {
                if (e.PropertyName == nameof(PlanCard.Selected))
                    RefreshBatchActions();
            };
        UpdateClock();
        JobList.ItemsSource = _cards;
        NoPlans.Text = jobs.Count == 0 ? "暂无定时任务" : "没有符合条件的任务";
        NoPlans.Visibility = Show(_cards.Length == 0);
        ManageBatch.IsEnabled = jobs.Count > 0 || _batch;
        RefreshBatchActions();
    }

    private bool MatchesPlanFilter(ScheduledJob job) =>
        (_planFilter == null || job.Status == _planFilter) &&
        (Contains(job.Name, _planQuery) || Contains(job.Prompt, _planQuery));

    private void Batch_Click(object sender, RoutedEventArgs e)
    {
        _batch = !_batch;
        ManageBatch.Content = _batch ? "完成" : "批量管理";
        BatchActions.Visibility = Show(_batch);
        RefreshPlans();
    }

    private void SelectVisible_Click(object sender, RoutedEventArgs e)
    {
        var select = _cards.Any(card => !card.Selected);
        foreach (var card in _cards)
            card.Selected = select;
    }

    private void RefreshBatchActions()
    {
        if (!_batch)
            return;
        var selected = _cards.Where(card => card.Selected).ToArray();
        BatchCount.Text = $"已选 {selected.Length} 项";
        SelectVisible.Content = _cards.Length > 0 && selected.Length == _cards.Length ? "取消全选" : "全选当前结果";
        SelectVisible.IsEnabled = _cards.Length > 0;
        EnableSelected.IsEnabled = selected.Any(card => card.Job.Status == ScheduleStatus.Paused);
        PauseSelected.IsEnabled = selected.Any(card => card.Job.Status == ScheduleStatus.Enabled);
        RemoveSelected.IsEnabled = selected.Length > 0;
    }

    private void SetSelected_Click(object sender, RoutedEventArgs e) =>
        _automation?.SetEnabled(SelectedIds(), sender == EnableSelected);

    private void RemoveSelected_Click(object sender, RoutedEventArgs e)
    {
        var selected = SelectedIds();
        if (selected.Count > 0 && Confirm($"移除选中的 {selected.Count} 项任务？"))
            _automation?.RemoveJobs(selected);
    }

    private HashSet<Guid> SelectedIds() => _cards.Where(card => card.Selected).Select(card => card.Job.Id).ToHashSet();

    private void UpdateTaskFilters()
    {
        var filter = (TaskFilterBox.SelectedItem as TaskOption)?.Id;
        var options = new List<TaskOption> { new("全部任务", null) };
        if (_automation != null)
        {
            options.AddRange(_automation.Jobs.Select(job => new TaskOption(job.Name, job.Id))
                .Concat(_automation.Runs.Select(run => new TaskOption(run.JobName, run.JobId)))
                .DistinctBy(item => item.Id)
                .OrderBy(item => item.Name, StringComparer.CurrentCultureIgnoreCase));
        }
        if (options.SequenceEqual(TaskFilterBox.Items.OfType<TaskOption>()))
            return;

        _updatingTaskFilters = true;
        TaskFilterBox.ItemsSource = options;
        TaskFilterBox.SelectedItem = options.FirstOrDefault(item => item.Id == filter) ?? options[0];
        _updatingTaskFilters = false;
    }

    private void RunFilter_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (_automation != null && !_updatingTaskFilters)
            RefreshRuns();
    }

    private void RefreshRuns()
    {
        var taskId = (TaskFilterBox.SelectedItem as TaskOption)?.Id;
        var state = (RunStatusBox.SelectedItem as ComboBoxItem)?.Tag as ReplyState?;
        var runs = _automation?.Runs ?? [];
        var visible = runs.Where(run => (!taskId.HasValue || run.JobId == taskId) &&
            (!state.HasValue || run.State == state) &&
            (Contains(run.JobName, _runQuery) || Contains(run.Notice, _runQuery))).ToArray();
        RunList.ItemsSource = visible;
        NoRuns.Text = runs.Count == 0 ? "暂无运行记录" : "没有符合条件的运行记录";
        NoRuns.Visibility = Show(visible.Length == 0);
    }

    private static bool Contains(string? text, string query) =>
        query.Length == 0 || text?.Contains(query, StringComparison.OrdinalIgnoreCase) == true;

    private static Visibility Show(bool visible) => visible ? Visibility.Visible : Visibility.Collapsed;

    private void New_Click(object sender, RoutedEventArgs e) => ShowEditor();

    private void Edit_Click(object sender, RoutedEventArgs e)
    {
        if (((FrameworkElement)sender).DataContext is not PlanCard card)
            return;
        if (_batch && sender is Button)
            card.Selected = !card.Selected;
        else
            ShowEditor(card.Job);
    }

    private void ShowEditor(ScheduledJob? job = null)
    {
        if (DataContext is WorkspaceSession workspace)
            new ScheduleEditorWindow(workspace, job) { Owner = Window.GetWindow(this) }.ShowDialog();
    }

    private async void Run_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is not WorkspaceSession workspace ||
            ((FrameworkElement)sender).DataContext is not PlanCard card ||
            workspace.Automation.Jobs.FirstOrDefault(job => job.Id == card.Job.Id) is not { } current)
            return;
        if (!workspace.IsIdle || workspace.Automation.IsExecuting)
        {
            workspace.Automation.Notice = "请等当前运行结束后再试。";
            return;
        }

        await workspace.Automation.RunNowAsync(current);
    }

    private void Toggle_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not ToggleButton { DataContext: PlanCard card } toggle || _automation == null)
            return;
        var changed = _automation.SetEnabled(new HashSet<Guid> { card.Job.Id }, toggle.IsChecked == true);
        if (!changed)
            toggle.SetCurrentValue(ToggleButton.IsCheckedProperty, card.Job.Enabled);
    }

    private void PlanMenu_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { ContextMenu: { } menu } button)
        {
            menu.PlacementTarget = button;
            menu.IsOpen = true;
        }
    }

    private void PlanHistory_Click(object sender, RoutedEventArgs e)
    {
        if (((FrameworkElement)sender).DataContext is not PlanCard card)
            return;
        _runQuery = "";
        SelectTab(showRuns: true);
        RunStatusBox.SelectedIndex = 0;
        TaskFilterBox.SelectedValue = card.Job.Id;
    }

    private void Remove_Click(object sender, RoutedEventArgs e)
    {
        if (((FrameworkElement)sender).DataContext is PlanCard card && Confirm($"移除「{card.Job.Name}」的定时任务？"))
            _automation?.RemoveJobs(new HashSet<Guid> { card.Job.Id });
    }

    private void OpenRun_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ScheduledRun { CanOpen: true } run } &&
            Window.GetWindow(this) is MainWindow window)
            window.OpenScheduledRun(run);
    }

    private void RemoveRun_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ScheduledRun { CanRemove: true } run } &&
            Confirm($"删除「{run.JobName}」的这条运行记录？"))
            _automation?.RemoveRun(run.Id);
    }

    private bool Confirm(string question) => MessageBox.Show(Window.GetWindow(this), question, "确认删除",
        MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes;
}
