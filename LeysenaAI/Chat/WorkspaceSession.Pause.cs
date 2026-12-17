namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    private ChatMessage? _activeReply;
    private ReplyPause? _replyPause;
    private string _noticeBeforePause = "";
    internal event Action? TaskControlsChanged;

    internal bool CanStopTask(ChatMessage reply) =>
        ReferenceEquals(reply, _activeReply) && reply.State == ReplyState.Running && reply.ScheduledRunId == null &&
        _runCancellation is { IsCancellationRequested: false };

    internal bool StopTask(ChatMessage reply)
    {
        if (!CanStopTask(reply)) return false;
        Stop();
        return true;
    }

    internal bool CanPauseTask(ChatMessage reply) => CanStopTask(reply) && _replyPause != null;
    internal bool IsTaskPaused(ChatMessage reply) => CanPauseTask(reply) && _replyPause!.IsPaused;

    internal bool ToggleTaskPause(ChatMessage reply)
    {
        if (!CanPauseTask(reply) || _replyPause == null) return false;
        if (!_replyPause.IsPaused) _noticeBeforePause = reply.Notice;
        _replyPause.Toggle();
        reply.Notice = _replyPause.IsPaused ? "已暂停本地接收。服务商可能继续生成和计费，长时间暂停可能超时。" : _noticeBeforePause;
        TaskControlsChanged?.Invoke();
        return true;
    }
}
