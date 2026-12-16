using System.ComponentModel;

namespace LeysenaAI;

// View state only. A confirmation must never survive navigation, a changed job or a restart.
public sealed class ChatScheduleCard : ObservableModel
{
    internal ChatScheduleCard(Guid ownerId, ScheduledJob job, bool panel, bool showHeading)
    {
        OwnerId = ownerId;
        Job = job;
        InPanel = panel;
        ShowHeading = showHeading;
    }

    internal Guid OwnerId { get; }
    public ScheduledJob Job { get; }
    public bool InPanel { get; }
    public bool ShowHeading { get; }
    public string ScheduleLabel => $"{Job.RepeatLabel} · {(Job.Enabled ? Job.NextLabel : Job.StatusLabel)}";
    public string DeleteQuestion => $"删除「{Job.Name}」？任务将停止运行，已有消息和运行记录会保留。";
    private bool _confirming;
    public bool Confirming { get => _confirming; internal set => Set(ref _confirming, value); }
}

internal sealed partial class WorkspaceSession
{
    private ChatScheduleCard? _pendingRemoval;
    internal IReadOnlyList<ChatScheduleCard> ChatPlans { get; private set; } = [];

    private void ScheduleOwnershipChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(ScheduledTasks.Jobs)) RefreshScheduleCards();
    }

    private void RefreshScheduleCards()
    {
        if (!IsWorkbench)
        {
            CancelScheduleRemoval();
            ChatPlans = [];
            return;
        }
        var owner = Current;
        var ids = Automation.JobIdsFor(owner);
        var jobs = Automation.Jobs.ToDictionary(j => j.Id);
        if (_pendingRemoval is { } pending && (pending.OwnerId != owner.Id || !ids.Contains(pending.Job.Id) ||
            !ReferenceEquals(jobs.GetValueOrDefault(pending.Job.Id), pending.Job)))
            CancelScheduleRemoval();

        ChatPlans = CardsFor(ChatPlans, Automation.Jobs.Where(j => ids.Contains(j.Id)), panel: true, showHeading: true);
        foreach (var message in owner.Messages)
        {
            if (message.ScheduleChoices is { Length: > 0 } choices)
                message.ScheduleChoicesExpired = choices.Any(c => !jobs.TryGetValue(c.JobId, out var job) || !c.Matches(job));
            if (!message.IsScheduleConfirmation) continue;
            Guid[] references = message.ScheduledJobId is { } id ? [id] : message.ScheduleBatchIds!;
            var linked = references.Where(ids.Contains).Distinct().Select(key => jobs[key]);
            var cards = CardsFor(message.ScheduleCards, linked, panel: false, showHeading: references.Length > 1);
            message.ScheduleCards = cards;
            message.ScheduleDisplayText = cards.Count switch
            {
                0 when references.Length == 1 && jobs.TryGetValue(references[0], out var moved)
                    => $"「{moved.Name}」已解除绑定。此会话不再接收后续结果。",
                0 when references.Any(jobs.ContainsKey) => "已解除绑定。此会话不再接收该任务的运行结果。",
                0 => "定时任务已删除。已有消息和运行记录已保留。",
                _ when references.Length > 1 && cards.Count < references.Length => $"此会话仍绑定 {cards.Count} 个定时任务。",
                _ => message.Text
            };
        }

        IReadOnlyList<ChatScheduleCard> CardsFor(IReadOnlyList<ChatScheduleCard> existing, IEnumerable<ScheduledJob> selected,
            bool panel, bool showHeading)
        {
            var next = selected.Select(job => existing.FirstOrDefault(card =>
                card.OwnerId == owner.Id && ReferenceEquals(card.Job, job)) ??
                new ChatScheduleCard(owner.Id, job, panel, showHeading)).ToArray();
            return existing.SequenceEqual(next) ? existing : next;
        }
    }

    internal bool CanManageSchedule(ChatScheduleCard card) =>
        IsWorkbench && Current.Id == card.OwnerId &&
        Automation.Jobs.Any(job => ReferenceEquals(job, card.Job)) && Automation.JobIdsFor(Current).Contains(card.Job.Id);

    internal void RequestScheduleRemoval(ChatScheduleCard card)
    {
        if (!CanManageSchedule(card)) return;
        CancelScheduleRemoval();
        _pendingRemoval = card;
        card.Confirming = true;
    }

    internal void CancelScheduleRemoval()
    {
        if (_pendingRemoval != null) _pendingRemoval.Confirming = false;
        _pendingRemoval = null;
    }

    internal void ConfirmScheduleRemoval(ChatScheduleCard card, ChatMessage? submitted = null)
    {
        if (!ReferenceEquals(_pendingRemoval, card) || !CanManageSchedule(card)) return;
        if (!IsIdle)
        {
            Notice = "请等当前回复结束后再删除任务。";
            return;
        }
        if (Automation.Runs.Any(run => run.JobId == card.Job.Id && run.State == ReplyState.Running))
        {
            Notice = "该任务正在运行，请等本次运行结束后再删除。";
            return;
        }
        if (!Automation.RemoveJobs(new HashSet<Guid> { card.Job.Id }))
        {
            Notice = Automation.Notice;
            return;
        }
        RecordScheduleMessage(submitted, ScheduleNote($"已删除定时任务「{card.Job.Name}」，不会再自动运行。"), "定时任务");
    }

    private bool TryManageScheduleRemoval(string input, ChatMessage? source)
    {
        var answer = input.TrimEnd('。', '！', '!').Trim();
        var pending = source == null ? _pendingRemoval : null;
        var confirm = pending != null && answer is "确认删除" or "确定删除";
        if (source == null && pending == null && answer is ("确认删除" or "确定删除") &&
            Current.Messages.LastOrDefault(m => m.ScheduledRunId == null) is { IsScheduleConfirmation: true })
        {
            Notice = "没有待确认的删除操作，请在当前任务卡片重新选择。";
            return true;
        }
        var cancel = pending != null && answer is "取消" or "取消删除" or "不删了";
        var request = ScheduleRemovalRequest.TryParse(input, out var name);
        if (!request && !confirm && !cancel)
        {
            if (pending != null) CancelScheduleRemoval();
            return false;
        }
        if (!IsIdle) { Notice = "请等当前任务结束后再试。"; return true; }
        var submitted = source == null ? new ChatMessage { IsUser = true, Text = input, IsScheduleNote = true } : null;
        if (source == null) Current.Draft = "";
        if (confirm)
        {
            ConfirmScheduleRemoval(pending!, submitted);
            return true;
        }
        CancelScheduleRemoval();
        if (cancel)
        {
            RecordScheduleMessage(submitted, ScheduleNote("已取消删除，任务保持不变。"), "定时任务");
            return true;
        }

        var candidates = ChatPlans.Where(card => name.Length == 0 ||
            string.Equals(name, card.Job.Name, StringComparison.OrdinalIgnoreCase)).ToArray();
        if (candidates.Length == 0)
        {
            RecordScheduleMessage(submitted, ScheduleNote(name.Length == 0
                ? "此会话没有绑定的定时任务。" : $"此会话没有绑定名为「{name}」的定时任务。"), "定时任务");
            return true;
        }
        var single = candidates.Length == 1 ? candidates[0].Job : null;
        var reply = new ChatMessage
        {
            Text = single == null ? "请选择要删除的定时任务。" : $"定时任务「{single.Name}」",
            IsScheduleNote = true, ScheduledJobId = single?.Id,
            ScheduleBatchIds = single == null ? candidates.Select(c => c.Job.Id).ToArray() : null
        };
        RecordScheduleMessage(submitted, reply, "定时任务");
        if (reply.ScheduleCards is [var only]) RequestScheduleRemoval(only);
        return true;
    }
}
