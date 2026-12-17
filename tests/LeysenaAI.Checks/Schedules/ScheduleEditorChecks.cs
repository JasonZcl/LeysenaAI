using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using LeysenaAI;

internal static partial class Checks
{
    private static async Task ScheduleEditorChecks(string root)
    {
        var app = (App)Application.Current;
        ScheduleTimeFieldChecks();
        using var session = new WorkspaceSession(new WorkspaceStore(Path.Combine(root, "schedule-editor")));
        session.SaveModel(new ModelSettings { Provider = ModelProvider.Compatible, PresetId = "custom",
            BaseUrl = "https://models.example/v1", Model = "gpt-6.2-sol", ApiKey = "schedule-fixture" }, true);
        var doc = new LibraryDocument(Guid.NewGuid(), "采购流程说明.docx", "资料内容", DateTimeOffset.Now);
        session.Library.Documents.Add(doc);

        ScheduleEditorWindow Open(ScheduledJob? job = null) => new(session, job)
        {
            ShowActivated = false, ShowInTaskbar = false, WindowStartupLocation = WindowStartupLocation.Manual,
            Left = -12000, Top = -12000
        };
        static void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        static async Task Layout(ScheduleEditorWindow window, string name)
        {
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            window.UpdateLayout();
            if (Environment.GetEnvironmentVariable("LEYSENAAI_TASK_PREVIEW") is { } output)
                Capture((FrameworkElement)window.Content, Path.Combine(output, "schedule-" + name + ".png"));
        }

        var editor = Open();
        try
        {
            app.ApplyAppearance(Appearance.Standard);
            editor.Show();
            await Layout(editor, "create");
            var calendar = editor.DateBox;
            Verify(calendar.Days.Children.Count == 42 && editor.FrequencyBox.SelectedValue is ScheduleFrequency.Once &&
                editor.DateInput.ActualWidth >= 100 && calendar.ActualWidth >= 300 && editor.SaveButton.IsVisible,
                "calendar, date, time and Save are visible");
            var today = DateTime.Today;
            Click(calendar.Tomorrow);
            Verify(calendar.SelectedDate == today.AddDays(1) && editor.NextText.Text.StartsWith("明天"), "tomorrow shortcut");
            Click(calendar.NextMonday);
            Verify(calendar.SelectedDate.DayOfWeek == DayOfWeek.Monday && calendar.SelectedDate > today &&
                calendar.SelectedDate <= today.AddDays(7), "Monday shortcut");
            var chosen = calendar.SelectedDate;
            Click(calendar.Next);
            Verify(calendar.SelectedDate == chosen, "browsing months does not reschedule the task");
            Click(calendar.Period);
            Click(calendar.Next);
            await Layout(editor, "months");
            Click((Button)calendar.Months.Children[1]);
            Verify(calendar.DayView.IsVisible && calendar.SelectedDate == chosen, "year and month selector returns to day grid");
            Click(calendar.Today);
            editor.TimeBox.Text = "00:00";
            Verify(editor.NextCaption.Text.Contains("检查"), "an elapsed one-time execution reports the problem");
            editor.NameBox.Text = "每周采购简报";
            editor.PromptBox.Text = "汇总本周的采购进展，列出需要跟进的供应商和下周计划。";
            var year = today.Year + 1;
            while (!DateTime.IsLeapYear(year)) year++;
            editor.DateInput.Text = $"{year - 1}-02-29";
            Click(editor.SaveButton);
            Verify(editor.ErrorText.IsVisible && session.Automation.Jobs.Count == 0, "a nonexistent date cannot be saved");
            editor.FrequencyBox.SelectedValue = ScheduleFrequency.Weekly;
            editor.DateInput.Text = $"{year}-02-28";
            var leap = calendar.Days.Children.OfType<Button>().Single(b => Equals(b.CommandParameter, new DateTime(year, 2, 29)));
            Click(leap);
            Verify(editor.DateInput.Text == $"{year}-02-29" && editor.WeekLabel.Text.StartsWith("周"), "leap day is selectable");
            editor.DateInput.Text = $"{year}1231";
            Click(calendar.Next);
            Verify(calendar.MonthLabel.Text.Contains((year + 1).ToString()), "month browsing crosses to the next year");
            var saturday = today.AddDays(7 + (6 - (int)today.DayOfWeek));
            editor.DateInput.Text = saturday.ToString("yyyy-MM-dd");
            editor.TimeBox.Text = "09:30";
            editor.FrequencyBox.SelectedValue = ScheduleFrequency.Weekdays;
            Verify(editor.NextText.Text.Contains("周一") && editor.NextText.Text.Contains("09:30") &&
                calendar.SelectedDate.DayOfWeek == DayOfWeek.Saturday, "weekends move the actual run to Monday");
            editor.FrequencyBox.SelectedValue = ScheduleFrequency.Weekly;
            Click(calendar.NextMonday);
            editor.WorkflowBox.SelectedIndex = (int)WorkflowKind.Word;
            Click(editor.ReferenceButton);
            await Dispatcher.Yield(DispatcherPriority.Loaded);
            Verify(editor.References.IsOpen && editor.DocumentsBox.ActualWidth > 150 && editor.DocumentsBox.Items.Count == 1,
                "attached reference picker contains the library and has a usable width");
            editor.DocumentsBox.SelectedItems.Add(doc);
            Click(editor.ReferencesDone);
            await Layout(editor, "weekly");
            Verify(editor.NextText.Text.Contains("每周一") && editor.ReferenceLabel.Text.Contains('1'), "weekly label and references");
            editor.FrequencyBox.SelectedValue = ScheduleFrequency.Interval;
            editor.IntervalBox.Text = "0";
            Verify(editor.NextText.Text.Contains("正整数"), "interval validation");
            Click((Button)editor.QuickMinutes.Children[1]);
            app.ApplyAppearance(Appearance.Dark);
            await Layout(editor, "interval-dark");
            Verify(editor.NextText.Text.Contains("15 分钟") && editor.IntervalOptions.IsVisible && editor.IntervalBox.Text == "15",
                "interval selection");
            editor.FrequencyBox.SelectedValue = ScheduleFrequency.Daily;
            editor.DateInput.Text = today.AddMonths(-1).ToString("yyyy-MM-dd");
            editor.TimeBox.Text = "00:00";
            Verify(editor.NextText.Text.StartsWith("明天") && editor.DateBox.SelectedDate == today.AddMonths(-1),
                "a recurring plan keeps its historical start date but advances an elapsed time");
            editor.EnabledBox.IsChecked = false;
            Verify(editor.NextText.Text.Contains("不会自动执行"), "paused state does not promise a scheduled run");
            editor.Width = 584;
            editor.Height = 525;
            await Layout(editor, "small");
            editor.FormScroll.ScrollToEnd();
            await Layout(editor, "small-calendar");
            Verify(Grid.GetRow(editor.TimingPane) == 1 && editor.FormScroll.ScrollableHeight > 0 && editor.SaveButton.IsVisible,
                "small screens stack the form and retain a fixed save action");
        }
        finally
        {
            editor.Close();
            app.ApplyAppearance(Appearance.Standard);
        }

        var dialog = Open();
        var monday = DateTime.Today.AddDays(7 - ((int)DateTime.Today.DayOfWeek + 6) % 7);
        dialog.ContentRendered += (_, _) =>
        {
            try
            {
                dialog.NameBox.Text = "每周采购简报";
                dialog.PromptBox.Text = "输出供应商采购情况";
                dialog.TimeBox.Text = "09:30";
                dialog.FrequencyBox.SelectedValue = ScheduleFrequency.Weekly;
                Click(dialog.DateBox.NextMonday);
                dialog.DocumentsBox.SelectedItems.Add(doc);
                Click(dialog.SaveButton);
            }
            finally { if (dialog.IsVisible) dialog.Close(); }
        };
        Verify(dialog.ShowDialog() == true, "save the schedule from the actual dialog " + dialog.ErrorText.Text);
        var saved = session.Automation.Jobs.Single();
        Verify(saved.Frequency == ScheduleFrequency.Weekly && saved.Time == new TimeOnly(9, 30) &&
            saved.FirstDate == DateOnly.FromDateTime(monday) && saved.DocumentIds.SequenceEqual([doc.Id]) &&
            saved.NextRunAt?.LocalDateTime == monday.AddHours(9).AddMinutes(30), "saved execution matches the weekly preview");
        var edit = Open(saved);
        try
        {
            edit.Show();
            await Layout(edit, "edit");
            Verify(edit.DateBox.SelectedDate == monday && edit.FrequencyBox.SelectedValue is ScheduleFrequency.Weekly &&
                edit.TimeBox.Text == "09:30" && edit.DocumentsBox.SelectedItems.Count == 1, "editing restores calendar, time and references");
        }
        finally { edit.Close(); }
        Console.WriteLine("Verified schedule editor shortcuts, date navigation, leap days, actual recurrence, persistence, themes and small windows.");
    }
}
