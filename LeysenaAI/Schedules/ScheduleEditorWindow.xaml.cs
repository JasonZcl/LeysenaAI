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
            ? $"服务地址  {selected.BaseUrl}" : ModelBox.HasItems ? "请重新选择执行模型，确认任务的接收地址。" : "请先在模型中心配置执行模型。";
        if (_missingProject)
        {
            ExecutionHint.Text = "原项目无法读取，保存后将解除项目关联。" + ExecutionHint.Text;
            ExecutionHint.TextWrapping = TextWrapping.Wrap;
        }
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
        SaveButton.Content = job == null ? "创建任务" : "保存修改";
        NameBox.Text = job?.Name ?? "";
        WorkflowBox.SelectedItem = WorkflowBox.Items.OfType<ComboBoxItem>().FirstOrDefault(option =>
            Equals(option.Tag, job?.Workflow ?? WorkflowKind.Document));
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

        if (workspace.Library.Documents.Count == 0) NoReferences.Visibility = Visibility.Visible;
        if (job != null && DocumentsBox.SelectedItems.Count != job.DocumentIds.Count)
            DocumentsHint.Text = "有引用资料已移除，可为计划选择新的资料。";
        DocumentsBox.SelectionChanged += (_, _) => { UpdateReferences(); UpdateSearch(); };
        UpdateReferences();
        UpdateSearch();
        InitializeTiming(job);
        Loaded += (_, _) => NameBox.Focus();
        NameBox.TextChanged += (_, _) => ClearError();
        PromptBox.TextChanged += (_, _) => ClearError();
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

    private void UpdateReferences()
    {
        ClearError();
        var names = DocumentsBox.SelectedItems.OfType<LibraryDocument>().Select(d => d.Name).ToList();
        ReferenceLabel.Text = names.Count == 0 ? "引用资料" : $"已引用 {names.Count} 份资料";
        ReferenceButton.ToolTip = names.Count == 0 ? "从资料库选择最多 4 份文档" : string.Join(Environment.NewLine, names);
        ReferenceButton.SetResourceReference(ForegroundProperty, names.Count > TextAttachments.MaxCount
            ? "ErrorBrush" : names.Count > 0 ? "AccentBrush" : "MutedBrush");
    }

    private void References_Click(object sender, RoutedEventArgs e) => References.IsOpen = true;
    private void References_Opened(object sender, EventArgs e)
    {
        ReferenceButton.IsHitTestVisible = false;
        if (DocumentsBox.HasItems) DocumentsBox.Focus();
        else ReferencesDone.Focus();
    }
    private void References_Closed(object sender, EventArgs e) => ReferenceButton.IsHitTestVisible = true;
    private void ReferencesDone_Click(object sender, RoutedEventArgs e)
    {
        References.IsOpen = false;
        ReferenceButton.Focus();
    }
    private void References_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key is not (Key.Enter or Key.Escape)) return;
        e.Handled = true;
        ReferencesDone_Click(sender, e);
    }

    private void Save_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrWhiteSpace(NameBox.Text))
        {
            ShowError("请填写任务名称。", NameBox);
            return;
        }
        if (!TryPlan(out var plan, out var issue, out var field))
        {
            ShowError(issue, field);
            return;
        }
        var prompt = PromptBox.Text.Trim();
        if (prompt.Length == 0)
        {
            ShowError("请填写任务指令。", PromptBox);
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

        var workflow = WorkflowBox.SelectedItem is ComboBoxItem { Tag: WorkflowKind kind } ? kind : WorkflowKind.Document;
        var job = plan with
        {
            Name = NameBox.Text.Trim(),
            Prompt = prompt,
            WebSearch = WebSearchBox.IsChecked == true, SearchService = _search,
            ModelId = model?.Id ?? Guid.Empty,
            ProjectId = _projectId,
            DeliveryConversationId = _destination.Id,
            ModelSelection = model != null && ReferenceEquals(model, _selectedVariant) ? _selection : null,
            Workflow = workflow,
            DocumentIds = references.Select(document => document.Id).ToArray()
        };

        if (_workspace.Automation.SaveJob(job))
            DialogResult = true;
        else
            ShowError(_workspace.Automation.Notice);
    }

    private void ShowError(string message, Control? field = null)
    {
        ErrorText.Text = message;
        ErrorText.Visibility = Visibility.Visible;
        NextPanel.Visibility = Visibility.Collapsed;
        if (field == DocumentsBox) References.IsOpen = true;
        field?.BringIntoView();
        field?.Focus();
    }

    private void ClearError()
    {
        ErrorText.Text = "";
        ErrorText.Visibility = Visibility.Collapsed;
        NextPanel.Visibility = Visibility.Visible;
    }
}
