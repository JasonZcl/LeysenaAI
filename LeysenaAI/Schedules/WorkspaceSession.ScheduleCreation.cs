namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    public bool TryScheduleFromChat(bool requested = false, ChatMessage? source = null)
    {
        var conversation = Current;
        var input = (source?.Text ?? conversation.Draft).Trim();
        if (TryManageScheduleDelivery(input, source))
            return true;

        var explicitIntent = ScheduleRequest.IsCreationRequest(input);
        var pending = explicitIntent || source != null ? null : conversation.PendingSchedule;
        var cancel = pending != null && input.TrimEnd('。', '！', '!') is ("取消" or "取消定时" or "取消创建" or "算了");
        var timingReply = pending != null && ScheduleRequest.IsTimingReply(input);
        if (!requested && !explicitIntent && !cancel && !timingReply)
            return false;

        var tool = source?.Tool ?? conversation.DraftTool;
        if (!cancel && tool is (ChatTool.Image or ChatTool.Analyze or ChatTool.Auto))
        {
            Notice = "定时任务支持文档与联网搜索，请先取消当前工具。";
            return true;
        }
        if (requested && !cancel && !timingReply)
            pending = null;
        if (!IsIdle || input.Length == 0)
        {
            Notice = IsIdle ? "输入要执行的内容和时间，例如「每隔 5 分钟生成库存简报」。" : "请等当前任务结束后再创建定时任务。";
            return true;
        }

        ChatMessage? submitted = source == null ? new ChatMessage { IsUser = true, Text = input, IsScheduleNote = true } : null;
        if (cancel)
        {
            conversation.PendingSchedule = null;
            conversation.DraftTool = ChatTool.None;
            conversation.Draft = "";
            RecordScheduleMessage(submitted, new ChatMessage { Text = "已取消创建定时任务。", IsScheduleNote = true }, conversation.Title);
            return true;
        }

        var ids = pending?.DocumentIds.ToList() ?? [];
        if (ScheduleAttachmentIssue(source, pending?.Prompt ?? input, ids) is { } referenceIssue)
        {
            Notice = referenceIssue;
            return true;
        }

        pending = pending == null
            ? new PendingScheduleDraft(input, null,
                OfficeWorkflows.Resolve(source?.Workflow ?? conversation.DraftWorkflow, input, tool) ?? WorkflowKind.Document,
                ids, tool == ChatTool.Search)
            : pending with { Timing = pending.Timing == null ? input : pending.Timing + "\n" + input, DocumentIds = ids };

        var now = DateTimeOffset.Now;
        var draft = ScheduleRequest.Parse(pending.Prompt, pending.Timing, now.DateTime, out var issue);
        if (draft == null || ScheduleTime.NextAfter(draft, now) is not { } next)
        {
            var question = draft == null ? issue : "这个时间已过。请告诉我新的执行时间。";
            AskForScheduleTime(conversation, submitted, pending, question);
        }
        else
        {
            SaveChatSchedule(conversation, submitted, pending, draft, next);
        }
        return true;
    }

    private void AskForScheduleTime(Conversation conversation, ChatMessage? submitted, PendingScheduleDraft pending, string question)
    {
        conversation.PendingSchedule = pending;
        if (submitted != null)
        {
            conversation.Draft = "";
            conversation.DraftAttachments.Clear();
        }
        if (pending.DocumentIds.Count > 0)
            question += $" 已保留 {pending.DocumentIds.Count} 份引用资料。";
        RecordScheduleMessage(submitted, new ChatMessage { Text = question, IsScheduleNote = true }, "新建定时任务");
    }

    private void SaveChatSchedule(Conversation conversation, ChatMessage? submitted, PendingScheduleDraft pending,
        ScheduledJob draft, DateTimeOffset next)
    {
        var model = Settings is { IsValid: true } currentModel ? currentModel : null;
        if (pending.WebSearch && WebPageReader.DeclinesBrowsing(pending.Prompt))
        {
            conversation.PendingSchedule = null;
            Notice = "指令要求不联网，请取消联网搜索后再创建。";
            return;
        }

        var stockBriefing = StockBriefing.Matches(pending.Prompt);
        ToolBinding? search = null;
        if (pending.WebSearch && model != null && !stockBriefing)
        {
            try { search = BindSearch(model); }
            catch (AssistantException e) { Notice = e.Message; return; }
        }
        if (model is not { IsAvailable: true } && !stockBriefing)
        {
            Notice = "请先在模型中心配置执行模型，再发送这条定时指令。";
            return;
        }

        var job = draft with
        {
            ProjectId = ActiveProject?.Id,
            ModelId = model?.Id ?? Guid.Empty,
            ModelSelection = model != null ? CurrentModelSelection : null,
            Workflow = pending.Workflow,
            WebSearch = search != null,
            SearchService = search,
            DocumentIds = pending.DocumentIds,
            NextRunAt = next
        };
        if (!Automation.SaveJob(job))
        {
            Notice = Automation.Notice;
            return;
        }

        conversation.PendingSchedule = null;
        if (submitted != null)
        {
            conversation.Draft = "";
            conversation.DraftAttachments.Clear();
            conversation.DraftTool = ChatTool.None;
        }
        RecordScheduleMessage(submitted, new ChatMessage
        {
            ScheduledJobId = job.Id,
            Text = ScheduleSavedText(job, next)
        }, job.Name, model?.Id, job.ModelSelection);
    }

    private string ScheduleSavedText(ScheduledJob job, DateTimeOffset next)
    {
        var text = $"已保存定时任务「{job.Name}」。\n{job.RepeatLabel} · 首次运行 {next.ToLocalTime():yyyy-MM-dd HH:mm}";
        if (job.DocumentIds.Count > 0)
            text += $" · 引用 {job.DocumentIds.Count} 份资料";
        if (job.SearchService is { } search)
        {
            text += $" · 联网搜索 {search.Model}";
            if (ScheduledSearchNeedsApproval(job))
                text += "（当前权限下请手动执行）";
        }
        return text;
    }

    private string? ScheduleAttachmentIssue(ChatMessage? source, string prompt, List<Guid> ids)
    {
        if ((source?.Images.Count ?? Current.DraftImages.Count) > 0)
            return "暂未创建定时任务。请先移除截图，或将截图内容整理成资料库文档。";
        foreach (var file in source?.Attachments ?? (IEnumerable<TextAttachment>)Current.DraftAttachments)
        {
            var document = Library.Documents.FirstOrDefault(item => item.Name == file.Name && item.Text == file.Text);
            if (document == null)
                return $"暂未创建定时任务。请先把「{file.Name}」导入资料库，再发送定时指令。";
            if (!ids.Contains(document.Id)) ids.Add(document.Id);
        }
        if (ids.Count > 0 && StockBriefing.Matches(prompt))
            return "行情播报只使用指令中的行情来源，请移除引用资料再创建。";

        long characters = prompt.Length;
        foreach (var id in ids)
        {
            if (Library.Find(id) is not { } document)
                return "先前引用的资料已移除。请回复「取消」，再选择资料重新创建。";
            characters += document.Text.Length;
        }
        return TextAttachments.GetRequestLimitIssue(ids.Count, characters);
    }

    private bool RecordScheduleMessage(ChatMessage? submitted, ChatMessage reply, string title, Guid? modelId = null,
        ModelSelection? selection = null)
    {
        var conversation = Current;
        if (conversation.Messages.Count == 0)
        {
            conversation.Title = title;
            RetireFirstMessageDraft(conversation);
        }

        if (conversation.ModelId.GetValueOrDefault() == Guid.Empty && modelId != null)
        {
            conversation.ModelId = modelId;
            conversation.ModelSelection = selection;
        }

        if (submitted != null)
            conversation.Messages.Add(submitted);
        conversation.Messages.Add(reply);
        conversation.IsSelected = true;
        UpdateHistory(conversation);
        RefreshNavigation();
        Notice = "";
        return Save(conversation);
    }
}
