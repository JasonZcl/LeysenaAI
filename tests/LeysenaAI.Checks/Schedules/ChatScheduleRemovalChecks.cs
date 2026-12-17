using System.IO;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using LeysenaAI;

internal static partial class Checks
{
    private static async Task RunningScheduleRemovalChecks(string root)
    {
        using var store = new WorkspaceStore(Path.Combine(root, "remove-running-schedule"));
        var active = new ScheduledJob { Name = "执行中", Prompt = "生成日报" };
        var idle = new ScheduledJob { Name = "未执行", Prompt = "汇总周报" };
        store.SaveAutomation(new AutomationData([active, idle], []));
        var completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var automation = new ScheduledTasks(store, async (_, run, _) =>
        {
            await completion.Task;
            return run with { State = ReplyState.Complete };
        }, run => run, job => job);

        var pending = automation.RunNowAsync(active);
        try
        {
            Verify(automation.IsExecuting && !automation.RemoveJobs(new HashSet<Guid> { active.Id, idle.Id }) &&
                automation.Notice.Contains("正在运行") && store.LoadAutomation().Jobs.Count == 2,
                "removing a selection containing a running job must not delete all or part of the selection");
            Verify(automation.RemoveJobs(new HashSet<Guid> { idle.Id }) && automation.Jobs.Single().Id == active.Id,
                "unrelated tasks can still be removed during a run");
        }
        finally
        {
            completion.SetResult();
            await pending;
        }
        Verify(automation.RemoveJobs(new HashSet<Guid> { active.Id }) && store.LoadAutomation().Runs.Single().State == ReplyState.Complete,
            "a completed run permits deletion while retaining the recorded result");
    }

