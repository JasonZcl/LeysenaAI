using System.Globalization;

namespace LeysenaAI;

[Flags]
internal enum TaskKind
{
    All = 0, Chat = 1, Document = 2, Code = 4, Web = 8, Analysis = 16,
    File = 32, Image = 64, Tool = 128, Schedule = 256, Transfer = 512,
    Work = Document | Code | Web | Analysis | File | Image | Tool | Schedule | Transfer
}

internal enum TaskView { All, Active, Paused, Completed, Failed, Stopped, Partial, Skipped }

internal sealed class TaskCenterRow : ObservableModel
{
    private readonly WorkspaceSession _session;
    private readonly bool _latest;
    public TaskEntry? Entry { get; }
    public ChatMessage? Reply => Transfer == null ? Entry?.Reply : null;
    internal FileActivity? Transfer { get; }
    internal ChatMessage? Request { get; }
    public ScheduledRun? Run { get; }
    public ScheduledJob? Job { get; }
    public DateTimeOffset StartedAt => Transfer?.StartedAt ?? Run?.StartedAt ?? Reply!.CreatedAt;
    public ReplyState State => Transfer?.State ?? Run?.State ?? Reply!.State;
    public bool IsRunning => State == ReplyState.Running;
    public bool Paused => Reply != null && _session.IsTaskPaused(Reply);
    public bool Waiting => IsRunning && Reply?.IsAwaitingApproval == true;
    public string Title { get; }
    public TaskKind Kinds { get; }
    public TaskKind Primary { get; }
    public string Category { get; }

    internal TaskCenterRow(WorkspaceSession session, TaskEntry? entry, ChatMessage? request,
        ScheduledRun? run = null, ScheduledJob? job = null, bool latest = false, FileActivity? transfer = null)
    {
        _session = session;
        Entry = entry;
        Request = request;
        Run = run;
        Job = job;
        _latest = latest;
        Transfer = transfer;
        if (transfer != null)
        {
            Title = transfer.Title;
            Category = transfer.Category;
            Primary = TaskKind.File;
            Kinds = TaskKind.Transfer | TaskKind.File;
            return;
        }
        Kinds = Classify();
        Primary = Priority.First(kind => Kinds.HasFlag(kind));
        Category = Primary switch
        {
            TaskKind.Schedule => "定时任务",
            TaskKind.Code => Reply?.CodeMode switch
            {
                CodeRequestMode.Inspect => "代码检查",
                CodeRequestMode.Preview => "代码预览",
                _ => "项目代码"
            },
            TaskKind.Document => entry!.Title,
            TaskKind.Web => Reply?.Tool == ChatTool.Search ? "联网搜索" : "网页研究",
            TaskKind.Analysis => "数据分析",
            TaskKind.File => "文件处理",
            TaskKind.Image => "绘图与编辑",
            TaskKind.Tool => "智能工具",
            _ => "普通对话"
        };
        var title = run?.JobName ?? request?.Text.Trim();
        if (string.IsNullOrWhiteSpace(title))
            title = request?.Attachments.FirstOrDefault()?.Name ?? request?.Images.FirstOrDefault()?.Name ?? entry?.Conversation.Title;
        if (string.IsNullOrWhiteSpace(title)) title = Category;
        var end = title.AsSpan().IndexOfAny('\r', '\n');
        if (end > 0) title = title[..end];
        Title = title.Length > 140 ? title[..(char.IsHighSurrogate(title[139]) ? 139 : 140)] + "…" : title;
    }

    private static readonly TaskKind[] Priority = [TaskKind.Schedule, TaskKind.Code, TaskKind.Document,
        TaskKind.Image, TaskKind.Analysis, TaskKind.Web, TaskKind.Tool, TaskKind.File, TaskKind.Chat];

    private TaskKind Classify()
    {
        var result = Run == null ? TaskKind.All : TaskKind.Schedule;
        if (Reply is not { } reply) return result;
        if (reply.IsCodeSuggestion || reply.CodeMode != CodeRequestMode.Chat) result |= TaskKind.Code;
        if (reply.Workflow.HasValue || reply.Artifact != null) result |= TaskKind.Document;
        if (reply.Tool == ChatTool.Image || reply.PictureId != null) result |= TaskKind.Image;
        if (reply.Tool == ChatTool.Auto) result |= TaskKind.Tool;
        if (reply.Tool == ChatTool.Analyze || reply.Downloads.Count > 0 || reply.Usage.Any(u => u.Containers > 0))
            result |= TaskKind.Analysis;
        if (reply.Tool == ChatTool.Search || reply.ReadsWebPages || reply.Sources.Count > 0 ||
            reply.Usage.Any(u => u.Searches > 0) || reply.Notice is { } note && note.StartsWith("已读取 ", StringComparison.Ordinal) &&
            note.Contains("个网页", StringComparison.Ordinal))
            result |= TaskKind.Web;
        if (Request is { Attachments.Count: > 0 } or { Images.Count: > 0 } || reply.Downloads.Count > 0)
            result |= TaskKind.File;
        return result == TaskKind.All ? TaskKind.Chat : result;
    }

