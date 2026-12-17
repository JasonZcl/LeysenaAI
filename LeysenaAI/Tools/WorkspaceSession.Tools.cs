namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    public bool HasTool => Current.DraftTool != ChatTool.None;
    public string ActiveToolLabel
    {
        get
        {
            var tool = Current.DraftTool;
            if (tool == ChatTool.None) return "";
            try
            {
                var plan = PlanTools(Settings, tool, editImage: HasImages);
                return plan.Shared(Settings) ? $"{tool.Label()}  ·  {string.Join(" + ", plan.Steps.Select(x => x.Service.Model).Distinct())}" : tool.Label();
            }
            catch (AssistantException) { return tool.Label() + "  ·  待配置"; }
        }
    }

    public void SelectTool(ChatTool tool)
    {
        if (!IsIdle) return;
        try { PlanTools(Settings, tool); }
        catch (AssistantException e) { Notice = e.Message; return; }
        if (tool == ChatTool.Image) UseWorkflow(null);
        Current.DraftTool = tool;
        Notice = "";
    }

    private ModelExchange Track(ModelSettings settings, ChatMessage reply, string activity, ChatTool tool = ChatTool.None) =>
        new(UsageSettings(settings, tool), activity, call =>
        {
            if (reply.Usage.Count == 0) reply.FormatUsage(Usage.Money);
            reply.Usage = [.. reply.Usage, call];
            Usage.Record(call);
        }, status => reply.Notice = status, Usage.PriceFor(settings))
        {
            Pause = ReferenceEquals(_activeReply, reply) ? _replyPause : null
        };

    private Task<bool> ConfirmToolAsync(Conversation conversation, ChatMessage request, ModelSettings settings, ToolPlan plan,
        ChatMessage reply, CancellationToken token)
    {
        var detail = request.Tool switch
        {
            ChatTool.Image => "仅发送本轮的提示词和所选图片，生成后保存到本地工作区。",
            ChatTool.Search => "允许模型根据会话生成搜索词并访问互联网。",
            ChatTool.Analyze => "允许模型在服务商的云端沙箱中执行计算，处理所选资料。",
            _ => "允许模型自行决定是否联网检索、在云端沙箱执行计算。"
        };
        var risk = request.Tool is ChatTool.Search or ChatTool.Auto &&
            (request.Attachments.Count > 0 || request.Images.Count > 0 || conversation.ProjectId.HasValue ||
             conversation.Messages.Any(x => x.Attachments.Count > 0 || x.Images.Count > 0))
            ? "会话包含项目、文件或图片，请确认可将相关信息用于外部检索。" : null;
        if (plan.Shared(settings) && request.Tool != ChatTool.Image)
            detail += $" 协作模型只接收本轮问题和随附的文件、图片。结果交由 {settings.Model} 整理。";
        if (plan.Steps.Any(x => x.Service.Id != settings.Id))
            risk = "将使用其他连接，请核对接收内容的服务。";
        return ApproveOperationAsync(reply, request.Tool.Label(), detail + " 工具调用可能单独计费。",
            plan.Steps.Select(step => $"{step.Label} · {step.Service.BaseUrl}").ToArray(), risk, token);
    }

    private static string ToolResult(ChatTool tool, ModelExchange exchange)
    {
        if (tool == ChatTool.None) return "";
        var steps = new List<string>();
        if (exchange.SearchCount > 0) steps.Add($"已联网检索 {exchange.SearchCount} 次");
        else if (exchange.Sources.Count > 0) steps.Add($"已获取 {exchange.Sources.Count} 条来源");
        if (exchange.Analyzed) steps.Add("已在云端完成计算");
        if (tool == ChatTool.Auto && steps.Count == 0 && exchange.Sources.Count == 0) steps.Add("本轮未调用工具");
        return string.Join("  ·  ", steps);
    }

    private bool ScheduledSearchNeedsApproval(ScheduledJob job) =>
        job.WebSearch && SearchNeedsApproval(job.ModelId, job.SearchService?.ConnectionId,
            job.DocumentIds.Count != 0 || job.ProjectId.HasValue);

    internal bool SearchNeedsApproval(Guid modelId, Guid? serviceId, bool hasContext) =>
        RequiresApproval(serviceId != modelId ? "使用其他连接" : hasContext ? "包含项目或资料" : null);

    private async Task GenerateImageAsync(ChatMessage request, ModelSettings imageSettings, ChatMessage reply, CancellationToken token)
    {
        reply.Notice = request.Images.Count > 0 ? "正在编辑图片…" : "正在绘图…";
        var png = await _model.CreateImageAsync(imageSettings, request, Track(imageSettings, reply,
            request.Images.Count > 0 ? "图片编辑" : "图片生成"), token);
        token.ThrowIfCancellationRequested();
        var id = await _store.SaveImageAsync(png, token);
        reply.PictureId = id;
        reply.PicturePath = _store.ImagePath(id);
        reply.Text = request.Images.Count > 0 ? "已编辑图片并保存到工作区。" : "已生成图片并保存到工作区。";
        reply.Notice = "";
        reply.State = ReplyState.Complete;
    }
}
