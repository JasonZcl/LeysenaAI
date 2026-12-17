using System.IO;
using System.Net.Http;
using LeysenaAI;

internal static partial class Checks
{
    private sealed class ScheduledResponseGate : HttpMessageHandler
    {
        internal readonly TaskCompletionSource Started = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal int Calls;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Verify(request.RequestUri?.Host == "schedule.example", "scheduled request uses its configured gateway");
            Calls++;
            Started.TrySetResult();
            await Task.Delay(Timeout.InfiniteTimeSpan, token);
            throw new InvalidOperationException("The request should have been canceled.");
        }
    }

    private static async Task TaskCenterScheduleChecks(string root)
    {
        var folder = Path.Combine(root, "task-center-schedule");
        var gate = new ScheduledResponseGate();
        var now = DateTimeOffset.Now;
        var model = new ModelSettings
        {
            PresetId = "custom", Provider = ModelProvider.Compatible,
            BaseUrl = "https://schedule.example/v1", Model = "sample", ApiKey = "fixture"
        };
        var job = new ScheduledJob
        {
            Name = "日报", Prompt = "请整理工作日报。今天测试了生成和导出功能。", ModelId = model.Id,
            Frequency = ScheduleFrequency.Interval, IntervalMinutes = 5,
            FirstDate = DateOnly.FromDateTime(now.LocalDateTime), Time = TimeOnly.FromDateTime(now.LocalDateTime),
            NextRunAt = now
        };
        var next = now.AddMinutes(5);
        using (var session = new WorkspaceSession(new WorkspaceStore(folder, gate)))
        {
            session.SaveModel(model, true);
            var source = Path.Combine(folder, "工作日报素材.txt");
            await File.WriteAllTextAsync(source, "今日完成任务中心的测试。");
            var document = (await session.Library.ImportAsync([source])).Single();
            job = job with { DocumentIds = [document.Id] };
            var automation = session.Automation;
            Verify(automation.SaveJob(job), "saved the cancellation test job");
            var pending = automation.TickAsync(now);
            await gate.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
            var run = automation.Runs.Single();
            var active = session.TaskRows().Single(row => row.Run?.Id == run.Id);
            Verify(active.CanStop && active.CanOpen && !active.CanPause && active.Matches(TaskKind.File, document.Name),
                "scheduled document has the original input file, live progress, and only the matching stop control");
            var ids = new HashSet<Guid> { job.Id };
            Verify(automation.CanCancelRun(run.Id) && !automation.CancelRun(job.Id) &&
                !automation.CancelRun(Guid.NewGuid()) && automation.Jobs.Single().NextRunAt == next,
                "a stale or unrelated cancel button cannot stop the current occurrence");
            Verify(automation.SetEnabled(ids, false) && automation.IsExecuting && !pending.IsCompleted,
                "pausing the plan only affects future runs");
            Verify(automation.CancelRun(run.Id) && !automation.CancelRun(run.Id), "one cancellation per occurrence");
            await pending.WaitAsync(TimeSpan.FromSeconds(5));
            var canceled = automation.Runs.Single();
            Verify(canceled is { State: ReplyState.Canceled, FinishedAt: not null, ConversationId: not null } &&
                !automation.IsExecuting && !automation.CanCancelRun(run.Id) && gate.Calls == 1 &&
                session.History.Single().Messages.Last() is { State: ReplyState.Canceled, Artifact: null } reply &&
                reply.ScheduledRunId == run.Id && !automation.Jobs.Single().Enabled && automation.Jobs.Single().NextRunAt == next,
                "canceling a schedule ends its HTTP request and its reply, preserving the pause and next occurrence");
            Verify(automation.SetEnabled(ids, true) && automation.Jobs.Single().NextRunAt == next,
                "resuming before the next occurrence preserves its time");
            await automation.TickAsync(now);
            Verify(gate.Calls == 1, "the canceled occurrence is not replayed");
            var retry = session.RetryTaskAsync(session.TaskRows().Single(row => row.Run?.Id == canceled.Id));
            var retried = automation.Runs.First();
            Verify(retried.Manual && retried.Id != run.Id && !automation.CancelRun(run.Id) && automation.CancelRun(retried.Id),
                "a manual rerun has its own cancellation identity");
            await retry.WaitAsync(TimeSpan.FromSeconds(5));
            Verify(automation.Runs.Count == 2 && automation.Runs.All(r => r.State == ReplyState.Canceled) &&
                automation.Jobs.Single().NextRunAt == next, "canceling a manual retry does not alter the next occurrence");
        }

        using var restored = new WorkspaceSession(new WorkspaceStore(folder, new ScheduledResponseGate()));
        var plans = restored.Automation;
        Verify(plans.Runs.Count == 2 && plans.Runs.All(r => r is { State: ReplyState.Canceled, FinishedAt: not null }) &&
            plans.Jobs.Single().NextRunAt == next, "canceled runs and next occurrence survive restart");
        var paused = plans.Jobs.Single() with { Enabled = false, NextRunAt = now.AddHours(-1) };
        var once = paused with { Id = Guid.NewGuid(), Frequency = ScheduleFrequency.Once };
        Verify(plans.SaveJob(paused) && plans.SaveJob(once), "store paused plans");
        Verify(!plans.SetEnabled(new HashSet<Guid> { once.Id }, true) && plans.Notice.Contains("重新设置") &&
            !plans.SaveJob(once with { Enabled = true }), "expired one-time plans remain paused in both editor and task center");
        Verify(plans.SetEnabled(new HashSet<Guid> { once.Id, paused.Id }, true) &&
            plans.Jobs.Single(j => j.Id == paused.Id) is { Enabled: true } resumed && resumed.NextRunAt == next &&
            !plans.Jobs.Single(j => j.Id == once.Id).Enabled, "resume advances only paused repeating schedules to a future slot");
        using var stop = new CancellationTokenSource();
        using var stockStore = new WorkspaceStore(Path.Combine(root, "schedule-premarket"));
        stop.Cancel();
        try
        {
            await StockBriefing.RunAsync("", now, stockStore, false, stop.Token);
            throw new InvalidOperationException("Canceled stock task was treated as skipped, failed or successful.");
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        stockStore.SaveAutomation(new AutomationData([job], []));
        var attempt = 0;
        var worker = new ScheduledTasks(stockStore, async (_, run, token) =>
        {
            switch (++attempt)
            {
                case 1: await Task.Delay(Timeout.InfiniteTimeSpan, token); break;
                case 2: throw new OperationCanceledException();
                case 3: throw new AssistantException("任务设置不完整");
            }
            return run;
        }, run => run, job => job);
        var work = worker.RunNowAsync(job);
        Verify(worker.CancelRun(worker.Runs.Single().Id), "running background operation accepts cancellation");
        await work.WaitAsync(TimeSpan.FromSeconds(5));
        Verify(worker.Runs.Single().State == ReplyState.Canceled, "a canceled background operation has a terminal state");
        await worker.RunNowAsync(job);
        Verify(worker.Runs.First().State == ReplyState.Failed && worker.Runs.First().Notice.Contains("超时"),
            "an independent timeout is not reported as a user cancellation");
        await worker.RunNowAsync(job);
        await worker.RunNowAsync(job);
        Verify(!worker.IsExecuting && stockStore.LoadAutomation().Runs.Take(3).All(r =>
                r is { State: ReplyState.Failed, FinishedAt: not null }),
            "failed setup and incomplete worker replies do not leave phantom running jobs");
        Console.WriteLine("Verified per-run cancellation, pause, resume, manual retry and restart for scheduled tasks.");
    }
}
