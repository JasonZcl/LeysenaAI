namespace LeysenaAI;

internal enum OperationApprovalMode { Ask, Automatic, FullAccess }

public sealed class OperationApproval
{
    private readonly TaskCompletionSource<bool> _decision = new(TaskCreationOptions.RunContinuationsAsynchronously);

    internal OperationApproval(string title, string detail, IReadOnlyList<string> targets)
    {
        Title = title;
        Detail = detail;
        Targets = targets;
    }

    public string Title { get; }
    public string Detail { get; }
    public IReadOnlyList<string> Targets { get; }

    internal Task<bool> WaitAsync(CancellationToken token) => _decision.Task.WaitAsync(token);
    internal void Decide(bool allow) => _decision.TrySetResult(allow);
}
