using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;

namespace LeysenaAI;

public partial class ScheduleEditorWindow
{
    private static readonly CultureInfo Chinese = CultureInfo.GetCultureInfo("zh-CN");
    private readonly DispatcherTimer _clock = new();
    private bool _ready;
    private bool _narrow;
    private DateTime _today;
    private ScheduleFrequency Frequency => FrequencyBox.SelectedValue is ScheduleFrequency value ? value : ScheduleFrequency.Once;

    private void InitializeTiming(ScheduledJob? job)
    {
        var start = DateTime.Now.AddMinutes(5);
        DateBox.ShowDate(job?.FirstDate.ToDateTime(TimeOnly.MinValue) ?? start.Date);
        DateInput.Text = DateBox.SelectedDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        TimeBox.Text = (job?.Time ?? TimeOnly.FromDateTime(start)).ToString("HH:mm", CultureInfo.InvariantCulture);
        IntervalBox.Text = (job?.IntervalMinutes ?? 5).ToString(CultureInfo.InvariantCulture);
        FrequencyBox.SelectedValue = job?.Frequency ?? ScheduleFrequency.Once;

        DateBox.DateChosen += (_, _) =>
        {
            DateInput.Text = DateBox.SelectedDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            RefreshPlan();
        };
        DateInput.TextChanged += (_, _) =>
        {
            if (TryDate(out var date)) DateBox.ShowDate(date);
            RefreshPlan();
        };
        TimeBox.TimeChanged += (_, _) => RefreshPlan();
        SelectOnEntry(DateInput);
        SelectOnEntry(TimeBox.Input);
        IntervalBox.TextChanged += (_, _) => RefreshPlan();
        EnabledBox.Checked += (_, _) => RefreshPlan();
        EnabledBox.Unchecked += (_, _) => RefreshPlan();
        ModelBox.SelectionChanged += (_, _) => ClearError();
        WebSearchBox.Checked += (_, _) => ClearError();
        WebSearchBox.Unchecked += (_, _) => ClearError();
        _ready = true;
        RefreshPlan();

        // Re-evaluate at the next minute, even when the editor has been idle.
        _clock.Tick += (_, _) => RefreshPlan(clearError: false);
        Loaded += (_, _) => { RefreshPlan(); _clock.Start(); };
        Closed += (_, _) => _clock.Stop();
        Width = Math.Max(MinWidth, Math.Min(Width, SystemParameters.WorkArea.Width - 32));
        Height = Math.Max(MinHeight, Math.Min(Height, SystemParameters.WorkArea.Height - 32));
    }

    private static void SelectOnEntry(TextBox field)
    {
        field.GotKeyboardFocus += (_, _) => field.SelectAll();
        field.PreviewMouseLeftButtonDown += (_, e) =>
        {
            if (field.IsKeyboardFocusWithin) return;
            field.Focus();
            e.Handled = true;
        };
    }

    private void FormBody_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        var narrow = e.NewSize.Width < 758;
        if (narrow == _narrow) return;
        _narrow = narrow;
        ScheduleColumn.Width = new GridLength(narrow ? 0 : 375);
        Grid.SetColumn(TimingPane, narrow ? 0 : 1);
        Grid.SetRow(TimingPane, narrow ? 1 : 0);
        TimingPane.BorderThickness = narrow ? new Thickness(0, 1, 0, 0) : new Thickness(1, 0, 0, 0);
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Close();

