using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace LeysenaAI;

public enum ScheduleFrequency { Once, Daily, Weekdays, Weekly, Interval }

public sealed record ScheduledJob
{
    public Guid Id { get; init; } = Guid.NewGuid();
    public string Name { get; init; } = "";
    public string Prompt { get; init; } = "";
    public Guid ModelId { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ModelSelection? ModelSelection { get; init; }
    public WorkflowKind Workflow { get; init; }
    public ScheduleFrequency Frequency { get; init; }
    public int IntervalMinutes { get; init; } = 5;
    public DateOnly FirstDate { get; init; } = DateOnly.FromDateTime(DateTime.Today);
    public TimeOnly Time { get; init; } = new(9, 0);
    public IReadOnlyList<Guid> DocumentIds { get; init; } = [];
    public bool Enabled { get; init; } = true;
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

    [JsonIgnore]
    public string NextLabel => Enabled && NextRunAt is { } next
        ? $"下次运行  {next.ToLocalTime():yyyy-MM-dd HH:mm}"
        : NextRunAt == null ? "等待设置下次运行时间" : "已暂停";

    [JsonIgnore]
    public string StatusLabel => Enabled ? "已启用" : NextRunAt == null ? "已结束" : "已暂停";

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
    [JsonIgnore]
    public string StatusLabel => State switch
    {
        ReplyState.Complete => "已完成",
        ReplyState.Failed => "失败",
        ReplyState.Canceled => "已停止",
        ReplyState.Skipped => "已跳过",
        ReplyState.Partial => "部分完成",
        _ => "进行中"
    };

    [JsonIgnore]
    public string StartedLabel => $"{StartedAt.ToLocalTime():MM-dd HH:mm:ss} · {(Manual ? "手动运行" : "计划运行")}";

    [JsonIgnore]
    public bool CanOpen => ConversationId.HasValue;
}

internal sealed record AutomationData(IReadOnlyList<ScheduledJob> Jobs, IReadOnlyList<ScheduledRun> Runs)
{
    public static AutomationData Empty { get; } = new([], []);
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
    private readonly Func<ScheduledJob, ScheduledRun, Task<ScheduledRun>> _execute;
    private AutomationData _data = AutomationData.Empty;
    private ScheduledJob? _selectedJob;
    private bool _isExecuting;
    private string _notice = "";

    public ScheduledTasks(WorkspaceStore store, Func<ScheduledJob, ScheduledRun, Task<ScheduledRun>> execute,
        Func<ScheduledRun, ScheduledRun> recover)
    {
        _store = store;
        _execute = execute;
        try
        {
            var loaded = _store.LoadAutomation();
            if (loaded.Jobs == null || loaded.Runs == null ||
                loaded.Jobs.Any(job => job == null || job.Id == Guid.Empty || string.IsNullOrWhiteSpace(job.Name) ||
                    string.IsNullOrWhiteSpace(job.Prompt) || !Enum.IsDefined(job.Frequency) || !Enum.IsDefined(job.Workflow) ||
                    (job.Frequency == ScheduleFrequency.Interval && job.IntervalMinutes <= 0) ||
                    job.DocumentIds == null || job.DocumentIds.Count > TextAttachments.MaxCount) ||
                loaded.Runs.Any(run => run == null || run.Id == Guid.Empty))
                throw new InvalidDataException();

            _data = loaded;
            if (loaded.Runs.Any(run => run.State == ReplyState.Running))
                Commit(loaded with { Runs = loaded.Runs.Select(run => run.State == ReplyState.Running ? recover(run) : run).ToArray() },
                    preserveInMemory: true);
            SelectedJob = Jobs.FirstOrDefault();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        {
            Notice = "无法读取定时任务，原计划文件已保留。";
        }
    }

    public IReadOnlyList<ScheduledJob> Jobs => _data.Jobs;
    public IEnumerable<ScheduledRun> RecentRuns => _data.Runs.Take(60);

    public HashSet<Guid> JobIdsFor(Conversation conversation)
    {
        var ids = conversation.Messages.Where(message => message.ScheduledJobId.HasValue)
            .Select(message => message.ScheduledJobId!.Value).ToHashSet();
        var runIds = conversation.Messages.Where(message => message.ScheduledRunId.HasValue)
            .Select(message => message.ScheduledRunId!.Value).ToHashSet();
        foreach (var run in _data.Runs.Where(run => run.ConversationId == conversation.Id || runIds.Contains(run.Id)))
            ids.Add(run.JobId);
        return ids;
    }

    public IReadOnlyList<ScheduledRun> RunsFor(HashSet<Guid> jobs) =>
        _data.Runs.Where(run => jobs.Contains(run.JobId)).Take(60).ToArray();
    public bool HasJobs => Jobs.Count > 0;
    public bool HasRuns => _data.Runs.Count > 0;
    public ScheduledJob? SelectedJob
    {
        get => _selectedJob;
        set
        {
            if (Set(ref _selectedJob, value))
                Notify(nameof(HasSelection));
        }
    }
    public bool HasSelection => SelectedJob != null;
    public string Notice { get => _notice; set => Set(ref _notice, value); }
    public bool IsExecuting { get => _isExecuting; private set => Set(ref _isExecuting, value); }

    public bool SaveJob(ScheduledJob job)
    {
        var others = _data.Jobs.Where(existing => existing.Id != job.Id);
        if (!Commit(_data with { Jobs = others.Prepend(job).ToArray() }))
            return false;

        SelectedJob = job;
        Notice = "定时任务已保存。";
        return true;
    }

    public void Toggle(ScheduledJob job)
    {
        if (!job.Enabled && job.NextRunAt == null)
        {
            Notice = "请先编辑单次任务的执行时间。";
            return;
        }

        var edited = job with { Enabled = !job.Enabled };
        if (Commit(_data with { Jobs = ReplaceJob(edited) }))
            Notice = edited.Enabled ? "已启用定时任务。" : "已暂停后续运行。";
    }

    public void Remove(ScheduledJob job)
    {
        if (Commit(_data with { Jobs = _data.Jobs.Where(existing => existing.Id != job.Id).ToArray() }))
            Notice = "已移除计划，运行记录仍可查看。";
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
        IsExecuting ? Task.CompletedTask : RunAsync(job, DateTimeOffset.UtcNow, manual: true);

    private async Task RunAsync(ScheduledJob job, DateTimeOffset now, bool manual)
    {
        var run = new ScheduledRun(Guid.NewGuid(), job.Id, job.Name, now, manual, ReplyState.Running, "", null);
        var claim = _data with { Runs = _data.Runs.Prepend(run).ToArray() };
        if (!manual)
        {
            var next = ScheduleTime.NextAfter(job, now);
            claim = claim with { Jobs = ReplaceJob(job with { NextRunAt = next, Enabled = next.HasValue }) };
        }

        // Store the claimed occurrence before making a model request.
        if (!Commit(claim))
            return;

        IsExecuting = true;
        Notice = "";
        try
        {
            var completed = await _execute(job, run);
            Commit(_data with { Runs = _data.Runs.Select(item => item.Id == run.Id ? completed : item).ToArray() },
                preserveInMemory: true);
        }
        finally { IsExecuting = false; }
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

        var selectedId = SelectedJob?.Id;
        _data = data;
        Notify(nameof(Jobs));
        Notify(nameof(RecentRuns));
        Notify(nameof(HasJobs));
        Notify(nameof(HasRuns));
        SelectedJob = Jobs.FirstOrDefault(job => job.Id == selectedId) ?? Jobs.FirstOrDefault();
        return saved;
    }
}
