using System.Collections.Concurrent;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using LeysenaAI;

internal static partial class Checks
{
    private static async Task ScheduleDeliveryChecks(string root, ModelSettings local, ConcurrentQueue<string> requests)
    {
        const string command = "帮我把之前的定时任务绑定到这个会话里面";
        Verify(ScheduleBindingRequest.IsRequest(command) && ScheduleBindingRequest.IsRequest("请将定时任务「股票」的结果转发到本对话") &&
            ScheduleBindingRequest.RefersToAll("把所有定时任务都绑定到当前会话") &&
            !ScheduleBindingRequest.RefersToAll("把「全部」任务绑定到本对话"), "delivery intent, explicit scope and quoted names");
        foreach (var text in new[] { "不要把定时任务绑定到当前会话", "如何把定时任务绑定到当前会话？", "把定时任务解绑",
                     "创建定时任务", "帮我新建定时任务每天九点检查邮件", "创建一个定时任务并绑定到本对话" })
            Verify(!ScheduleBindingRequest.IsRequest(text) && !ScheduleBindingRequest.IsListRequest(text), "not a binding command: " + text);
        var folder = Path.Combine(root, "delivery");
        var project = new WorkspaceProject { Name = "个人项目", Instructions = "DO_NOT_SEND_PROJECT" };
        var now = new DateTimeOffset(2026, 12, 16, 10, 0, 0, TimeSpan.FromHours(8));
        var stock = new ScheduledJob
        {
            Name = "股票", Prompt = "交易日 行情 播报 https://qt.gtimg.cn/q=invalid",
            Frequency = ScheduleFrequency.Interval, IntervalMinutes = 5, NextRunAt = DateTimeOffset.UtcNow.AddDays(3)
        };
        var oldChat = new Conversation { Title = "之前的聊天", Messages =
            [new ChatMessage { Text = "已保存定时任务「股票」。", ScheduledJobId = stock.Id }] };
        using (var store = new WorkspaceStore(folder))
        {
            store.SaveProjects([project]);
            store.Save(oldChat);
            store.SaveAppearance(Appearance.Dark);
        }

        static IEnumerable<DependencyObject> Descendants(DependencyObject element)
        {
            for (var i = 0; i < VisualTreeHelper.GetChildrenCount(element); i++)
            {
                var child = VisualTreeHelper.GetChild(element, i);
                yield return child;
                foreach (var nested in Descendants(child)) yield return nested;
            }
        }
        var window = Open(folder);
        Guid targetId, resultId, reportId;
        try
        {
            var session = (WorkspaceSession)window.DataContext;
            var automation = session.Automation;
            void Say(string text)
            {
                session.Current.Draft = text;
                Verify(session.TryScheduleFromChat() && session.Current.Draft.Length == 0, "local chat command: " + text);
            }
            Say(command);
            Verify(session.Current.Messages.Last().Text.Contains("没有") && !automation.Jobs.Any(), "no jobs never creates one");
            Verify(automation.SaveJob(stock), "save existing stock task");
            Say("把定时任务「天气」绑定到当前对话");
            Verify(session.Current.Messages.Last().HasScheduleChoices && automation.Jobs.Single().DeliveryConversationId == null,
                "unmatched named request never changes a different job");
            Say("取消");
            session.StartProjectChat(project);
            var target = session.Current;
            targetId = target.Id;
            Say(command);
            Verify(automation.Jobs.Single() == stock with { DeliveryConversationId = targetId } &&
                target.Messages.Last().ScheduledJobId == stock.Id && session.ProjectChats.Single() == target &&
                automation.JobIdsFor(target).Contains(stock.Id), "bind a previous task directly into a fresh project chat without a model");
            Say(command);
            Verify(automation.Jobs.Count == 1 && target.Messages.Last().Text.Contains("无需重复") &&
                requests.IsEmpty && !automation.Runs.Any(), "repeating delivery command doesn't run or duplicate jobs");
            Verify(automation.SaveJob(automation.Jobs.Single() with { NextRunAt = now }), "make fixture due");
            await automation.TickAsync(now);
            var stockRun = automation.Runs.Single();
            Verify(stockRun.State == ReplyState.Failed && stockRun.ConversationId == targetId &&
                target.Messages.Last().ScheduledRunId == stockRun.Id && session.History.Single(c => c.Id == oldChat.Id).Messages.Count == 1,
                "offline stock error goes to explicit destination instead of the legacy confirmation chat");
            automation.SetEnabled(new HashSet<Guid> { stock.Id }, false);
            session.SaveModel(local, true);
            var report = new ScheduledJob
            {
                Name = "每日简报", Prompt = "DELIVERY_REPORT", ModelId = local.Id,
                Frequency = ScheduleFrequency.Daily, NextRunAt = DateTimeOffset.Now.AddDays(2), Enabled = false
            };
            reportId = report.Id;
            Verify(automation.SaveJob(report), "save model-backed task");
            session.NewConversation();
            var chooserChat = session.Current;
            Say(command);
            var choices = chooserChat.Messages.Last().ScheduleChoices!;
            Verify(choices.Length == 2 && automation.Jobs.All(j => j.DeliveryConversationId != chooserChat.Id),
                "ambiguous input is resolved locally and does not change jobs yet");
            await Task.Delay(110);
            Capture((FrameworkElement)window.Content, Path.Combine(root, "schedule-binding-choices.png"));
            var button = Descendants(window.MessageList).OfType<Button>().Single(b =>
                b.DataContext is ScheduleBindingChoice choice && choice.JobId == report.Id);
            button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Verify(automation.Jobs.Single(j => j.Id == report.Id) is { Enabled: false } selected &&
                selected.DeliveryConversationId == chooserChat.Id && selected.NextRunAt == report.NextRunAt,
                "one click changes only the delivery target and keeps paused status");
            session.OpenConversation(target);
            Say("查看之前的定时任务");
            Verify(target.Messages.Last().HasScheduleChoices && !target.Messages.Last().AwaitingScheduleChoice,
                "list existing tasks without applying changes");
            Say(command);
            Say("第一个");
            Verify(automation.Jobs.First().DeliveryConversationId == targetId, "numeric reply selects the displayed id");
            Say("把「每日简报」绑定到当前会话");
            Verify(target.Messages.Last().ScheduledJobId == report.Id && requests.IsEmpty, "select by exact task name");
            target.Messages.Add(new ChatMessage { Text = "DO_NOT_SEND_TRANSCRIPT", IsUser = true });
            target.Messages.Add(new ChatMessage { Text = "DO_NOT_SEND_TRANSCRIPT" });
            target.ModelId = Guid.NewGuid();
            target.ModelSelection = new ModelSelection("different-model", "", "");
            var chosenModel = target.ModelId;
            target.Draft = "未发送的草稿";
            var count = target.Messages.Count;
            var historyCount = session.History.Count;
            await automation.RunNowAsync(report);
            var result = automation.Runs.First();
            resultId = result.Id;
            Verify(result.State == ReplyState.Complete && result.ConversationId == targetId && target.Messages.Count == count + 1 &&
                target.Messages.Last().ScheduledRunId == result.Id && target.Messages.Last().Artifact != null &&
                target.Messages.Last().IsScheduleNote && session.History.Count == historyCount, "model report delivered exactly once: " + result.Notice);
            Verify(target.ModelId == chosenModel && target.ModelSelection?.Model == "different-model" && target.Draft == "未发送的草稿" &&
                requests.Count == 1 && requests.Single().Contains("DELIVERY_REPORT") && !requests.Single().Contains("DO_NOT_SEND"),
                "result delivery preserves the recipient's model, draft and transcript privacy");
            session.OpenConversation(chooserChat);
            Say("把所有定时任务都绑定到当前会话");
            Verify(automation.Jobs.All(j => j.DeliveryConversationId == chooserChat.Id && !j.Enabled) &&
                automation.Runs.First().ConversationId == targetId, "explicit batch binding leaves earlier runs in place");
            session.OpenConversation(target);
            Say("把每日简报绑定到这个会话");
            Verify(automation.Jobs.First().DeliveryConversationId == targetId, "exact bare name without task keyword");
            var editor = new ScheduleEditorWindow(session, automation.Jobs.First())
            {
                Owner = window, ShowActivated = false, ShowInTaskbar = false,
                WindowStartupLocation = WindowStartupLocation.Manual, Left = -12000, Top = -12000
            };
            editor.Show();
            editor.UpdateLayout();
            editor.DeliveryButton.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            await Dispatcher.Yield(DispatcherPriority.Loaded);
            Verify(editor.DeliveryList.SelectedValue is Guid selectedId && selectedId == targetId, "editor reflects the current destination");
            editor.DeliveryFilter.Text = "个人项目";
            Verify(editor.DeliveryList.Items.Count >= 1, "editor can search by project");
            editor.DeliveryPopup.IsOpen = false;
            Capture((FrameworkElement)editor.Content, Path.Combine(root, "schedule-delivery-editor.png"));
            editor.Close();
        }
        finally { window.Close(); }
        var reopened = Open(folder);
        try
        {
            var session = (WorkspaceSession)reopened.DataContext;
            var automation = session.Automation;
            var report = automation.Jobs.Single(j => j.Id == reportId);
            Verify(report.DeliveryConversationId == targetId && automation.Runs.Single(r => r.Id == resultId).ConversationId == targetId &&
                session.History.Single(c => c.Id == targetId).Messages.Any(m => m.ScheduledRunId == resultId),
                "destination and actual historic result persist after restart");
            var original = session.History.Single(c => c.Id == oldChat.Id);
            var pastRequest = new ChatMessage { IsUser = true, Text = command };
            original.Messages.Add(pastRequest);
            original.Messages.Add(new ChatMessage { Text = "无法读取历史任务。" });
            session.OpenConversation(original);
            original.Draft = "先保留这段文字";
            reopened.UpdateLayout();
            var retry = Descendants(reopened.MessageList).OfType<Button>().Single(b =>
                b.DataContext == pastRequest && Equals(b.Content, "绑定已有任务"));
            retry.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            var choice = original.Messages.Last().ScheduleChoices!.Single(c => c.JobId == reportId);
            Verify(original.Draft == "先保留这段文字" && requests.Count == 1,
                "old user message can retry the binding locally, preserving unsent draft");
            Verify(automation.SaveJob(report with { Name = "新名称" }), "rename a choice outside the conversation");
            session.ChooseDelivery(choice);
            Verify(original.Messages.Last().Text.Contains("已变化") && automation.Jobs.First().DeliveryConversationId == targetId,
                "stale picker cannot bind a changed task");
            Verify(automation.SaveJob(report with { DocumentIds = [Guid.NewGuid()] }), "remove a scheduled reference");
            await automation.RunNowAsync(report);
            Verify(automation.Runs.First() is { State: ReplyState.Failed, ConversationId: { } failedTarget } && failedTarget == targetId &&
                session.History.Single(c => c.Id == targetId).Messages.Last().ScheduledRunId == automation.Runs.First().Id,
                "a failure before generation also reaches the correct destination");
            Verify(automation.SaveJob(report with { DeliveryConversationId = Guid.NewGuid() }), "simulate unavailable conversation");
            await automation.RunNowAsync(report);
            Verify(automation.Runs.First() is { State: ReplyState.Failed, ConversationId: null } && requests.Count == 1,
                "missing destination neither sends to a model nor redirects somewhere else");
        }
        finally { reopened.Close(); }
        Console.WriteLine("Verified local schedule binding, choices, stock and model delivery, restart and privacy.");
    }
}
