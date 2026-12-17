namespace LeysenaAI;

// Only store the public labels displayed to the user. Never embed task prompts or model settings in chat.
public sealed record ScheduleBindingChoice(Guid JobId, int Number, string Name, string Timing, string Status, string Destination)
{
    // Empty means the default destination. Absent means an old card with no verifiable snapshot.
    public Guid? DestinationAtOffer { get; init; }
    internal bool Matches(ScheduledJob job) => JobId == job.Id && Name == job.Name && Timing == job.RepeatLabel &&
        DestinationAtOffer == job.DeliveryConversationId.GetValueOrDefault();
}

internal sealed partial class WorkspaceSession
{
    private bool TryManageScheduleDelivery(string input, ChatMessage? source)
    {
        if (input.Length is 0 or > 500) return false;
        if (TryManageScheduleRemoval(input, source)) return true;
        var previous = Current.Messages.LastOrDefault(message => message.ScheduledRunId == null);
        var pending = source == null && previous is { AwaitingScheduleChoice: true, HasScheduleChoices: true }
            ? previous.ScheduleChoices : null;
        var answer = input.TrimEnd('。', '！', '!', ' ').Trim();
        var cancel = pending != null && answer is "取消" or "取消绑定" or "算了" or "暂不绑定";
        var allChoices = pending != null && answer is "全部" or "所有" or "全选" or "全部绑定" or "绑定全部" or "都绑定" or "都要";
        var number = pending == null ? null : ScheduleBindingRequest.ChoiceNumber(answer);
        var picked = pending?.Where(c => number.HasValue ? c.Number == number :
            string.Equals(answer, c.Name, StringComparison.OrdinalIgnoreCase)).ToArray();
        var list = ScheduleBindingRequest.IsListRequest(input);
        var jobs = Automation.Jobs;
        var subject = ScheduleBindingRequest.ReadSubject(input);
        var named = subject != null || input.Contains("绑定", StringComparison.Ordinal)
            ? jobs.Where(job => ScheduleBindingRequest.Names(input, job.Name)).ToArray() : [];
        if (subject == null && named.Length == 0 && !list && !cancel && !allChoices && !number.HasValue && picked is not { Length: > 0 })
            return false;

        if (!IsIdle || Automation.IsExecuting)
        {
            Notice = "任务正在执行，请稍后再试。";
            return true;
        }

        var submitted = source == null ? new ChatMessage { IsUser = true, Text = input, IsScheduleNote = true } : null;
        if (source == null) Current.Draft = "";
        if (cancel)
            RecordScheduleMessage(submitted, ScheduleNote("已取消本次选择，原有任务保持不变。"), "定时任务");
        else if (list)
            OfferSchedules(submitted, choosing: false);
        else if (allChoices || number.HasValue || picked is { Length: > 0 })
        {
            if (!allChoices && picked is not { Length: 1 })
                OfferSchedules(submitted, prefix: "请按列表中的编号选择。");
            else
                BindOfferedSchedules(allChoices ? pending! : picked!, submitted);
        }
        else if (ScheduleBindingRequest.RefersToAll(input) && jobs.Count > 0)
            BindSchedules(jobs, submitted);
        else if (named.Length == 1)
            BindSchedules(named, submitted);
        else if (jobs.Count == 1 && subject != null && ScheduleBindingRequest.IsGeneric(subject))
            BindSchedules(jobs, submitted);
        else
            OfferSchedules(submitted);
        return true;
    }

    private static ChatMessage ScheduleNote(string text) => new() { IsScheduleNote = true, Text = text };

    private void OfferSchedules(ChatMessage? submitted, bool choosing = true, string prefix = "")
    {
        var jobs = Automation.Jobs;
        if (jobs.Count == 0)
        {
            var text = Automation.Notice.Contains("无法读取", StringComparison.Ordinal) ? Automation.Notice :
                "当前工作区没有已保存的定时任务。你可以直接发送「每天 9 点提醒我查看日程」来创建。";
            RecordScheduleMessage(submitted, ScheduleNote(text), "定时任务");
            return;
        }

        string Destination(ScheduledJob job)
        {
            if (job.DeliveryConversationId == null) return "默认去向";
            if (job.DeliveryConversationId == Current.Id) return "已绑定到这里";
            var target = History.FirstOrDefault(c => c.Id == job.DeliveryConversationId);
            return target == null ? "原会话不可用" : $"发往「{target.Title}」";
        }
        var choices = jobs.Select((job, i) => new ScheduleBindingChoice(job.Id, i + 1, job.Name, job.RepeatLabel, job.StatusLabel,
            Destination(job)) { DestinationAtOffer = job.DeliveryConversationId.GetValueOrDefault() }).ToArray();
        var prompt = choosing ? "请选择要绑定到当前会话的任务，也可以回复编号或「全部绑定」。" : "点击一项可将后续结果发到当前会话。";
        RecordScheduleMessage(submitted, new ChatMessage
        {
            Text = $"{prefix}找到 {jobs.Count} 个定时任务。{prompt}", IsScheduleNote = true,
            ScheduleChoices = choices, AwaitingScheduleChoice = choosing
        }, "定时任务");
    }