    public TaskView View => State switch
    {
        ReplyState.Running => Paused ? TaskView.Paused : TaskView.Active,
        ReplyState.Canceled => TaskView.Stopped,
        ReplyState.Skipped => TaskView.Skipped,
        ReplyState.Partial => TaskView.Partial,
        ReplyState.Failed => TaskView.Failed,
        _ => TaskView.Completed
    };
    public string Status => Waiting ? "等待批准" : Paused ? "已暂停" : Run?.StatusLabel ?? ChatMessage.LabelFor(State);
    public string OpenLabel => this switch
    {
        { Transfer.DocumentId: not null } => "查看资料",
        { Transfer.Download: not null } => "原对话",
        { Waiting: true } => "去批准",
        { HasDocument: true } => "查看文档",
        { Reply.HasPicture: true } => "查看图片",
        { Reply.Downloads.Count: > 0 } => "查看文件",
        { Primary: TaskKind.Code, State: ReplyState.Failed or ReplyState.Canceled } => "回到项目",
        _ => "查看对话"
    };
    public bool CanOpen => Entry != null || Transfer?.DocumentId is { } id && _session.Library.Find(id) != null;
    public bool CanPause => Reply != null && _session.CanPauseTask(Reply);
    public string PauseLabel => Paused ? "继续" : "暂停";
    public bool CanStop => this switch
    {
        { Transfer: { } item } => item.CanStop,
        { Run: { } run } => IsRunning && _session.Automation.CanCancelRun(run.Id),
        { Reply: { } reply } => _session.CanStopTask(reply),
        _ => false
    };
    public bool CanRetry => Run == null ? Reply?.CanRetry == true && Request != null && !Kinds.HasFlag(TaskKind.Code) :
        Job != null && State is ReplyState.Failed or ReplyState.Canceled or ReplyState.Skipped or ReplyState.Partial;
    public string RetryLabel => CanRetry && Job != null && (Job.WebSearch || StockBriefing.Matches(Job.Prompt)) ? "联网重试" : "重试";
    public string RetryHint => Run == null ? "使用原会话当前模型和原请求重新执行" : "按当前计划配置立即执行一次，保留本条记录";
    public bool CanTogglePlan => _latest && Job is { Status: ScheduleStatus.Enabled or ScheduleStatus.Paused };
    public string PlanLabel => Job?.Enabled == true ? "暂停计划" : "恢复计划";
    public bool HasDocument => Entry?.Reply.Artifact != null && !Waiting;
    public bool CanStart => _session.IsIdle && !_session.Automation.IsExecuting;
    public string Model => Reply?.DisplayModel ?? "";
    public string TimeLabel => StartedAt.LocalDateTime.ToString(StartedAt.LocalDateTime.Date == DateTime.Today
        ? "'今天' HH:mm" : StartedAt.LocalDateTime.Year == DateTime.Today.Year ? "M月d日 HH:mm" : "yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture);
    public string Details => string.Join("   ·   ", new[] { Category, TimeLabel, Duration,
        Reply?.UsageLabel, Transfer != null ? "本次启动" : Model }.Where(s => !string.IsNullOrWhiteSpace(s)));
    public string DetailHint => string.Join("\n", new[] { Details, Entry?.Conversation.Title, Reply?.UsageDetail }
        .Where(s => !string.IsNullOrWhiteSpace(s)));
    public string Duration
    {
        get
        {
            if (!IsRunning && Run?.FinishedAt != null) return Run.DurationLabel;
            var seconds = IsRunning ? (long)(DateTimeOffset.Now - StartedAt).TotalSeconds :
                (Transfer?.ElapsedMilliseconds ?? Reply?.ElapsedMilliseconds) is >= 0 and var elapsed ? elapsed / 1000 : -1;
            if (seconds < 0) return "";
            if (seconds == 0) return "< 1 秒";
            return seconds >= 3600 ? $"{seconds / 3600} 小时 {seconds / 60 % 60} 分" :
                seconds >= 60 ? $"{seconds / 60} 分 {seconds % 60} 秒" : $"{seconds} 秒";
        }
    }

    public string Progress
    {
        get
        {
            if (Transfer != null) return Transfer.Notice;
            if (Waiting) return "请回到对话，检查并批准本次操作。";
            if (!IsRunning) return State == ReplyState.Complete ? "" : Run?.Notice ?? Reply?.Notice ?? "";
            if (Paused) return "已暂停本地接收，服务商可能继续生成和计费。长时间暂停可能超时。";
            var step = Reply?.Steps.FirstOrDefault(s => s.State == StepState.Running);
            var stage = step == null ? "" : $"第 {Reply!.Steps.TakeWhile(s => s != step).Count() + 1}/{Reply.Steps.Count} 步 · ";
            var detail = Reply?.Notice;
            if (string.IsNullOrWhiteSpace(detail))
                detail = step?.Label ?? (Reply == null ? "正在执行定时任务…" : "正在生成回复…");
            return stage + detail;
        }
    }
    public bool ShowProgress => Progress.Length > 0;
    public bool ShowActivity => IsRunning && !Paused && !Waiting;

    internal bool Matches(TaskKind kind, string query)
    {
        if (kind != TaskKind.All && (Kinds & kind) == 0) return false;
        if (query.Length == 0) return true;
        bool Contains(string? value) => value?.Contains(query, StringComparison.OrdinalIgnoreCase) == true;
        return Contains(Title) || Contains(Category) || Contains(Entry?.Conversation.Title) ||
            Contains(Entry?.Conversation.SidebarLocation) || Contains(Model) || Contains(Reply?.Artifact?.FileName) ||
            Contains(Request?.Text) || Contains(Run?.Notice ?? Reply?.Notice) ||
            Request?.Attachments.Any(a => Contains(a.Name)) == true || Request?.Images.Any(a => Contains(a.Name)) == true;
    }

    internal void Tick() => Notify("");
}
