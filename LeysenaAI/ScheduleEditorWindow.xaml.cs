using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace LeysenaAI;

public partial class ScheduleEditorWindow : Window
{
    private readonly WorkspaceSession _workspace;
    private readonly Guid _jobId;
    private readonly ModelSettings? _selectedVariant;
    private readonly ModelSelection? _selection;
    private readonly Guid? _projectId;
    private readonly bool _missingProject;
    private ToolBinding? _search;
    private sealed record DeliveryOption(Guid? Id, string Title, string Detail)
    {
        public string FullLabel => $"{Title} · {Detail}";
    }
    private readonly List<DeliveryOption> _destinations = [];
    private DeliveryOption _destination;

    private void UpdateSearch()
    {
        ExecutionHint.Text = ModelBox.SelectedItem is ModelSettings selected
            ? $"{selected.Model} · {selected.BaseUrl}" : "请重新选择执行模型，确认任务的接收地址。";
        if (_missingProject) ExecutionHint.Text += " 原项目无法读取，保存后将解除项目关联。";
        SearchHint.Text = "";
        if (WebSearchBox.IsChecked != true || ModelBox.SelectedItem is not ModelSettings model) return;
        try
        {
            var route = _workspace.PlanTools(model, ChatTool.Search, _search);
            var manual = _workspace.SearchNeedsApproval(model.Id, route.Steps[0].Service.Id,
                _projectId.HasValue || DocumentsBox.SelectedItems.Count > 0);
            SearchHint.Text = $"搜索服务 · {route.Summary}" + (route.Shared(model) ? "。每次运行将发送任务指令和引用文件。" : "") +
                (_search != null ? " 重新勾选可更新服务。" : "") +
                (manual ? " 当前权限下需点击「立即执行」确认联网。" : "");
        }
        catch (AssistantException e) { SearchHint.Text = e.Message; }
    }

    internal ScheduleEditorWindow(WorkspaceSession workspace, ScheduledJob? job)
    {
        _workspace = workspace;
        _jobId = job?.Id ?? Guid.NewGuid();
        _projectId = workspace.FindProject(job?.ProjectId)?.Id;
        _missingProject = job?.ProjectId != null && _projectId == null;
        InitializeComponent();
        Title = job == null ? "新建定时任务" : "编辑定时任务";
        var initial = DateTime.Now.AddMinutes(5);
        NameBox.Text = job?.Name ?? "";
        DateBox.SelectedDate = job?.FirstDate.ToDateTime(TimeOnly.MinValue) ?? initial.Date;
        TimeBox.Text = (job?.Time ?? TimeOnly.FromDateTime(initial)).ToString("HH:mm", CultureInfo.InvariantCulture);
        IntervalBox.Text = (job?.IntervalMinutes ?? 5).ToString(CultureInfo.InvariantCulture);
        FrequencyBox.SelectedIndex = (int)(job?.Frequency ?? ScheduleFrequency.Once);
        WorkflowBox.SelectedIndex = (int)(job?.Workflow ?? WorkflowKind.Document);
        PromptBox.Text = job?.Prompt ?? "";
        var targetId = job?.DeliveryConversationId;
        _destinations.Add(new(null, "默认位置", "每次新建对话，行情播报沿用原会话或专用会话"));
        var seen = new HashSet<(string Title, string Detail)>();
        foreach (var chat in workspace.History)
        {
            var location = chat.SidebarLocation.ReplaceLineEndings(" · ");
            var detail = $"{location} · {chat.UpdatedAt.ToLocalTime():yyyy-MM-dd HH:mm}";
            var title = seen.Add((chat.Title, detail)) ? chat.Title : $"{chat.Title} · {chat.Id.ToString("N")[..6]}";
            _destinations.Add(new(chat.Id, title, detail));
        }
        // Never silently redirect a task when a previously bound chat could not be loaded.
        _destination = _destinations.FirstOrDefault(item => item.Id == targetId)
            ?? new(targetId, "原会话不可用", "保留原绑定，或选择其他会话");
        if (!_destinations.Contains(_destination)) _destinations.Insert(1, _destination);
        ShowDestination(_destination);
        EnabledBox.IsChecked = job?.Enabled ?? true;
        WebSearchBox.IsChecked = job?.WebSearch == true;

        var modelId = job?.ModelId ?? workspace.Settings.Id;
        _selection = job == null ? workspace.CurrentModelSelection : job.ModelSelection;
        var models = workspace.ConfiguredModels.Where(model => model.IsValid).ToList();
        var variant = workspace.ResolveModel(modelId, _selection);
        var changed = job?.ExecutionEndpoint is { } endpoint && endpoint != ToolBinding.Fingerprint(variant);
        if (!changed && _selection != null && variant.IsValid && !models.Contains(variant))
        {
            _selectedVariant = variant;
            models.Insert(0, variant);
        }
        ModelBox.ItemsSource = models;
        ModelBox.SelectedItem = changed ? null : _selectedVariant ?? models.FirstOrDefault(model => model.Id == modelId)
            ?? (job == null ? models.FirstOrDefault(model => model.IsAvailable) : null);

        _search = job?.WebSearch == true ? job.SearchService ?? (ModelBox.SelectedItem is ModelSettings m ? ToolBinding.For(m) : null) : null;
        WebSearchBox.Checked += (_, _) => UpdateSearch();
        WebSearchBox.Unchecked += (_, _) => { _search = null; UpdateSearch(); };
        ModelBox.SelectionChanged += (_, _) => { _search = null; UpdateSearch(); };
        DocumentsBox.ItemsSource = workspace.Library.Documents;
        if (job != null)
        {
            foreach (var document in workspace.Library.Documents.Where(document => job.DocumentIds.Contains(document.Id)))
                DocumentsBox.SelectedItems.Add(document);
        }

        if (workspace.Library.Documents.Count == 0)
        {
            DocumentsSurface.Visibility = Visibility.Collapsed;
            DocumentsHint.Text = "可在资料库导入文档，供定时任务使用。";
        }
        else if (job != null && DocumentsBox.SelectedItems.Count != job.DocumentIds.Count)
            DocumentsHint.Text = "有引用资料已移除，可为计划选择新的资料。";
        DocumentsBox.SelectionChanged += (_, _) => UpdateSearch();
        UpdateSearch();
    }

