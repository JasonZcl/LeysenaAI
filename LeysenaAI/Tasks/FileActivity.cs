using System.Diagnostics;
using System.IO;

namespace LeysenaAI;

// Session-only references let the task center open the originating reply or library item.
// A destination path, file contents and credentials never enter this log.
internal sealed class FileActivityLog
{
    private readonly List<FileActivity> _items = [];
    internal IReadOnlyList<FileActivity> Items => _items;
    internal event Action? Changed;

    internal FileActivity Start(string title, string category, string notice, ChatMessage? source = null,
        SandboxFile? download = null)
    {
        var item = new FileActivity(Path.GetFileName(title), category, notice, source, download, Publish);
        _items.Insert(0, item);
        Publish();
        return item;
    }

    private void Publish()
    {
        var finished = 0;
        _items.RemoveAll(item => item.State != ReplyState.Running && ++finished > 60);
        Changed?.Invoke();
    }
}

internal sealed class FileActivity : IDisposable
{
    private readonly long _start = Stopwatch.GetTimestamp();
    private readonly CancellationTokenSource _stop = new();
    private readonly Action _publish;

    internal FileActivity(string title, string category, string notice, ChatMessage? source, SandboxFile? download, Action publish)
    {
        Title = title;
        Category = category;
        Notice = notice;
        Source = source;
        Download = download;
        Token = _stop.Token;
        _publish = publish;
    }

    internal string Title { get; }
    internal string Category { get; }
    internal DateTimeOffset StartedAt { get; } = DateTimeOffset.Now;
    internal long? ElapsedMilliseconds { get; private set; }
    internal ReplyState State { get; private set; } = ReplyState.Running;
    internal string Notice { get; private set; }
    internal bool CanStop => State == ReplyState.Running && !Token.IsCancellationRequested;
    internal Guid? DocumentId { get; private set; }
    internal ChatMessage? Source { get; }
    internal SandboxFile? Download { get; }
    internal CancellationToken Token { get; }

    internal void Report(string notice, Guid? documentId = null)
    {
        if (State != ReplyState.Running) return;
        if (documentId.HasValue) DocumentId = documentId;
        if (!Token.IsCancellationRequested) Notice = notice;
    }

    internal bool Stop()
    {
        if (!CanStop) return false;
        Notice = "正在停止…";
        _stop.Cancel();
        if (State == ReplyState.Running) _publish();
        return true;
    }

    internal void Finish(ReplyState state, string notice)
    {
        if (State != ReplyState.Running) return;
        State = state;
        Notice = notice;
        ElapsedMilliseconds = (long)Stopwatch.GetElapsedTime(_start).TotalMilliseconds;
        _stop.Dispose();
        _publish();
    }

    public void Dispose()
    {
        if (State != ReplyState.Running) return;
        if (Token.IsCancellationRequested) Finish(ReplyState.Canceled, "操作已停止。");
        else Finish(ReplyState.Failed, "文件操作未完成。");
    }
}
