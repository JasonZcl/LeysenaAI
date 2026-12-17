using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using LeysenaAI;

internal static partial class Checks
{
    private static async Task TaskCenterChecks(string root)
    {
        var folder = Path.Combine(root, "task-center");
        var handler = new PauseHandler { Type = "application/json" };
        var store = new WorkspaceStore(folder, handler);
        var chat = new Conversation { Title = "运营复盘" };
        var now = DateTimeOffset.Now.AddMinutes(-3);
        var job = new ScheduledJob { Name = "每日项目简报", Prompt = "汇总昨日动态",
            NextRunAt = now.AddDays(1), Frequency = ScheduleFrequency.Daily };
        var delivered = new ScheduledRun(Guid.NewGuid(), job.Id, job.Name, now.AddMinutes(-3), false,
            ReplyState.Partial, "文档已生成，部分来源无法读取。", chat.Id) { FinishedAt = now.AddMinutes(-3).AddSeconds(32) };
        var skipped = new ScheduledRun(Guid.NewGuid(), job.Id, job.Name, now.AddMinutes(-4), false,
            ReplyState.Skipped, "本次需要联网批准。", null);
        var missing = new ScheduledRun(Guid.NewGuid(), Guid.NewGuid(), "旧计划", now.AddDays(-1), false,
            ReplyState.Failed, "找不到执行连接。", null);
        var usage = new ApiUsage(now, "example", "text", "测试", 320, 180, 0, true, false, .01m);
        void Add(string prompt, ChatMessage reply, params TextAttachment[] files)
        {
            chat.Messages.Add(new ChatMessage { IsUser = true, Text = prompt, Attachments = files });
            chat.Messages.Add(reply);
        }
        Add("整理本周项目进展和下周计划", new ChatMessage { Workflow = WorkflowKind.Weekly, Text = "周报正文",
            CreatedAt = now, Artifact = new(Guid.NewGuid(), "工作周报.md"), ElapsedMilliseconds = 18025, Usage = [usage], ModelLabel = "text" });
        Add("分析各渠道的转化率，找出本月增长最快的三个渠道", new ChatMessage { Tool = ChatTool.Analyze, CreatedAt = now.AddMinutes(-1),
            ModelLabel = "AnalyzeModel", Usage = [usage], ElapsedMilliseconds = 43121 }, new TextAttachment("渠道数据.csv", "tiny"));
        Add("检查登录页的表单校验逻辑", new ChatMessage { IsCodeSuggestion = true, CodeMode = CodeRequestMode.Inspect,
            CreatedAt = now.AddMinutes(-2), Notice = "没有找到项目目录，请检查目录绑定。", State = ReplyState.Failed });
        chat.Messages.Add(new ChatMessage { IsScheduleNote = true, ScheduledRunId = delivered.Id, Workflow = WorkflowKind.Document,
            CreatedAt = delivered.StartedAt, Text = "简报", Artifact = new(Guid.NewGuid(), "简报.md"), Usage = [usage] });
        chat.Messages.Add(new ChatMessage { IsScheduleNote = true, Text = "绑定成功", ScheduledJobId = job.Id });
        chat.Messages.Add(new ChatMessage { IsScheduleNote = true, ScheduledRunId = Guid.NewGuid(), Text = "已删除的运行" });
        Add("查看最近的行业研究报告", new ChatMessage { Tool = ChatTool.Search, CreatedAt = now.AddMinutes(-5), State = ReplyState.Canceled });
        Add("生成一张简洁的封面", new ChatMessage { Tool = ChatTool.Image, CreatedAt = now.AddMinutes(-6), ModelLabel = "ImageModel" });
        Add("请解释这个概念", new ChatMessage { Text = "历史回复", CreatedAt = now.AddMinutes(-7) });
        Add("帮我整理附件", new ChatMessage { CreatedAt = now.AddMinutes(-8), State = ReplyState.Failed, Notice = "连接超时" },
            new TextAttachment("摘要.txt", "测试资料"));
        store.Save(chat);
        store.SaveAutomation(new AutomationData([job], [delivered, skipped, missing]));
        var window = new MainWindow(store) { ShowActivated = false, ShowInTaskbar = false, Left = -12000, Top = -12000,
            WindowStartupLocation = WindowStartupLocation.Manual, Width = 1260, Height = 820 };
        try
        {
            var session = (WorkspaceSession)window.DataContext;
            var page = window.TaskCenter;
            window.Show();
            session.OpenTasks();
            await Layout();
            var rows = page.TaskList.Items.Cast<TaskCenterRow>().ToArray();
            Verify(rows.Length == 10 && rows.Count(row => row.Run != null) == 3 &&
                rows[0].HasDocument && rows[0].Details.Contains("500 tokens") && rows[0].Details.Contains("18 秒"),
                "old chats, files and schedules share the center without duplicate deliveries or binding messages");
            var scheduled = rows.Single(r => r.Run?.Id == delivered.Id);
            Verify(scheduled is { View: TaskView.Partial, CanOpen: true, HasDocument: true, CanTogglePlan: true } &&
                scheduled.Progress == delivered.Notice && scheduled.Duration == "32 秒" && scheduled.Details.Contains("500 tokens") &&
                rows.Single(r => r.Run?.Id == skipped.Id) is { CanOpen: false, CanRetry: true, CanTogglePlan: false } &&
                rows.Single(r => r.Run?.Id == missing.Id) is { CanOpen: false, CanRetry: false } &&
                rows.Single(r => r.Primary == TaskKind.Chat).Duration == "", "run state overrides its delivery and legacy duration stays unknown");
            Verify(rows.Single(r => r.Primary == TaskKind.Code) is { CanRetry: false } &&
                rows.Any(r => r.Primary == TaskKind.Image) && rows.Any(r => r.Primary == TaskKind.Web),
                "code, drawing, and search have distinct categories, with no direct replay of code");
            await Preview("standard");
            ((App)Application.Current).ApplyAppearance(Appearance.Dark);
            window.Width = 980;
            window.Height = 650;
            await Layout();
            await Preview("dark");
            Verify(page.CreateButton.ActualWidth > 60 && page.SearchBox.ActualWidth > 100 &&
                page.TaskList.ActualWidth > 600 && page.TaskList.ItemContainerGenerator.ContainerFromIndex(0) != null,
                "minimum-width dark mode renders the filter bar and first task");
            ((App)Application.Current).ApplyAppearance(Appearance.Standard);
            page.TypeFilter.SelectedValue = TaskKind.Work;
            Verify(page.TaskList.Items.Count == rows.Length - 1, "hide ordinary conversations without hiding tasks");
            page.TypeFilter.SelectedValue = TaskKind.File;
            Verify(page.TaskList.Items.Count == 2, "analysis with file also appears in the file filter");
            page.SearchBox.Text = "渠道数据.CSV";
            Verify(page.TaskList.Items is [TaskCenterRow { Primary: TaskKind.Analysis }], "file name search ignores case");
            page.SearchBox.Text = "analyzemodel";
            Verify(page.TaskList.Items.Count == 1, "search by model");
            page.SelectView(TaskView.Failed);
            Verify(page.TaskList.Items.Count == 0 && page.ResetFilters.Visibility == Visibility.Visible, "combined filters show empty state");
            Click(page.ResetFilters);
            Verify(page.TaskList.Items.Count == rows.Length && page.TypeFilter.SelectedIndex == 0 && page.SearchBox.Text == "",
                "clear filters restores the full list");
            page.SearchBox.Text = "每日项目简报";
            await Layout();
            Click(RowButton("暂停计划"));
            await Layout();
            Verify(!session.Automation.Jobs.Single().Enabled, "pause plan from the latest run");
            Click(RowButton("恢复计划"));
            await Layout();
            Verify(session.Automation.Jobs.Single().Enabled, "resume future runs only");
            Click(RowButton("查看文档"));
            Verify(session.ShowArtifacts && session.SelectedArtifact?.Reply.Text == "简报" && session.Artifacts.Count() == 2,
                "the exact scheduled document opens without duplicating the artifact library");
            session.OpenTasks();
            page.SearchBox.Clear();
            page.TypeFilter.SelectedValue = TaskKind.Code;
            await Layout();
            var conversation = session.History.Single();
            conversation.Draft = "未发送草稿";
            Click(RowButton("回到项目"));
            Verify(session.Current == conversation && session.IsWorkbench && session.Current.Draft == "未发送草稿" &&
                handler.Requests == 0, "code navigation keeps existing drafts and never reruns changes");
            session.OpenTasks();
            page.TypeFilter.SelectedValue = TaskKind.All;
            Verify(session.Automation.RemoveRun(delivered.Id), "remove the original run");
            await Layout();
            Verify(page.TaskList.Items.Count == 9 && session.Artifacts.Count() == 2,
                "deleting a run hides it without deleting delivered documents");
            session.SaveModel(new ModelSettings { Provider = ModelProvider.Compatible, PresetId = "custom",
                Model = "text", BaseUrl = "https://gateway.example/v1", ApiKey = "fixture" }, true);
            session.OpenConversation(conversation);
            session.SelectModel(session.ConfiguredModels.Single().Id, "text");
            session.OpenTasks();
            page.SearchBox.Text = "整理附件";
            await Layout();
            handler.Body = new PauseBody("", """{"choices":[{"message":{"content":"已整理"}}]}""");
            var failed = (TaskCenterRow)page.TaskList.Items[0];
            var retry = session.RetryTaskAsync(failed);
            await handler.Body.Waiting.Task.WaitAsync(TimeSpan.FromSeconds(5));
            session.OpenTasks();
            await Layout();
            Verify(session.HasActiveTask && page.TaskList.Items[0] is TaskCenterRow { CanPause: true, CanStop: true },
                "active task is pinned with its actual controls");
            Click(RowButton("暂停"));
            await Layout();
            Verify(page.TaskList.Items[0] is TaskCenterRow { Paused: true } && session.ActiveTaskLabel == "已暂停",
                "paused status updates across the page and sidebar");
            await Preview("paused");
            Click(RowButton("继续"));
            handler.Body.Release.SetResult();
            await retry.WaitAsync(TimeSpan.FromSeconds(5));
            await Layout();
            Verify(handler.Requests == 1 && session.Current.Draft == "未发送草稿" &&
                session.Current.Messages[^2].Attachments.Single().Name == "摘要.txt" &&
                page.TaskList.Items[0] is TaskCenterRow { State: ReplyState.Complete, Reply.ElapsedMilliseconds: >= 0 } &&
                !session.HasActiveTask, "retry preserves the original file and draft, records time, and never resubmits on resume");

            var path = Path.Combine(folder, "需求说明.txt");
            await File.WriteAllTextAsync(path, "用于导入的资料");
            var imported = await session.Library.ImportAsync([path, Path.Combine(folder, "missing.txt")]);
            page.SearchBox.Clear();
            page.TypeFilter.SelectedValue = TaskKind.Transfer;
            await Layout();
            Verify(imported.Count == 1 && page.TaskList.Items is [TaskCenterRow { State: ReplyState.Partial, CanOpen: true } fileRow] &&
                !fileRow.Progress.Contains(folder), "import report keeps successful documents and excludes private folders");
            Click(RowButton("查看资料"));
            Verify(session.ShowLibrary && session.Library.Selected == imported.Single(), "file activity opens the imported document");
            session.OpenTasks();
            using var export = session.Transfers.Start(path, "导出文档", "正在导出", rows[0].Reply);
            await Layout();
            Verify(page.TaskList.Items[0] is TaskCenterRow { CanStop: true, Title: "需求说明.txt", HasDocument: true, Reply: null },
                "live export has its own cancellation and does not double count the source document");
            Click(RowButton("停止"));
            Verify(export.Token.IsCancellationRequested && !export.Stop(), "stop is scoped to the active file operation");
            try
            {
                await WorkspaceStore.ExportAsync(path, "不能覆盖原文件", export.Token);
                throw new InvalidOperationException("a canceled export completed");
            }
            catch (OperationCanceledException) { export.Finish(ReplyState.Canceled, "测试取消"); }
            Verify(await File.ReadAllTextAsync(path) == "用于导入的资料" && !session.HasActiveTask, "canceling export preserves prior file");
            for (var i = 0; i < 65; i++)
                session.Transfers.Start("测试", "导出文档", "导出中").Finish(ReplyState.Complete, "已完成");
            Verify(session.Transfers.Items.Count == 60, "file activity retention is bounded to the running session");

            async Task Layout()
            {
                await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                window.UpdateLayout();
            }

            static void Click(Button b) => b.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));

