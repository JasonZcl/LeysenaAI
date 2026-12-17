using System.IO;
using System.Windows;
using System.Windows.Controls;
using LeysenaAI;

internal static partial class Checks
{
    private static void ScheduleStatusChecks(string root)
    {
        var now = new DateTime(2026, 12, 17, 7, 0, 0);
        foreach (var (input, expected) in new[]
        {
            ("每天中午一点提醒我", new TimeOnly(13, 0)),
            ("每天中午十二点半提醒我", new TimeOnly(12, 30)),
            ("每天早上八点零五分提醒我", new TimeOnly(8, 5)),
            ("每天凌晨零点零三分提醒我", new TimeOnly(0, 3)),
            ("每天下午三点十五分提醒我", new TimeOnly(15, 15)),
            ("每周一下午三点提醒我", new TimeOnly(15, 0)),
            ("每周一到五下午三点半提醒我", new TimeOnly(15, 30)),
            ("每周二九点提醒我", new TimeOnly(9, 0)),
            ("每周五09:05提醒我", new TimeOnly(9, 5)),
            ("每天八点半提醒我", new TimeOnly(8, 30)),
            ("每天 08:05 提醒我", new TimeOnly(8, 5))
        })
            Verify(ScheduleRequest.Parse(input, null, now, out _)?.Time == expected, "Chinese schedule time: " + input);

        const string tomorrow = "明晚八点提醒我";
        Verify(ScheduleRequest.IsCreationRequest(tomorrow) &&
            ScheduleRequest.Parse(tomorrow, null, now, out _) is { Frequency: ScheduleFrequency.Once } evening &&
            evening.FirstDate == DateOnly.FromDateTime(now.AddDays(1)) && evening.Time == new TimeOnly(20, 0),
            "tomorrow evening resolves to the following day in the afternoon");

        var active = new ScheduledJob { Name = "晨报", Prompt = "汇总消息", NextRunAt = DateTimeOffset.UtcNow.AddDays(1) };
        var paused = active with { Id = Guid.NewGuid(), Name = "周报", Enabled = false };
        var finished = paused with { Id = Guid.NewGuid(), Name = "已归档", NextRunAt = null };
        Verify(active.StatusLabel == "已启用" && paused.StatusLabel == "已暂停" && finished.StatusLabel == "已结束",
            "scheduled job labels match lifecycle states");
        var pending = active with { NextRunAt = null };
        Verify(pending.Status == ScheduleStatus.Enabled && pending.NextLabel == "等待设置下次运行时间",
            "an enabled task awaiting its first time is not finished");

        var store = new WorkspaceStore(Path.Combine(root, "schedule-status"));
        store.SaveAutomation(new AutomationData([active, paused, finished], []));
        using var session = new WorkspaceSession(store);
        var page = new SchedulePage { DataContext = session };
        static void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));

        Verify(page.JobList.Items.Count == 3 && page.EnabledPlans.Content.Equals("已启用 (1)") &&
            page.PausedPlans.Content.Equals("已暂停 (1)") && page.FinishedPlans.Content.Equals("已结束 (1)"),
            "schedule card counts agree with labels");
        Click(page.PausedPlans);
        page.SearchBox.Text = "晨报";
        Verify(page.JobList.Items.Count == 0, "plan search respects the status filter");
        page.SearchBox.Text = "周报";
        Verify(page.JobList.Items.Count == 1, "search matches a paused job");
        page.SearchBox.Clear();
        Click(page.ManageBatch);
        Click(page.SelectVisible);
        Verify(page.EnableSelected.IsEnabled && !page.PauseSelected.IsEnabled, "batch resume applies to paused jobs");
        Click(page.FinishedPlans);
        Click(page.SelectVisible);
        Verify(page.JobList.Items.Count == 1 && !page.EnableSelected.IsEnabled && !page.PauseSelected.IsEnabled,
            "finished jobs cannot be resumed or paused");
        session.Automation.SetEnabled(new HashSet<Guid> { paused.Id, finished.Id }, true);
        Verify(session.Automation.Jobs.Single(job => job.Id == paused.Id).Enabled &&
            !session.Automation.Jobs.Single(job => job.Id == finished.Id).Enabled,
            "batch action accepts exactly the jobs enabled by the UI");
        page.DataContext = null;
        Console.WriteLine("Verified schedule status labels, counts, filters, search and batch actions.");
    }
}