    private void ShowDestination(DeliveryOption option)
    {
        _destination = option;
        DeliveryLabel.Text = option.Id == null ? "默认位置" : option.FullLabel;
        DeliveryButton.ToolTip = option.FullLabel;
    }

    private void Delivery_Click(object sender, RoutedEventArgs e) => DeliveryPopup.IsOpen = true;

    private void Delivery_Opened(object sender, EventArgs e)
    {
        DeliveryButton.IsHitTestVisible = false;
        DeliveryFilter.Clear();
        DeliveryList.ItemsSource = _destinations;
        DeliveryList.SelectedItem = _destination;
        DeliveryList.ScrollIntoView(_destination);
        DeliveryFilter.Focus();
    }

    private void Delivery_Closed(object sender, EventArgs e) => DeliveryButton.IsHitTestVisible = true;

    private void DeliveryFilter_Changed(object sender, TextChangedEventArgs e)
    {
        var query = DeliveryFilter.Text.Trim();
        DeliveryPlaceholder.Visibility = DeliveryFilter.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        DeliveryList.ItemsSource = query.Length == 0 ? _destinations :
            _destinations.Where(item => item.FullLabel.Contains(query, StringComparison.OrdinalIgnoreCase)).ToArray();
        DeliveryList.SelectedItem = query.Length == 0 ? _destination : DeliveryList.Items.OfType<DeliveryOption>().FirstOrDefault();
        if (DeliveryList.SelectedItem != null) DeliveryList.ScrollIntoView(DeliveryList.SelectedItem);
        DeliveryEmpty.Visibility = DeliveryList.HasItems ? Visibility.Collapsed : Visibility.Visible;
    }

    private void DeliveryList_Click(object sender, MouseButtonEventArgs e)
    {
        if (e.OriginalSource is DependencyObject source &&
            ItemsControl.ContainerFromElement(DeliveryList, source) is ListBoxItem { DataContext: DeliveryOption option })
        {
            ShowDestination(option);
            DeliveryPopup.IsOpen = false;
            DeliveryButton.Focus();
        }
    }