    internal void ChooseDelivery(ScheduleBindingChoice choice)
    {
        if (!Current.Messages.Any(m => m.ScheduleChoices?.Any(c => ReferenceEquals(c, choice)) == true)) return;
        if (!IsIdle || Automation.IsExecuting) { Notice = "任务正在执行，请稍后再试。"; return; }
        BindOfferedSchedules([choice], null);
    }

    internal void RefreshOfferedSchedules() => OfferSchedules(null, choosing: false);

    private void BindOfferedSchedules(ScheduleBindingChoice[] choices, ChatMessage? submitted)
    {
        var jobs = Automation.Jobs.Where(job => choices.Any(choice => choice.Matches(job))).ToArray();
        if (jobs.Length != choices.Length || jobs.Length == 0)
            OfferSchedules(submitted, prefix: "任务列表已变化，本次没有绑定。");
        else
            BindSchedules(jobs, submitted);
    }

    private void BindSchedules(IReadOnlyList<ScheduledJob> jobs, ChatMessage? submitted)
    {
        var current = Current;
        var single = jobs.Count == 1 ? jobs[0] : null;
        var title = single?.Name ?? "定时任务";
        // A new conversation must be recoverable before a persistent job ever points to it.
        if (current.Messages.Count == 0)
        {
            if (submitted == null || !RecordScheduleMessage(null, submitted, title)) return;
            submitted = null;
        }
        else if (_unsaved.Contains(current) && !Save(current)) return;

        var unchanged = jobs.All(job => job.DeliveryConversationId == current.Id);
        if (!Automation.BindDelivery(jobs.Select(job => job.Id).ToHashSet(), current.Id))
        {
            RecordScheduleMessage(submitted, ScheduleNote("未完成绑定。" + Automation.Notice), title);
            return;
        }
        var label = single == null ? $"{jobs.Count} 个定时任务" : $"「{single.Name}」";
        var summary = unchanged ? $"{label}已绑定到当前会话，无需重复绑定。" : $"已将{label}绑定到当前会话。";
        var detail = single == null ? "后续结果将发送到这里，原有执行时间和启停状态不变。" :
            $"{single.RepeatLabel} · {(single.Enabled && single.NextRunAt.HasValue ? single.NextLabel : single.StatusLabel)}";
        RecordScheduleMessage(submitted, new ChatMessage
        {
            Text = summary + "\n" + detail, ScheduledJobId = single?.Id,
            ScheduleBatchIds = single == null ? jobs.Select(job => job.Id).ToArray() : null, IsScheduleNote = true
        }, title);
    }

    private ScheduledRun ScheduleFailure(Conversation? target, ScheduledRun run, string notice)
    {
        var failure = run with { State = ReplyState.Failed, Notice = notice };
        return target == null ? failure : AppendScheduledNote(target, failure, new ChatMessage
        {
            ScheduledRunId = run.Id, ModelLabel = $"定时任务 · {run.JobName}", IsScheduleNote = true,
            State = ReplyState.Failed, Text = notice
        });
    }

    private ScheduledRun AppendScheduledNote(Conversation conversation, ScheduledRun result, ChatMessage message)
    {
        conversation.Messages.Add(message);
        UpdateHistory(conversation);
        if (ReferenceEquals(Current, conversation)) RefreshNavigation();
        Save(conversation);
        return ReportScheduledDelivery(conversation, result with { ConversationId = conversation.Id });
    }

    private ScheduledRun ReportScheduledDelivery(Conversation conversation, ScheduledRun result)
    {
        ScheduledMessageAdded?.Invoke(conversation);
        return !_unsaved.Contains(conversation) ? result : result with
        {
            State = result.State == ReplyState.Complete ? ReplyState.Partial : result.State,
            Notice = (result.Notice + " 结果暂时只保存在此窗口，请检查磁盘空间和工作区权限。").TrimStart()
        };
    }
}