    private static async Task ChatScheduleRemovalChecks(string root)
    {
        await RunningScheduleRemovalChecks(root);
        await TaskCenterScheduleChecks(root);
        var folder = Path.Combine(root, "chat-schedule-removal");
        var original = new Conversation { Title = "之前的股票播报" };
        var destination = new Conversation
        {
            Title = "投资观察",
            Messages = [new ChatMessage { IsUser = true, Text = "我想在这里接收股票播报。" }]
        };
        var job = new ScheduledJob
        {
            Name = "股票", Prompt = "交易日 行情 播报 https://qt.gtimg.cn/q=invalid",
            Frequency = ScheduleFrequency.Interval, IntervalMinutes = 5,
            NextRunAt = DateTimeOffset.UtcNow.AddDays(3), DeliveryConversationId = original.Id
        };
        var other = job with { Name = "收盘摘要", Id = Guid.NewGuid(), DeliveryConversationId = null, Enabled = false };
        var previousRun = new ScheduledRun(Guid.NewGuid(), job.Id, job.Name, DateTimeOffset.UtcNow.AddHours(-2),
            false, ReplyState.Complete, "", original.Id);
        original.Messages.Add(new ChatMessage { ScheduledJobId = job.Id, Text = "已保存定时任务「股票」。" });
        original.Messages.Add(new ChatMessage
        {
            ScheduledRunId = previousRun.Id, IsScheduleNote = true, ModelLabel = "定时播报",
            Text = "本次播报已完成。"
        });
        using (var store = new WorkspaceStore(folder))
        {
            store.Save(original);
            store.Save(destination);
            store.SaveAppearance(Appearance.Dark);
            store.SaveAutomation(new AutomationData([job, other], [previousRun]));
        }

        static IEnumerable<Button> Buttons(DependencyObject parent)
        {
            for (var index = 0; index < VisualTreeHelper.GetChildrenCount(parent); index++)
            {
                var child = VisualTreeHelper.GetChild(parent, index);
                if (child is Button { IsVisible: true } button) yield return button;
                foreach (var nested in Buttons(child)) yield return nested;
            }
        }
        static IEnumerable<Button> Actions(MainWindow window, string label)
        {
            window.UpdateLayout();
            return Buttons(window.MessageList).Where(b => Equals(b.Content, label) || AutomationProperties.GetName(b) == label);
        }
        static void Click(MainWindow window, string label)
        {
            var matches = Actions(window, label).ToArray();
            Verify(matches.Length == 1 && matches[0].IsEnabled, "one active in-chat action: " + label);
            matches[0].RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        }
        void CheckHistory(ScheduledTasks automation)
        {
            Verify(automation.Jobs.Count == 1 && automation.Jobs.Single() is { Enabled: false, DeliveryConversationId: null } remaining &&
                remaining.Id == other.Id && remaining.NextRunAt == other.NextRunAt, "deleting one job leaves the other schedule intact");
            Verify(automation.Runs.Single() == previousRun, "removing a plan preserves the original run and conversation link");
        }

        var window = Open(folder);
        try
        {
            var session = (WorkspaceSession)window.DataContext;
            var automation = session.Automation;
            var oldChat = session.History.Single(c => c.Id == original.Id);
            var newChat = session.History.Single(c => c.Id == destination.Id);
            Verify(automation.JobIdsFor(oldChat).Contains(job.Id), "initial chat owns the fixture job");
            session.OpenConversation(oldChat);
            oldChat.Draft = "查看我的定时任务";
            Verify(session.TryScheduleFromChat(), "show original destination before rebinding");
            var previousOffer = oldChat.Messages.Last();
            var oldChoice = previousOffer.ScheduleChoices!.Single(choice => choice.JobId == job.Id);
            session.OpenConversation(newChat);
            newChat.Draft = "把定时任务「股票」绑定到当前会话";
            Verify(session.TryScheduleFromChat() && automation.Jobs.Single(j => j.Id == job.Id).DeliveryConversationId == newChat.Id &&
                automation.JobIdsFor(newChat).SetEquals([job.Id]) && !automation.JobIdsFor(oldChat).Contains(job.Id),
                "rebinding transfers management despite an earlier confirmation and a historical run");

            session.OpenConversation(oldChat);
            await Dispatcher.Yield(DispatcherPriority.Loaded);
            Verify(previousOffer.ScheduleChoicesExpired && !window.ChatRunsButton.IsVisible &&
                !Actions(window, "删除任务").Any() && !Actions(window, "编辑计划").Any() &&
                oldChat.Messages.Any(m => m.ScheduledRunId == previousRun.Id), "old chat keeps its report without live management actions");
            Capture((FrameworkElement)window.Content, Path.Combine(root, "chat-unbound.png"));
            session.ChooseDelivery(oldChoice);
            oldChat.Draft = "删除这个定时任务";
            Verify(session.TryScheduleFromChat() && oldChat.Messages.Last().Text.Contains("没有绑定") &&
                automation.JobIdsFor(newChat).Contains(job.Id), "stale picker and deletion text cannot take back the task");

            session.OpenConversation(newChat);
            await Dispatcher.Yield(DispatcherPriority.Loaded);
            Click(window, "运行记录");
            window.UpdateLayout();
            var panel = Buttons(window.ChatRunPlans).ToArray();
            Verify(panel.Any(b => Equals(b.Content, "立即运行")) && panel.Any(b => Equals(b.Content, "暂停计划")),
                "the bound chat still supports running and pausing from the run panel");
            panel.Single(b => Equals(b.Content, "删除任务")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            window.UpdateLayout();
            Verify(Buttons(window.ChatRunPlans).Any(b => Equals(b.Content, "确认删除")), "panel also supports inline removal");
            window.ChatRunsButton.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Verify(!session.ChatPlans.Single().Confirming, "closing the run panel cancels an unconfirmed removal");
            Click(window, "删除任务");
            await Dispatcher.Yield(DispatcherPriority.Loaded);
            Verify(Actions(window, "确认删除").Any() && automation.Jobs.Count == 2, "deletion requires a separate inline confirmation");
            Capture((FrameworkElement)window.Content, Path.Combine(root, "chat-delete-confirm.png"));
            Click(window, "取消");
            Verify(!Actions(window, "确认删除").Any() && automation.Jobs.Count == 2 && automation.JobIdsFor(newChat).Contains(job.Id),
                "canceling the inline removal preserves the plan and binding");
            Click(window, "删除任务");
            using (File.Open(Path.Combine(folder, "schedules.json"), FileMode.Open, FileAccess.Read, FileShare.None))
            {
                Click(window, "确认删除");
                Verify(automation.JobIdsFor(newChat).Contains(job.Id) && session.Notice.Contains("无法保存") &&
                    Actions(window, "确认删除").Any(), "failed persistence cannot remove a task or announce success");
            }
            Click(window, "确认删除");
            await Dispatcher.Yield(DispatcherPriority.Loaded);
            CheckHistory(automation);
            Verify(!automation.JobIdsFor(oldChat).Contains(job.Id) && !automation.JobIdsFor(newChat).Contains(job.Id) &&
                !Actions(window, "删除任务").Any() && !Actions(window, "编辑计划").Any(), "a deleted task no longer supplies chat controls");
        }
        finally { window.Close(); }

        var reopened = Open(folder);
        try
        {
            var session = (WorkspaceSession)reopened.DataContext;
            CheckHistory(session.Automation);
            Verify(session.History.Count == 2 && session.History.All(chat => !session.Automation.JobIdsFor(chat).Contains(job.Id)) &&
                session.History.Single(c => c.Id == original.Id).Messages.Any(m => m.ScheduledRunId == previousRun.Id),
                "restart cannot resurrect the deleted job from historical messages or run IDs");
        }
        finally { reopened.Close(); }

        var multiFolder = Path.Combine(root, "multi-chat-removal");
        using (var store = new WorkspaceStore(multiFolder))
        {
            store.Save(original);
            store.Save(destination);
            store.SaveAutomation(new AutomationData([job, other], [previousRun]));
        }
        var multi = Open(multiFolder);
        try
        {
            var session = (WorkspaceSession)multi.DataContext;
            var automation = session.Automation;
            var target = session.History.Single(chat => chat.Id == destination.Id);
            session.OpenConversation(target);
            void Say(string input)
            {
                target.Draft = input;
                Verify(session.TryScheduleFromChat(), "handled locally: " + input);
            }
            Say("把所有定时任务绑定到当前会话");
            Verify(Actions(multi, "删除任务").Count() == 2 && session.ChatPlans.Count == 2, "batch binding exposes per-job removal");
            Say("删除这个定时任务");
            Verify(target.Messages.Last().ScheduleCards.Count == 2 && !Actions(multi, "确认删除").Any(),
                "ambiguous request does not preselect a task");
            Say("删除定时任务「股票」");
            var stale = target.Messages.Last().ScheduleCards.Single();
            Verify(stale.Confirming && automation.Jobs.Count == 2, "typed deletion requests an inline confirmation");
            Verify(automation.BindDelivery(new HashSet<Guid> { job.Id }, original.Id), "transfer during confirmation");
            session.ConfirmScheduleRemoval(stale);
            Verify(!stale.Confirming && automation.Jobs.Count == 2 && session.ChatPlans.Single().Job.Id == other.Id,
                "obsolete confirmation cannot remove a transferred task");
            Say("删除收盘摘要定时任务");
            Say("取消删除");
            Verify(automation.Jobs.Count == 2, "text cancellation keeps both tasks");
            Say("删除收盘摘要定时任务");
            Say("确认删除");
            Verify(automation.Jobs.Single().Id == job.Id && automation.JobIdsFor(target).Count == 0 &&
                automation.Runs.Single() == previousRun, "typed confirmation only deletes the selected chat job");
        }
        finally { multi.Close(); }
        Console.WriteLine("Verified exclusive chat ownership, inline deletion, cancellation, retained history and restart.");
    }
}
