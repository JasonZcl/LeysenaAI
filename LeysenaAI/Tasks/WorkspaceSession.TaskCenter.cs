using System.ComponentModel;
using System.Diagnostics;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    private long _taskStart;
    internal FileActivityLog Transfers => _store.Transfers;
    public bool HasActiveTask => _activeReply != null || Automation.IsExecuting ||
        Transfers.Items.Any(transfer => transfer.State == ReplyState.Running);
    public string ActiveTaskLabel => _activeReply is { } reply && IsTaskPaused(reply) ? "已暂停" :
        _activeReply?.IsAwaitingApproval == true ? "待批准" : "进行中";

    private void TrackTask(Conversation conversation, ChatMessage request, ChatMessage reply)
    {
        _taskStart = Stopwatch.GetTimestamp();
        reply.PropertyChanged += ActiveTaskChanged;
        if (request.Workflow != null)
        {
            reply.PropertyChanged += TaskReply_Changed;
            _documentTasks.Insert(0, new TaskEntry(conversation, reply));
            RefreshTaskViews();
        }
        NotifyTaskActivity();
    }

    private void FinishTask(ChatMessage reply)
    {
        reply.ElapsedMilliseconds = (long)Stopwatch.GetElapsedTime(_taskStart).TotalMilliseconds;
        reply.PropertyChanged -= ActiveTaskChanged;
    }

    private void ActiveTaskChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(ChatMessage.IsAwaitingApproval)) Notify(nameof(ActiveTaskLabel));
    }

    private void NotifyTaskActivity()
    {
        Notify(nameof(HasActiveTask));
        Notify(nameof(ActiveTaskLabel));
    }

    private void ScheduleActivityChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(ScheduledTasks.IsExecuting)) NotifyTaskActivity();
    }

    // Build only while the page is open. Conversations and schedule history remain the source of truth.
    internal TaskCenterRow[] TaskRows()
    {
        var rows = new List<TaskCenterRow>();
        var deliveries = new Dictionary<Guid, (TaskEntry? Entry, ChatMessage? Request)>();
        var files = new Dictionary<SandboxFile, TaskEntry>();
        var exports = new Dictionary<ChatMessage, TaskEntry>();
        var hasTransfers = Transfers.Items.Count != 0;
        foreach (var conversation in History)
        {
            ChatMessage? previous = null;
            foreach (var message in conversation.Messages)
            {
                if (!message.IsUser)
                {
                    if (hasTransfers)
                    {
                        if (message.Artifact != null) exports[message] = new TaskEntry(conversation, message);
                        foreach (var file in message.Downloads)
                            if (file != null) files.TryAdd(file, new TaskEntry(conversation, message));
                    }
                    var request = !message.IsScheduleNote && previous is { IsUser: true, IsScheduleNote: false } ? previous : null;
                    if (message.ScheduledRunId is { } runId)
                        deliveries.TryAdd(runId, (new TaskEntry(conversation, message), request));
                    else if (!message.IsScheduleNote && !message.IsScheduleConfirmation && !message.HasScheduleChoices)
                        rows.Add(new TaskCenterRow(this, new TaskEntry(conversation, message), request));
                }
                previous = message;
            }
        }

        // A scheduled run may have no reply (e.g. a missing connection), or one delivered
        // into an unrelated conversation. Only the run log determines which entries exist.
        var jobs = Automation.Jobs.ToDictionary(job => job.Id);
        var seen = new HashSet<Guid>();
        foreach (var run in Automation.Runs.OrderByDescending(r => r.StartedAt))
        {
            var delivery = deliveries.GetValueOrDefault(run.Id);
            if (run.ConversationId is { } target && target != delivery.Entry?.Conversation.Id) delivery = default;
            rows.Add(new TaskCenterRow(this, delivery.Entry, delivery.Request, run, jobs.GetValueOrDefault(run.JobId), seen.Add(run.JobId)));
        }
        foreach (var transfer in Transfers.Items)
        {
            var source = transfer.Source != null ? exports.GetValueOrDefault(transfer.Source) :
                transfer.Download != null ? files.GetValueOrDefault(transfer.Download) : null;
            rows.Add(new TaskCenterRow(this, source, null, transfer: transfer));
        }
        return rows.OrderByDescending(r => r.IsRunning).ThenByDescending(r => r.StartedAt).ToArray();
    }

    internal async Task RetryTaskAsync(TaskCenterRow row)
    {
        if (!IsIdle || Automation.IsExecuting || !row.CanRetry) return;
        if (row.Run is { } run)
        {
            if (Automation.Runs.Any(item => item.Id == run.Id && item.JobId == run.JobId) &&
                Automation.Jobs.FirstOrDefault(item => item.Id == run.JobId) is { } current)
                await Automation.RunNowAsync(current);
            return;
        }
        if (row.Entry is not { } task || !History.Contains(task.Conversation) || !task.Reply.CanRetry) return;
        var index = task.Conversation.Messages.IndexOf(task.Reply);
        if (index < 1 || task.Conversation.Messages[index - 1] != row.Request) return;
        OpenConversation(task.Conversation);
        await RetryAsync(task.Reply);
    }
}
