namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    public async Task SendAsync()
    {
        if (IsRunningHere)
        {
            Stop();
            return;
        }
        if (!CanSend)
            return;
        var prompt = Current.Draft.Trim();
        if (TryManageScheduleDelivery(prompt, null))
            return;

        var request = new ChatMessage
        {
            IsUser = true,
            Text = prompt,
            Tool = Current.DraftTool,
            Workflow = OfficeWorkflows.Resolve(Current.DraftWorkflow, prompt, Current.DraftTool),
            Attachments = Current.DraftAttachments.ToArray(),
            Images = Current.DraftImages.ToArray()
        };

        var settings = Settings;
        if (!ValidateRequest(request, settings))
            return;

        Current.Draft = "";
        Current.DraftTool = ChatTool.None;
        Current.DraftAttachments.Clear();
        Current.DraftImages.Clear();
        await RunAsync(Current, request, settings);
    }

    public async Task RetryAsync(ChatMessage reply)
    {
        if (!IsIdle || reply.IsCodeSuggestion || reply.ScheduledRunId != null || reply.IsScheduleNote || reply.ArtifactEditId != null)
            return;

        var conversation = Current;
        var index = conversation.Messages.IndexOf(reply);
        if (index <= 0 || !conversation.Messages[index - 1].IsUser)
            return;

        var original = conversation.Messages[index - 1];
        var request = new ChatMessage
        {
            IsUser = true, Text = original.Text, Attachments = original.Attachments, Images = original.Images,
            Workflow = OfficeWorkflows.Resolve(original.Workflow, original.Text, original.Tool),
            Tool = original.Tool, SearchService = original.SearchService
        };
        var settings = Settings;
        if (ValidateRequest(request, settings))
            await RunAsync(conversation, request, settings, historyEnd: index - 1);
    }

    public void Stop()
    {
        _runCancellation?.Cancel();
        TaskControlsChanged?.Invoke();
        RefreshBusy();
    }

    private bool ValidateRequest(ChatMessage request, ModelSettings settings)
    {
        var issue = RequestIssue(request, settings, Current.ProjectId);
        if (issue == null)
            return true;
        Notice = issue;
        return false;
    }

    private string? RequestIssue(ChatMessage request, ModelSettings settings, Guid? projectId)
    {
        if (!settings.IsValid)
            return "请先在输入框下方选择模型。";
        if (!settings.IsAvailable)
            return "请在模型中心填写所选模型的 API 密钥。";
        try
        {
            var plan = PlanTools(settings, request.Tool, request.SearchService, request.Images.Count > 0);
            if (request.Tool == ChatTool.Image && plan.Steps[0].Service.ImageIssue(request.Images.Count) is { } issue)
                return issue;
        }
        catch (AssistantException e) { return e.Message; }
        if (request.Tool == ChatTool.Image && (request.Text.Length == 0 || request.Attachments.Count != 0 || request.Workflow != null))
            return "请描述画面或修改要求。绘图只接受文字和图片，请移除文档附件。";
        if (request.Tool is ChatTool.Search or ChatTool.Auto && WebPageReader.DeclinesBrowsing(request.Text))
            return "指令要求不联网，请先取消联网工具或修改指令。";
        if (request.Images.Count > ImageAttachment.MaxPerTurn || request.Images.Any(image => !image.IsValid))
            return $"每轮最多添加 {ImageAttachment.MaxPerTurn} 张可读取的截图。";
        if (request.Workflow is { } kind && !HasWorkflowMaterial(request, kind, projectId))
            return "请粘贴任务素材或引用资料库中的文档。";
        return TextAttachments.GetRequestLimitIssue(request.Attachments.Count,
            request.Text.Length + request.Attachments.Sum(file => (long)file.Text.Length));
    }

    private bool HasWorkflowMaterial(ChatMessage request, WorkflowKind kind, Guid? projectId)
    {
        if (request.Images.Count > 0 || OfficeWorkflows.HasMaterial(kind, request.Text, request.Attachments))
            return true;

        return FindProject(projectId) is { } project && project.SourceIds.Any(id => Library.Find(id) != null);
    }
}
