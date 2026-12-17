using System.Diagnostics;
using System.IO;
using System.Text;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    private async Task<ChatMessage> RunAsync(Conversation conversation, ChatMessage request, ModelSettings settings,
        ScheduledRun? schedule = null, int? historyEnd = null, CodeTurn? code = null, ScheduledJob? deliveryJob = null,
        CancellationToken scheduledCancellation = default)
    {
        var plan = PlanTools(settings, request.Tool, request.SearchService, request.Images.Count > 0);
        using var cancellation = scheduledCancellation.CanBeCanceled
            ? CancellationTokenSource.CreateLinkedTokenSource(scheduledCancellation) : new CancellationTokenSource();
        _runningConversation = conversation;
        _runCancellation = cancellation;
        if (deliveryJob == null)
        {
            if (ReferenceEquals(conversation, Current) && !HasSelectedConnection)
                conversation.ModelSelection = CurrentModelSelection;
            conversation.ModelId = settings.Id;
        }

        var history = HistoryForRequest(conversation, historyEnd, schedule, code);
        var workflow = request.Workflow is { } kind ? OfficeWorkflows.Get(kind) : null;
        var modelLabel = settings.Model;
        if (deliveryJob != null)
            modelLabel = $"定时任务 · {deliveryJob.Name} · {settings.Model}";
        else if (request.Tool == ChatTool.Image)
            modelLabel = plan.Steps[0].Service.Model;
        var reply = CreateReply(request, modelLabel, code, workflow, schedule, deliveryJob != null);
        _activeReply = reply;
        StartReply(conversation, request, reply, schedule, workflow);

        var streamText = new StringBuilder();
        var paintTimer = Stopwatch.StartNew();
        try
        {
            await Task.Yield();
            cancellation.Token.ThrowIfCancellationRequested();
            if (workflow != null)
            {
                reply.Steps[0].State = StepState.Complete;
                reply.Steps[1].State = StepState.Running;
                reply.Notice = "正在生成文档…";
            }

            if (request.Tool != ChatTool.None && schedule == null &&
                !await ConfirmToolAsync(conversation, request, settings, plan, reply, cancellation.Token))
            {
                FinishInterrupted(reply, ReplyState.Canceled, "已取消本次工具调用。");
                return reply;
            }
            if (request.Tool == ChatTool.Image)
            {
                await GenerateImageAsync(request, plan.Steps[0].Service, reply, cancellation.Token);
                return reply;
            }
            var pages = schedule == null && request.Tool == ChatTool.None
                ? await PrepareWebSourcesAsync(request, reply, cancellation.Token) : [];
            if (pages == null)
            {
                FinishInterrupted(reply, ReplyState.Canceled, "已取消网页读取。");
                return reply;
            }

            var input = code == null ? null : await PrepareCodeInputAsync(code, request, settings, history, reply, cancellation.Token);
            var modelRequest = BuildModelRequest(request, input, pages);
            var codeInstructions = code?.Mode switch
            {
                null => null,
                CodeRequestMode.Inspect => CodeProposal.InspectInstructions,
                _ => CodeProposal.Instructions
            };
            var activity = ActivityLabel(request, schedule, code);
            var projectId = deliveryJob == null ? conversation.ProjectId : deliveryJob.ProjectId;
            if (schedule == null && (code == null || code.Mode == CodeRequestMode.Inspect))
            {
                _replyPause = new ReplyPause();
                TaskControlsChanged?.Invoke();
            }
            var (text, toolStatus) = await RunWithToolsAsync(settings, history, modelRequest, reply, plan, AddDelta,
                schedule?.StartedAt, codeInstructions, ProjectContextFor(projectId, conversation.Id, request),
                pages.Length > 0, activity, cancellation.Token);
            if (_replyPause != null)
            {
                await _replyPause.WaitAsync(cancellation.Token);
                _replyPause = null;
                TaskControlsChanged?.Invoke();
            }
            cancellation.Token.ThrowIfCancellationRequested();
            if (code is { Mode: not CodeRequestMode.Inspect } && input != null)
                await ApplyCodeResponseAsync(code, input, text, reply, pages.Length > 0, cancellation.Token);
            else
            {
                reply.Text = text;
                reply.Notice = pages.Length > 0 ? $"已读取 {pages.Length} 个网页。" : toolStatus;
            }
            if (workflow != null)
                await SaveWorkflowDocumentAsync(reply, workflow, text, toolStatus, cancellation.Token);

            if (reply.State == ReplyState.Running)
                reply.State = ReplyState.Complete;
        }
        catch (OperationCanceledException)
        {
            FinishInterrupted(reply, ReplyState.Canceled, "生成已停止。");
        }
        catch (AssistantException error)
        {
            reply.IsOpenAiCreditIssue = error.IsOpenAiCreditIssue;
            reply.IsPlanError = error.IsPlanError;
            FinishInterrupted(reply, ReplyState.Failed, error.Message);
        }
        catch (InvalidDataException error) when (code != null)
        {
            FinishInterrupted(reply, ReplyState.Failed, error.Message);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            FinishInterrupted(reply, ReplyState.Failed, "文档保存失败，请检查工作区的磁盘空间和访问权限。");
        }
        finally
        {
            if (reply.State != ReplyState.Complete && streamText.Length > reply.Text.Length)
                reply.Text = streamText.ToString();

            _replyPause = null;
            _activeReply = null;
            _runningConversation = null;
            _runCancellation = null;
            FinishTask(reply);
            TaskControlsChanged?.Invoke();
            Save(conversation);
            if (IsSearchingHistory)
                NotifyVisibleHistory();
            RefreshBusy();
        }

        return reply;

        void AddDelta(string delta)
        {
            if (code is { Mode: not CodeRequestMode.Inspect })
                return;
            streamText.Append(delta);
            if (reply.Text.Length > 0 && paintTimer.ElapsedMilliseconds < 40)
                return;

            reply.Notice = "";
            reply.Text = streamText.ToString();
            paintTimer.Restart();
        }
    }

    private static ChatMessage[] HistoryForRequest(Conversation conversation, int? historyEnd, ScheduledRun? schedule, CodeTurn? code)
    {
        // A scheduled destination is an inbox only. Never send its transcript to the model.
        if (schedule != null) return [];

        var history = conversation.Messages.Take(historyEnd ?? conversation.Messages.Count)
            .Where(message => !message.IsScheduleNote && message.ScheduledJobId == null);
        if (code == null) return history.ToArray();

        return history.Select(message => new ChatMessage
        {
            IsUser = message.IsUser,
            Text = message.Text,
            State = message.State
        }).ToArray();
    }

    private static ChatMessage CreateReply(ChatMessage request, string modelLabel, CodeTurn? code, OfficeWorkflow? workflow,
        ScheduledRun? schedule, bool isDelivery) =>
        new()
        {
            ModelLabel = modelLabel,
            IsScheduleNote = isDelivery,
            Tool = request.Tool,
            IsCodeSuggestion = code != null,
            CodeMode = code?.Mode ?? CodeRequestMode.Chat,
            ScheduledRunId = schedule?.Id,
            Workflow = request.Workflow,
            State = ReplyState.Running,
            Notice = code == null ? "正在生成回复…" : "正在读取项目目录…",
            Steps = workflow == null ? [] :
            [new() { Label = "准备任务素材" }, new() { Label = workflow.Title }, new() { Label = "保存 Markdown 文档" }]
        };

    private void StartReply(Conversation conversation, ChatMessage request, ChatMessage reply, ScheduledRun? schedule, OfficeWorkflow? workflow)
    {
        if (conversation.Messages.Count == 0)
        {
            conversation.Title = schedule?.JobName ?? workflow?.Title ?? BuildTitle(request);
            RetireFirstMessageDraft(conversation);
        }

        if (!reply.IsScheduleNote) conversation.Messages.Add(request);
        conversation.Messages.Add(reply);
        conversation.IsSelected = IsWorkbench && ReferenceEquals(conversation, Current);
        UpdateHistory(conversation);
        TrackTask(conversation, request, reply);
        if (ReferenceEquals(conversation, Current))
            Notice = "";
        RefreshNavigation();
        RefreshBusy();
        Save(conversation);
    }

    private static ChatMessage BuildModelRequest(ChatMessage request, CodeInput? input, TextAttachment[] pages)
    {
        if (input == null && pages.Length == 0)
            return request;

        var sources = input?.Files.Select(file => new TextAttachment(file.Path, file.Text)) ?? [];
        var attachments = sources.Concat(request.Attachments).Concat(pages).ToArray();
        if (pages.Length > 0 && request.Text.Length + attachments.Sum(file => (long)file.Text.Length) > TextAttachments.MaxRequestCharacters)
            throw new AssistantException("本轮网页和资料合计过长，请减少引用后重试。");

        return new ChatMessage
        {
            IsUser = true,
            Text = request.Text,
            Workflow = request.Workflow,
            Images = request.Images,
            Attachments = attachments,
            Tool = request.Tool
        };
    }

    private static string ActivityLabel(ChatMessage request, ScheduledRun? schedule, CodeTurn? code)
    {
        if (schedule != null) return "定时任务";
        if (code != null) return "项目代码";
        if (request.Tool != ChatTool.None) return request.Tool.Label();
        return request.Workflow != null ? "生成文档" : "聊天";
    }

    private async Task SaveWorkflowDocumentAsync(ChatMessage reply, OfficeWorkflow workflow, string text, string toolStatus,
        CancellationToken token)
    {
        reply.Steps[1].State = StepState.Complete;
        reply.Steps[2].State = StepState.Running;
        reply.Notice = "正在保存文档…";

        var sources = reply.Sources.Where(source => !text.Contains(source.Url, StringComparison.Ordinal)).ToArray();
        if (sources.Length > 0)
        {
            text += "\n\n## 参考来源\n\n" + string.Join("\n", sources.Select(source => $"- [{source.Host}]({source.Url})"));
            reply.Text = text;
        }
        reply.Artifact = await _store.SaveArtifactAsync(workflow.FileName, text, token);
        reply.Steps[2].State = StepState.Complete;
        reply.Notice = toolStatus;
    }

    private static void FinishInterrupted(ChatMessage reply, ReplyState state, string notice)
    {
        reply.Notice = notice;
        reply.State = state;
        foreach (var step in reply.Steps.Where(step => step.State is StepState.Running or StepState.Waiting))
            step.State = step.State == StepState.Running && state == ReplyState.Failed ? StepState.Failed : StepState.Canceled;
    }
}