    private void Editor_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter || Keyboard.Modifiers != ModifierKeys.Control || TimeBox.IsPickerOpen ||
            DeliveryPopup.IsOpen || References.IsOpen || WorkflowBox.IsDropDownOpen || ModelBox.IsDropDownOpen) return;
        e.Handled = true;
        Save_Click(sender, e);
    }

    private void Frequency_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (!_ready) return;
        if (FrequencyBox.SelectedItem == null && e.RemovedItems.Count != 0)
        {
            FrequencyBox.SelectedItem = e.RemovedItems[0];
            return;
        }
        RefreshPlan();
    }

    private void Minutes_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { Tag: string value }) IntervalBox.Text = value;
    }

    private bool TryDate(out DateTime date) => DateTime.TryParseExact(DateInput.Text.Trim(),
        ["yyyy-M-d", "yyyy/M/d", "yyyyMMdd"], CultureInfo.InvariantCulture, DateTimeStyles.None, out date);

    private void DateInput_LostFocus(object sender, KeyboardFocusChangedEventArgs e)
    {
        if (TryDate(out var day)) DateInput.Text = day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
    }

    private void DateInput_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key is not (Key.Enter or Key.Down or Key.F4)) return;
        e.Handled = true;
        LocateDate_Click(sender, e);
    }

    private void LocateDate_Click(object sender, RoutedEventArgs e)
    {
        DateBox.ShowDate(DateBox.SelectedDate);
        DateBox.FocusCurrent();
    }

    private void RefreshPlan(bool clearError = true)
    {
        if (clearError) ClearError();
        var now = DateTime.Now;
        _clock.Interval = TimeSpan.FromMilliseconds(60100 - now.Second * 1000 - now.Millisecond);
        if (_today != now.Date)
        {
            _today = now.Date;
            DateBox.RefreshToday();
        }
        var once = Frequency == ScheduleFrequency.Once;
        var interval = Frequency == ScheduleFrequency.Interval;
        DateBox.SetMinimum(once && EnabledBox.IsChecked == true ? _today : null);
        IntervalOptions.Visibility = interval ? Visibility.Visible : Visibility.Collapsed;
        if (interval)
        {
            foreach (var preset in QuickMinutes.Children.OfType<Button>())
            {
                if (Equals(preset.Tag, IntervalBox.Text.Trim()))
                {
                    preset.SetResourceReference(BackgroundProperty, "AccentLightBrush");
                    preset.SetResourceReference(ForegroundProperty, "AccentBrush");
                }
                else
                {
                    preset.ClearValue(BackgroundProperty);
                    preset.ClearValue(ForegroundProperty);
                }
            }
        }
        DateFields.Margin = interval ? new Thickness(0, 10, 0, 11) : new Thickness(0, 19, 0, 15);
        DateLabel.Text = once ? "执行日期" : "起始日期";
        TimeLabel.Text = interval ? "起始时间" : "执行时间";
        WeekLabel.Text = TryDate(out var day) ? day.ToString("ddd", Chinese) : "";
        NextCaption.Text = "下次运行 · 本地时间";
        var valid = TryPlan(out var plan, out var issue, out _);
        NextText.SetResourceReference(ForegroundProperty, valid ? "TextBrush" : "ErrorBrush");
        if (!valid)
        {
            NextCaption.Text = "请检查执行计划";
            NextText.Text = issue;
            return;
        }
        if (!plan.Enabled || plan.NextRunAt == null)
        {
            NextCaption.Text = "自动运行已关闭";
            NextText.Text = "保存后不会自动执行";
            return;
        }

        var next = plan.NextRunAt.Value.ToLocalTime();
        var label = next.Date == _today ? "今天" : next.Date == _today.AddDays(1) ? "明天" :
            next.ToString(next.Year == _today.Year ? "M月d日" : "yyyy年M月d日", Chinese);
        if (next < DateTimeOffset.Now) NextCaption.Text = "已到计划时间 · 等待执行";
        NextText.Text = $"{label}（{next.ToString("ddd", Chinese)}） {next:HH:mm}";
        if (!once) NextText.Text += "  ·  " + (interval ? plan.RepeatLabel :
            Frequency == ScheduleFrequency.Weekly ? "每" + WeekLabel.Text :
            Frequency == ScheduleFrequency.Weekdays ? "周一至周五" : "每天");
    }

    // The footer and Save use the same rule, including the stored anchor for
    // existing jobs and the first future occurrence after a deliberate pause.
    private bool TryPlan(out ScheduledJob plan, out string issue, out Control? field)
    {
        plan = new ScheduledJob { Id = _jobId, Frequency = Frequency, Enabled = EnabledBox.IsChecked == true };
        field = DateInput;
        issue = $"请输入有效日期，例如 {_today:yyyy-MM-dd}。";
        if (!TryDate(out var day)) return false;
        field = TimeBox;
        issue = "请输入 00:00 至 23:59 之间的时间。";
        if (!TimeBox.TryGetTime(out var time)) return false;
        var minutes = 5;
        field = IntervalBox;
        issue = "间隔分钟数必须是正整数。";
        if (Frequency == ScheduleFrequency.Interval &&
            (!int.TryParse(IntervalBox.Text.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out minutes) || minutes <= 0))
            return false;

        plan = plan with { FirstDate = DateOnly.FromDateTime(day), Time = time, IntervalMinutes = minutes };
        var current = _workspace.Automation.Jobs.FirstOrDefault(job => job.Id == _jobId);
        var same = current != null && current.FirstDate == plan.FirstDate && current.Time == time &&
            current.Frequency == plan.Frequency && current.IntervalMinutes == minutes;
        var now = DateTimeOffset.UtcNow;
        field = day == _today ? TimeBox : DateInput;
        issue = "请选择尚未过去的日期和时间。";
        try
        {
            var next = same && current!.NextRunAt is { } stored && (current.Enabled || !plan.Enabled || stored > now)
                ? stored : ScheduleTime.NextAfter(plan, now);
            if (plan.Enabled && next == null) return false;
            plan = plan with { NextRunAt = next };
        }
        catch (ArgumentOutOfRangeException)
        {
            issue = "此日期超出可安排的时间范围。";
            return false;
        }
        issue = "";
        field = null;
        return true;
    }
}