            Button RowButton(string name) => Descend(page.TaskList).OfType<Button>()
                .FirstOrDefault(b => b.IsVisible && b.Content?.ToString() == name) ??
                throw new InvalidOperationException($"Cannot find task button {name}");
            static IEnumerable<DependencyObject> Descend(DependencyObject parent)
            {
                for (var i = 0; i < VisualTreeHelper.GetChildrenCount(parent); ++i)
                {
                    var child = VisualTreeHelper.GetChild(parent, i);
                    yield return child;
                    foreach (var descendant in Descend(child)) yield return descendant;
                }
            }

            async Task Preview(string name)
            {
                if (Environment.GetEnvironmentVariable("LEYSENAAI_TASK_PREVIEW") is not { } output) return;
                await Layout();
                var bitmap = new RenderTargetBitmap((int)window.ActualWidth, (int)window.ActualHeight, 96, 96, PixelFormats.Pbgra32);
                bitmap.Render(window);
                var encoder = new PngBitmapEncoder();
                encoder.Frames.Add(BitmapFrame.Create(bitmap));
                using var file = File.Create(Path.Combine(output, $"tasks-{name}.png"));
                encoder.Save(file);
            }
        }
        finally { window.Close(); }

        using var restored = new WorkspaceSession(new WorkspaceStore(folder, new PauseHandler()));
        Verify(restored.TaskRows().Length == 10 && restored.TaskRows().All(row => row.Run?.Id != delivered.Id) &&
            restored.TaskRows().Any(r => r.Reply is { Text: "已整理", ElapsedMilliseconds: >= 0 }),
            "duration survives restart and deleted schedule records stay deleted");
        Console.WriteLine("Verified task center history, filters, both themes, documents, source navigation, retries and live controls.");
    }
}
