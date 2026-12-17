using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Windows.Threading;
using LeysenaAI;

internal static partial class Checks
{
    // Deliver a first chunk, then hold an in-flight read until the UI pauses it.
    private sealed class PauseBody(string first, string last) : MemoryStream(Encoding.UTF8.GetBytes(first + last))
    {
        private readonly int _boundary = Encoding.UTF8.GetByteCount(first);
        public readonly TaskCompletionSource Waiting = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public readonly TaskCompletionSource Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public readonly TaskCompletionSource Delivered = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken token = default)
        {
            if (Position < _boundary)
                return await base.ReadAsync(buffer[..Math.Min(buffer.Length, _boundary - (int)Position)], token);
            Waiting.TrySetResult();
            await Release.Task.WaitAsync(token);
            var count = await base.ReadAsync(buffer, token);
            Delivered.TrySetResult();
            return count;
        }
    }

    private sealed class PauseHandler : HttpMessageHandler
    {
        public int Requests;
        public PauseBody Body = null!;
        public string Type = "text/event-stream";
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Requests++;
            var content = new StreamContent(Body);
            content.Headers.ContentType = new MediaTypeHeaderValue(Type);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = content });
        }
    }

    private static async Task TaskPauseChecks(string root)
    {
        var handler = new PauseHandler();
        using var session = new WorkspaceSession(new WorkspaceStore(Path.Combine(root, "pause-task"), handler));
        session.SaveModel(new ModelSettings { Provider = ModelProvider.Compatible, PresetId = "custom",
            Model = "text", BaseUrl = "https://gateway.example/v1", ApiKey = "fixture" }, true);
        var deadline = TimeSpan.FromSeconds(5);
        const string first = """data: {"choices":[{"delta":{"content":"第一段"}}]}""" + "\n\n";
        const string last = """data: {"choices":[{"delta":{"content":"第二段"},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":3}}""" + "\n\n";

        async Task<(Task Pending, ChatMessage Reply)> SendThenPause(PauseBody body)
        {
            handler.Body = body;
            session.Current.Draft = "请分两段解释这个问题。";
            var pending = session.SendAsync();
            await body.Waiting.Task.WaitAsync(deadline);
            var reply = session.Current.Messages.Last();
            var originalText = reply.Text;
            Verify(session.CanPauseTask(reply) && session.ToggleTaskPause(reply) && session.IsTaskPaused(reply),
                "manual generation enters paused state");
            body.Release.SetResult();
            await body.Delivered.Task.WaitAsync(deadline);
            await Dispatcher.Yield(DispatcherPriority.Background);
            Verify(!pending.IsCompleted && reply.State == ReplyState.Running && reply.Text == originalText &&
                reply.Artifact == null && !session.IsIdle, "paused reply holds new data and document writes");
            return (pending, reply);
        }

        session.UseWorkflow(WorkflowKind.Document);
        var (document, saved) = await SendThenPause(new PauseBody(first, last));
        Verify(saved.Text == "第一段" && session.ToggleTaskPause(saved), "resume existing stream after the first event");
        await document.WaitAsync(deadline);
        Verify(saved.State == ReplyState.Complete && saved.Artifact != null && saved.Text == "第一段第二段" &&
            saved.Usage is [{ Total: 5 }] && handler.Requests == 1 && session.IsIdle && !session.CanPauseTask(saved),
            "resuming never resubmits, double counts usage or truncates the document");

        session.UseWorkflow(null);
        handler.Type = "application/json";
        var (chat, stopped) = await SendThenPause(new PauseBody("", """{"choices":[{"message":{"content":"已返回"}}]}"""));
        Verify(!session.ToggleTaskPause(saved) && !session.StopTask(saved) && session.IsTaskPaused(stopped) &&
            session.StopTask(stopped), "stale task controls cannot target a different reply");
        await chat.WaitAsync(deadline);
        Verify(stopped.State == ReplyState.Canceled && stopped.Text.Length == 0 && session.IsIdle &&
            !session.IsTaskPaused(stopped) && handler.Requests == 2, "stop wakes a paused JSON response without replay");

        handler.Type = "text/event-stream";
        var (broken, interrupted) = await SendThenPause(new PauseBody(first, ": disconnected\n\n"));
        Verify(session.ToggleTaskPause(interrupted), "resume interrupted stream");
        await broken.WaitAsync(deadline);
        Verify(interrupted.State == ReplyState.Failed && interrupted.Notice.Contains("断开") &&
            interrupted.Text == "第一段" && handler.Requests == 3, "a broken stream is reported without replay");
        var pause = new ReplyPause();
        using var tail = new PauseBody(
            """data: {"choices":[{"delta":{"content":"正文"},"finish_reason":"stop"}]}""" + "\n\n",
            """data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":1}}""" + "\n\n");
        var meter = new ModelExchange(session.Settings, "聊天", _ => { }) { Pause = pause };
        var reading = ModelStream.ReadAsync(tail, ModelProvider.Compatible, false, _ => { }, default, "", meter);
        await tail.Waiting.Task.WaitAsync(deadline);
        pause.Toggle();
        tail.Release.SetResult();
        await tail.Delivered.Task.WaitAsync(deadline);
        // Delivered signals a byte read. ModelStream may still be parsing the usage event.
        using (var timeout = new CancellationTokenSource(deadline))
            while (!meter.HasUsage && !reading.IsCompleted && !timeout.IsCancellationRequested)
                await Task.Delay(10);
        Verify(meter.HasUsage && !reading.IsCompleted, "pause does not suppress the trailing usage event");
        pause.Toggle();
        Verify(await reading.WaitAsync(deadline) == "正文", "the UI finishes only after resuming");
        foreach (var protectedReply in new[]
        {
            new ChatMessage { IsCodeSuggestion = true, State = ReplyState.Failed },
            new ChatMessage { ScheduledRunId = Guid.NewGuid(), State = ReplyState.Failed },
            new ChatMessage { IsScheduleNote = true, State = ReplyState.Canceled }
        })
        {
            session.Current.Messages.Add(new ChatMessage { IsUser = true, Text = "不可作为普通对话重试" });
            session.Current.Messages.Add(protectedReply);
            await session.RetryAsync(protectedReply);
            Verify(session.Current.Messages.Last() == protectedReply && handler.Requests == 3,
                "code and scheduled work cannot be replayed through the normal chat retry path");
        }
        Console.WriteLine("Verified pausing, resuming, stopping and disconnection during live task responses.");
    }
}