    private void Delivery_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Down && DeliveryFilter.IsKeyboardFocusWithin && DeliveryList.HasItems)
        {
            DeliveryList.Focus();
            e.Handled = true;
        }
        else if (e.Key is Key.Enter or Key.Escape)
        {
            e.Handled = true;
            if (e.Key == Key.Enter)
            {
                if (DeliveryList.SelectedItem is not DeliveryOption option) return;
                ShowDestination(option);
            }
            DeliveryPopup.IsOpen = false;
            DeliveryButton.Focus();
        }
    }

    private void Frequency_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (IntervalOptions != null)
            IntervalOptions.Visibility = FrequencyBox.SelectedItem is ComboBoxItem { Tag: ScheduleFrequency.Interval }
                ? Visibility.Visible : Visibility.Collapsed;
    }

    private void Save_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrWhiteSpace(NameBox.Text))
        {
            ShowError("请填写任务名称。", NameBox);
            return;
        }
        if (DateBox.SelectedDate is not { } date || !TimeOnly.TryParseExact(TimeBox.Text.Trim(), ["H:mm", "HH:mm"],
                CultureInfo.InvariantCulture, DateTimeStyles.None, out var time))
        {
            ShowError("请填写执行日期和时间，例如 09:30。", TimeBox);
            return;
        }
        var prompt = PromptBox.Text.Trim();
        if (prompt.Length == 0)
        {
            ShowError("请说明到点后要生成的文档。", PromptBox);
            return;
        }
        var model = ModelBox.SelectedItem as ModelSettings;
        if (WebSearchBox.IsChecked == true && (StockBriefing.Matches(prompt) || WebPageReader.DeclinesBrowsing(prompt)))
        {
            ShowError("请取消联网搜索。指令已禁止联网或使用专用行情服务。", WebSearchBox);
            return;
        }
        if (model == null && !StockBriefing.Matches(prompt))
        {
            ShowError("请选择执行模型。可在模型中心添加连接。", ModelBox);
            return;
        }
        if (WebSearchBox.IsChecked == true && model != null)
        {
            try { _search = ToolBinding.For(_workspace.PlanTools(model, ChatTool.Search, _search).Steps[0].Service); }
            catch (AssistantException error) { ShowError(error.Message, WebSearchBox); return; }
        }
        var references = DocumentsBox.SelectedItems.OfType<LibraryDocument>().ToArray();
        if (references.Length > 0 && StockBriefing.Matches(prompt))
        {
            ShowError("行情播报只使用指令中的行情来源，请移除引用资料。", DocumentsBox);
            return;
        }
        var referenceIssue = TextAttachments.GetRequestLimitIssue(references.Length,
            prompt.Length + references.Sum(document => (long)document.Text.Length));
        if (referenceIssue != null)
        {
            ShowError(referenceIssue, DocumentsBox);
            return;
        }

        var frequency = FrequencyBox.SelectedItem is ComboBoxItem { Tag: ScheduleFrequency repeat } ? repeat : ScheduleFrequency.Once;
        var minutes = 5;
        if (frequency == ScheduleFrequency.Interval &&
            (!int.TryParse(IntervalBox.Text.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out minutes) || minutes <= 0))
        {
            ShowError("请填写正整数分钟数。", IntervalBox);
            return;
        }
        var workflow = WorkflowBox.SelectedItem is ComboBoxItem { Tag: WorkflowKind kind } ? kind : WorkflowKind.Document;
        var existing = _workspace.Automation.Jobs.FirstOrDefault(item => item.Id == _jobId);
        var job = new ScheduledJob
        {
            Id = _jobId,
            Name = NameBox.Text.Trim(),
            Prompt = prompt,
            WebSearch = WebSearchBox.IsChecked == true, SearchService = _search,
            ModelId = model?.Id ?? Guid.Empty,
            ProjectId = _projectId,
            DeliveryConversationId = _destination.Id,
            ModelSelection = model != null && ReferenceEquals(model, _selectedVariant) ? _selection : null,
            Workflow = workflow,
            Frequency = frequency,
            IntervalMinutes = minutes,
            FirstDate = DateOnly.FromDateTime(date),
            Time = time,
            DocumentIds = references.Select(document => document.Id).ToArray(),
            Enabled = EnabledBox.IsChecked == true
        };

        var sameTime = existing != null && existing.FirstDate == job.FirstDate && existing.Time == time &&
            existing.Frequency == frequency && existing.IntervalMinutes == minutes;
        var next = sameTime && existing!.NextRunAt is { } oldRun ? oldRun : ScheduleTime.NextAfter(job, DateTimeOffset.UtcNow);
        if (job.Enabled && next == null)
        {
            ShowError("请选择一个尚未过去的单次执行时间。", DateBox);
            return;
        }

        if (_workspace.Automation.SaveJob(job with { NextRunAt = next }))
            DialogResult = true;
        else
            ShowError(_workspace.Automation.Notice);
    }

    private void ShowError(string message, Control? field = null)
    {
        ErrorText.Text = message;
        field?.Focus();
    }
}
