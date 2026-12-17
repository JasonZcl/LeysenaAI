namespace LeysenaAI;

// One gate per manual reply, shared by the model calls in its tool chain. A
// pause never cancels or replays a request, and never disables its deadline.
internal sealed class ReplyPause
{
    private TaskCompletionSource? _resume;
    public bool IsPaused => _resume != null;

    public void Toggle()
    {
        if (_resume is { } pending)
        {
            _resume = null;
            pending.TrySetResult();
        }
        else _resume = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    public async ValueTask WaitAsync(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        while (_resume is { } pending)
            await pending.Task.WaitAsync(token);
    }
}
