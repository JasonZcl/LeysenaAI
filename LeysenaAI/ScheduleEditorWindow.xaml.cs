using System.Globalization;
using System.Windows;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class ScheduleEditorWindow : Window
{
    private readonly WorkspaceSession _workspace;
    private readonly Guid _jobId;

    internal ScheduleEditorWindow(WorkspaceSession workspace, ScheduledJob? job)
    {
        _workspace = workspace;
        _jobId = job?.Id ?? Guid.NewGuid();
        InitializeComponent();
        Title = job == null ? "新建定时任务" : "编辑定时任务";
        var initial = DateTime.Now.AddMinutes(5);
        NameBox.Text = job?.Name ?? "";
        DateBox.SelectedDate = job?.FirstDate.ToDateTime(TimeOnly.MinValue) ?? initial.Date;
        TimeBox.Text = (job?.Time ?? TimeOnly.FromDateTime(initial)).ToString("HH:mm", CultureInfo.InvariantCulture);
        FrequencyBox.SelectedIndex = (int)(job?.Frequency ?? ScheduleFrequency.Once);
        WorkflowBox.SelectedIndex = (int)(job?.Workflow ?? WorkflowKind.Document);
        PromptBox.Text = job?.Prompt ?? "";
        EnabledBox.IsChecked = job?.Enabled ?? true;

        ModelBox.ItemsSource = workspace.ConfiguredModels;
        ModelBox.SelectedItem = workspace.ConfiguredModels.FirstOrDefault(model => model.Id == (job?.ModelId ?? workspace.Settings.Id))
            ?? (job == null ? workspace.ConfiguredModels.FirstOrDefault(model => model.IsAvailable) : null);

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
        if (ModelBox.SelectedItem is not ModelSettings model)
        {
            ShowError("请选择执行模型。可在模型中心添加连接。", ModelBox);
            return;
        }
        if (string.IsNullOrWhiteSpace(PromptBox.Text))
        {
            ShowError("请说明到点后要生成的文档。", PromptBox);
            return;
        }
        if (DocumentsBox.SelectedItems.Count > TextAttachments.MaxCount)
        {
            ShowError($"每条计划最多引用 {TextAttachments.MaxCount} 份资料。", DocumentsBox);
            return;
        }

        var frequency = FrequencyBox.SelectedItem is ComboBoxItem { Tag: ScheduleFrequency repeat } ? repeat : ScheduleFrequency.Once;
        var workflow = WorkflowBox.SelectedItem is ComboBoxItem { Tag: WorkflowKind kind } ? kind : WorkflowKind.Document;
        var job = new ScheduledJob
        {
            Id = _jobId,
            Name = NameBox.Text.Trim(),
            Prompt = PromptBox.Text.Trim(),
            ModelId = model.Id,
            Workflow = workflow,
            Frequency = frequency,
            FirstDate = DateOnly.FromDateTime(date),
            Time = time,
            DocumentIds = DocumentsBox.SelectedItems.OfType<LibraryDocument>().Select(document => document.Id).ToArray(),
            Enabled = EnabledBox.IsChecked == true
        };

        var existing = _workspace.Automation.Jobs.FirstOrDefault(item => item.Id == _jobId);
        var sameTime = existing != null && existing.FirstDate == job.FirstDate && existing.Time == time && existing.Frequency == frequency;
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
