using System.Diagnostics;
using System.IO;
using System.Text.Json.Serialization;

namespace LeysenaAI;

public enum ScheduleFrequency { Once, Daily, Weekdays, Weekly, Interval }
internal enum ScheduleStatus { Enabled, Paused, Finished }

public sealed record ScheduledJob
{
    public Guid Id { get; init; } = Guid.NewGuid();
    public string Name { get; init; } = "";
    public string Prompt { get; init; } = "";
    public Guid ModelId { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid? ProjectId { get; init; }
    // Delivery is independent from the task's model, project and execution permissions.
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid? DeliveryConversationId { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ModelSelection? ModelSelection { get; init; }
    public WorkflowKind Workflow { get; init; }
    public ScheduleFrequency Frequency { get; init; }
    public int IntervalMinutes { get; init; } = 5;
    public DateOnly FirstDate { get; init; } = DateOnly.FromDateTime(DateTime.Today);
    public TimeOnly Time { get; init; } = new(9, 0);
    public IReadOnlyList<Guid> DocumentIds { get; init; } = [];
    public bool Enabled { get; init; } = true;
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool WebSearch { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ToolBinding? SearchService { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExecutionEndpoint { get; init; }
    public DateTimeOffset? NextRunAt { get; init; }

    [JsonIgnore]
    public string RepeatLabel => Frequency switch
    {
        ScheduleFrequency.Interval => $"每 {IntervalMinutes} 分钟",
        ScheduleFrequency.Daily => $"每天 {Time:HH:mm}",
        ScheduleFrequency.Weekdays => $"工作日 {Time:HH:mm}",
        ScheduleFrequency.Weekly => $"每周{Weekday(FirstDate.DayOfWeek)} {Time:HH:mm}",
        _ => $"{FirstDate:yyyy-MM-dd}  {Time:HH:mm} · 单次"
    };

    // Disabled jobs with a next run can be resumed. Completed one-off jobs have no next run.
    [JsonIgnore]
    internal ScheduleStatus Status => (Enabled, NextRunAt) switch
    {
        (true, _) => ScheduleStatus.Enabled,
        (false, null) => ScheduleStatus.Finished,
        _ => ScheduleStatus.Paused
    };

    [JsonIgnore]
    public string NextLabel => (Enabled, NextRunAt) switch
    {
        (_, null) => "等待设置下次运行时间",
        (true, { } next) => $"下次运行  {next.ToLocalTime():yyyy-MM-dd HH:mm}",
        _ => "已暂停"
    };

    [JsonIgnore]
    public string StatusLabel => Status switch
    {
        ScheduleStatus.Enabled => "已启用",
        ScheduleStatus.Paused => "已暂停",
        _ => "已结束"
    };

    private static string Weekday(DayOfWeek day) => day switch
    {
        DayOfWeek.Monday => "一",
        DayOfWeek.Tuesday => "二",
        DayOfWeek.Wednesday => "三",
        DayOfWeek.Thursday => "四",
        DayOfWeek.Friday => "五",
        DayOfWeek.Saturday => "六",
        _ => "日"
    };
}

public sealed record ScheduledRun(Guid Id, Guid JobId, string JobName, DateTimeOffset StartedAt, bool Manual,
    ReplyState State, string Notice, Guid? ConversationId)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public DateTimeOffset? ScheduledFor { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public DateTimeOffset? FinishedAt { get; init; }

    [JsonIgnore]
    public bool IsCatchUp => !Manual && ScheduledFor is { } expected && StartedAt - expected >= TimeSpan.FromMinutes(1);

    [JsonIgnore]
    public string StatusLabel => State switch
    {
        ReplyState.Complete => IsCatchUp ? "补跑成功" : "已完成",
        ReplyState.Failed => IsCatchUp ? "补跑失败" : "失败",
        ReplyState.Canceled => "已停止",
        ReplyState.Skipped => "已跳过",
        ReplyState.Partial => "部分完成",
        _ => "进行中"
    };

    [JsonIgnore]
    public string StartedLabel => $"{StartedAt.ToLocalTime():MM-dd HH:mm:ss} · {(Manual ? "手动运行" : "计划运行")}";

    [JsonIgnore]
    public string RunTimeLabel => StartedAt.ToLocalTime().ToString("MM-dd HH:mm:ss");

    [JsonIgnore]
    public string TriggerLabel => Manual ? "手动" : IsCatchUp ? "补跑" : "定时";

    [JsonIgnore]
    public string DurationLabel
    {
        get
        {
            if (FinishedAt is not { } end || end < StartedAt)
                return "—";
            var duration = end - StartedAt;
            if (duration < TimeSpan.FromSeconds(1))
                return "< 1 秒";
            if (duration.TotalHours >= 1)
                return $"{(int)duration.TotalHours} 小时 {duration.Minutes} 分";
            return duration.TotalMinutes >= 1 ? $"{duration.Minutes} 分 {duration.Seconds} 秒" : $"{duration.Seconds} 秒";
        }
    }

    [JsonIgnore]
    public bool CanOpen => ConversationId.HasValue;

    [JsonIgnore]
    public bool CanRemove => State != ReplyState.Running;
}

internal sealed record AutomationData(IReadOnlyList<ScheduledJob> Jobs, IReadOnlyList<ScheduledRun> Runs)
{
    public static AutomationData Empty { get; } = new([], []);

    internal bool IsValid()
    {
        var jobIds = new HashSet<Guid>();
        var runIds = new HashSet<Guid>();
        return Jobs != null && Runs != null &&
            Jobs.All(job => job != null && job.Id != Guid.Empty && jobIds.Add(job.Id) &&
                !string.IsNullOrWhiteSpace(job.Name) && !string.IsNullOrWhiteSpace(job.Prompt) &&
                Enum.IsDefined(job.Frequency) && Enum.IsDefined(job.Workflow) &&
                (job.Frequency != ScheduleFrequency.Interval || job.IntervalMinutes > 0) &&
                job.DocumentIds is { Count: <= TextAttachments.MaxCount }) &&
            Runs.All(run => run != null && run.Id != Guid.Empty && runIds.Add(run.Id) &&
                run.JobName != null && run.Notice != null && Enum.IsDefined(run.State));
    }
}

internal static class ScheduleTime
{
    public static DateTimeOffset? NextAfter(ScheduledJob job, DateTimeOffset after)
    {
        var zone = TimeZoneInfo.Local;
        var first = job.FirstDate;
        if (job.Frequency == ScheduleFrequency.Interval)
        {
            if (job.IntervalMinutes <= 0)
                return null;
            var start = AtLocalTime(first, job.Time, zone);
            if (start > after)
                return start;

            var step = TimeSpan.FromMinutes(job.IntervalMinutes).Ticks;
            var next = start.UtcTicks + ((after.UtcTicks - start.UtcTicks) / step + 1) * step;
            return next <= DateTimeOffset.MaxValue.UtcTicks ? new DateTimeOffset(next, TimeSpan.Zero) : null;
        }

        if (job.Frequency == ScheduleFrequency.Once)
        {
            var occurrence = AtLocalTime(first, job.Time, zone);
            return occurrence > after ? occurrence : null;
        }

        var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(after, zone).DateTime);
        var dayNumber = Math.Max(today.DayNumber, first.DayNumber);
        var interval = 1;
        if (job.Frequency == ScheduleFrequency.Weekly)
        {
            interval = 7;
            dayNumber += (7 - (dayNumber - first.DayNumber) % 7) % 7;
        }

        for (; dayNumber <= DateOnly.MaxValue.DayNumber; dayNumber += interval)
        {
            var date = DateOnly.FromDayNumber(dayNumber);
            if (job.Frequency == ScheduleFrequency.Weekdays && date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday)
                continue;

            var occurrence = AtLocalTime(date, job.Time, zone);
            if (occurrence > after)
                return occurrence;
        }

        return null;
    }

    private static DateTimeOffset AtLocalTime(DateOnly date, TimeOnly time, TimeZoneInfo zone)
    {
        var local = date.ToDateTime(time);
        while (zone.IsInvalidTime(local))
            local = local.AddMinutes(1);
        return new DateTimeOffset(local, zone.GetUtcOffset(local)).ToUniversalTime();
    }
}

internal sealed class ScheduledTasks : ObservableModel
{
    private readonly WorkspaceStore _store;
    private readonly Func<ScheduledJob, ScheduledRun, CancellationToken, Task<ScheduledRun>> _execute;
    private readonly Func<ScheduledJob, ScheduledJob> _bindTargets;
    private AutomationData _data = AutomationData.Empty;
    private Guid? _activeRun;
    private CancellationTokenSource? _runStop;
    private string _notice = "";

    public ScheduledTasks(WorkspaceStore store, Func<ScheduledJob, ScheduledRun, CancellationToken, Task<ScheduledRun>> execute,
        Func<ScheduledRun, ScheduledRun> recover, Func<ScheduledJob, ScheduledJob> bindTargets)
    {
        _store = store;
        _execute = execute;
        _bindTargets = bindTargets;
        try
        {
            _data = _store.LoadAutomation();
            var jobs = _data.Jobs.Select(_bindTargets).ToArray();
            if (!jobs.SequenceEqual(_data.Jobs) || _data.Runs.Any(run => run.State == ReplyState.Running))
                Commit(new AutomationData(jobs, _data.Runs.Select(run =>
                    run.State == ReplyState.Running ? recover(run) : run).ToArray()), preserveInMemory: true);
        }
        catch (Exception error) when (WorkspaceStore.IsReadError(error))
        {
            Notice = "无法读取定时任务，原计划文件已保留。";
        }
    }

    public IReadOnlyList<ScheduledJob> Jobs => _data.Jobs;
    public IReadOnlyList<ScheduledRun> Runs => _data.Runs;
    public IEnumerable<ScheduledRun> RecentRuns => _data.Runs.Take(60);

    public HashSet<Guid> JobIdsFor(Conversation conversation)
    {
        // Only original creation cards provide a default owner. Receipts, previous
        // deliveries and archived runs are historical facts, not live bindings.
        var createdHere = conversation.Messages
            .Where(m => m.IsScheduleConfirmation && !m.IsScheduleNote && m.ScheduledJobId.HasValue)
            .Select(m => m.ScheduledJobId!.Value).ToHashSet();
        return Jobs.Where(job => job.DeliveryConversationId is { } destination
                ? destination == conversation.Id
                : createdHere.Contains(job.Id) || job.Id == conversation.Id && StockBriefing.Matches(job.Prompt))
            .Select(job => job.Id).ToHashSet();
    }

    public IReadOnlyList<ScheduledRun> RunsFor(HashSet<Guid> jobs) =>
        _data.Runs.Where(run => jobs.Contains(run.JobId)).Take(60).ToArray();
    public string Notice { get => _notice; set => Set(ref _notice, value); }
    public bool IsExecuting => _activeRun.HasValue;

    public bool CanCancelRun(Guid runId) => _activeRun == runId && _runStop is { IsCancellationRequested: false } &&
        Runs.Any(run => run.Id == runId && run.State == ReplyState.Running);

    public bool CancelRun(Guid runId)
    {
        if (!CanCancelRun(runId)) return false;
        _runStop!.Cancel();
        Notify(nameof(IsExecuting));
        return true;
    }

    internal bool BindDelivery(IReadOnlySet<Guid> ids, Guid conversationId)
    {
        if (IsExecuting || ids.Count == 0 || conversationId == Guid.Empty || Jobs.Count(job => ids.Contains(job.Id)) != ids.Count)
        {
            Notice = IsExecuting ? "任务正在执行，请稍后再绑定。" : "任务列表已变化，请重新选择。";
            return false;
        }
        if (Jobs.Any(job => ids.Contains(job.Id) && job.DeliveryConversationId != conversationId))
        {
            var jobs = Jobs.Select(job => ids.Contains(job.Id) ? job with { DeliveryConversationId = conversationId } : job).ToArray();
            if (!Commit(_data with { Jobs = jobs })) return false;
        }
        Notice = "已将后续运行结果绑定到该会话。";
        return true;
    }

    public bool SaveJob(ScheduledJob job)
    {
        // The editor may have retained the date of a paused occurrence.
        if (job.Enabled && Jobs.Any(item => item.Id == job.Id && !item.Enabled && item.NextRunAt == job.NextRunAt))
        {
            job = Resume(job, DateTimeOffset.UtcNow);
            if (!job.Enabled)
            {
                Notice = ResumeTimeRequired;
                return false;
            }
        }
        job = _bindTargets(job);
        if (!StockBriefing.Matches(job.Prompt) && (job.ExecutionEndpoint == null || job.ModelSelection == null))
        {
            Notice = "请重新选择定时任务的执行模型。";
            return false;
        }
        var others = _data.Jobs.Where(existing => existing.Id != job.Id);
        if (!Commit(_data with { Jobs = others.Prepend(job).ToArray() }))
            return false;

        Notice = "定时任务已保存。";
        return true;
    }

    public void Toggle(ScheduledJob job)
    {
        var current = Jobs.FirstOrDefault(item => item.Id == job.Id);
        if (current != null)
            SetEnabled(new HashSet<Guid> { current.Id }, !current.Enabled);
    }

    public bool SetEnabled(IReadOnlySet<Guid> ids, bool enabled)
    {
        var now = DateTimeOffset.UtcNow;
        var changed = 0;
        var needsTime = false;
        var jobs = Jobs.ToArray();
        for (var i = 0; i < jobs.Length; i++)
        {
            var job = jobs[i];
            if (!ids.Contains(job.Id) || job.Enabled == enabled) continue;
            var updated = enabled ? Resume(job, now) : job with { Enabled = false };
            if (enabled && !updated.Enabled)
            {
                needsTime = true;
                continue;
            }
            jobs[i] = updated;
            changed++;
        }
        if (changed > 0 && !Commit(_data with { Jobs = jobs })) return false;
        var result = changed == 0 ? "" : $"已{(enabled ? "启用" : "暂停")} {changed} 项任务。";
        Notice = needsTime ? result + ResumeTimeRequired : result;
        return changed > 0;
    }

    private const string ResumeTimeRequired = "计划时间已过，请重新设置执行时间，或选择「立即执行」。";

    private static ScheduledJob Resume(ScheduledJob job, DateTimeOffset now)
    {
        // Deliberately paused occurrences must not be replayed as missed runs at startup.
        if (job.NextRunAt is not { } next) return job with { Enabled = false };
        if (next > now) return job with { Enabled = true };
        if (job.Frequency != ScheduleFrequency.Once && ScheduleTime.NextAfter(job, now) is { } future)
            return job with { Enabled = true, NextRunAt = future };
        return job with { Enabled = false };
    }

    public bool RemoveJobs(IReadOnlySet<Guid> ids)
    {
        // A claimed run still delivers its result. Reject the whole selection before changing any job.
        if (Runs.Any(run => run.State == ReplyState.Running && ids.Contains(run.JobId)))
        {
            Notice = ids.Count == 1 ? "该任务正在运行，请等本次运行结束后再删除。" :
                "选中的任务中有任务正在运行，本次未移除任何任务。请等待运行结束或取消勾选运行中的任务。";
            return false;
        }
        var remaining = Jobs.Where(job => !ids.Contains(job.Id)).ToArray();
        var count = Jobs.Count - remaining.Length;
        if (count == 0 || !Commit(_data with { Jobs = remaining }))
            return false;
        Notice = $"已移除 {count} 项任务。运行记录仍可查看。";
        return true;
    }

    public bool RemoveRun(Guid id)
    {
        if (_data.Runs.FirstOrDefault(run => run.Id == id) is not { CanRemove: true } ||
            !Commit(_data with { Runs = _data.Runs.Where(run => run.Id != id).ToArray() }))
            return false;
        Notice = "已删除运行记录。";
        return true;
    }

    public async Task TickAsync(DateTimeOffset now)
    {
        if (IsExecuting)
            return;

        var due = Jobs.Where(job => job.Enabled && job.NextRunAt <= now).MinBy(job => job.NextRunAt);
        if (due != null)
            await RunAsync(due, now, manual: false);
    }

    public Task RunNowAsync(ScheduledJob job) =>
        !IsExecuting && Jobs.FirstOrDefault(item => item.Id == job.Id) is { } current
            ? RunAsync(current, DateTimeOffset.UtcNow, manual: true) : Task.CompletedTask;

    private async Task RunAsync(ScheduledJob job, DateTimeOffset now, bool manual)
    {
        var run = new ScheduledRun(Guid.NewGuid(), job.Id, job.Name, now, manual, ReplyState.Running, "", null)
        {
            ScheduledFor = manual ? null : job.NextRunAt
        };
        var claim = _data with { Runs = _data.Runs.Prepend(run).ToArray() };
        if (!manual)
        {
            var next = ScheduleTime.NextAfter(job, now);
            claim = claim with { Jobs = ReplaceJob(job with { NextRunAt = next, Enabled = next.HasValue }) };
        }

        using var stop = new CancellationTokenSource();
        _activeRun = run.Id;
        _runStop = stop;
        try
        {
            // Store the claimed occurrence before making a model request. Canceling it
            // must leave the next occurrence and any later pause/resume edits alone.
            if (!Commit(claim)) return;
            Notify(nameof(IsExecuting));
            Notice = "";
            var watch = Stopwatch.StartNew();
            ScheduledRun result;
            try
            {
                stop.Token.ThrowIfCancellationRequested();
                result = await _execute(job, run, stop.Token);
                if (result.State == ReplyState.Running)
                {
                    stop.Token.ThrowIfCancellationRequested();
                    result = run with { State = ReplyState.Failed, Notice = "本次运行没有返回最终结果，请检查任务设置。" };
                }
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested)
            {
                result = run with { State = ReplyState.Canceled, Notice = "已停止本次运行。" };
            }
            catch (OperationCanceledException)
            {
                result = run with { State = ReplyState.Failed, Notice = "本次运行超时，请稍后重试。" };
            }
            catch (AssistantException error)
            {
                result = run with { State = ReplyState.Failed, Notice = error.Message };
            }
            catch (Exception error) when (error is IOException or InvalidDataException or UnauthorizedAccessException)
            {
                result = run with { State = ReplyState.Failed, Notice = "执行时无法读取数据或写入工作区，请检查连接或目录权限。" };
            }
            var completed = result with { FinishedAt = run.StartedAt + watch.Elapsed };
            Commit(_data with { Runs = _data.Runs.Select(item => item.Id == run.Id ? completed : item).ToArray() },
                preserveInMemory: true);
        }
        finally
        {
            _activeRun = null;
            _runStop = null;
            Notify(nameof(IsExecuting));
        }
    }

    private IReadOnlyList<ScheduledJob> ReplaceJob(ScheduledJob job) =>
        _data.Jobs.Select(existing => existing.Id == job.Id ? job : existing).ToArray();

    private bool Commit(AutomationData data, bool preserveInMemory = false)
    {
        var saved = true;
        try { _store.SaveAutomation(data); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Notice = "无法保存定时任务数据，请检查磁盘空间与工作区权限。";
            if (!preserveInMemory)
                return false;
            saved = false;
        }

        var previous = _data;
        _data = data;
        if (!ReferenceEquals(previous.Jobs, data.Jobs))
            Notify(nameof(Jobs));
        if (!ReferenceEquals(previous.Runs, data.Runs))
        {
            Notify(nameof(Runs));
            Notify(nameof(RecentRuns));
        }
        return saved;
    }
}
