namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    private static bool HasScheduleTargets(ScheduledJob job) =>
        job.ExecutionEndpoint != null && job.ModelSelection != null && (!job.WebSearch || job.SearchService != null);

    // Capture a legacy plan once. A later profile edit must never rebind an existing plan.
    private ScheduledJob BindScheduleTargets(ScheduledJob job)
    {
        if (StockBriefing.Matches(job.Prompt) || HasScheduleTargets(job))
            return job;
        var model = ResolveModel(job.ModelId, job.ModelSelection);
        if (!model.IsValid || (job.ModelSelection != null && !ModelSettings.IsModelName(job.ModelSelection.Model)))
            return job;
        var endpoint = ToolBinding.Fingerprint(model);
        if (job.ExecutionEndpoint != null && job.ExecutionEndpoint != endpoint)
            return job;
        return job with
        {
            ExecutionEndpoint = endpoint,
            ModelSelection = job.ModelSelection ?? new ModelSelection(model.Model, model.ServiceTier, model.ReasoningEffort),
            SearchService = job.WebSearch ? job.SearchService ?? ToolBinding.For(model) : null
        };
    }

    private static bool ScheduleConnectionValid(ScheduledJob job, ModelSettings settings) =>
        settings.IsValid && HasScheduleTargets(job) && job.ExecutionEndpoint == ToolBinding.Fingerprint(settings) &&
        ModelSettings.IsModelName(job.ModelSelection?.Model);

    private async Task<ScheduledRun> ExecuteScheduledAsync(ScheduledJob job, ScheduledRun run, CancellationToken token)
    {
        var target = job.DeliveryConversationId is { } id ? History.FirstOrDefault(c => c.Id == id) : null;
        if (job.DeliveryConversationId.HasValue && target == null)
            return run with { State = ReplyState.Failed, Notice = "绑定的会话不存在或无法读取，请重新绑定或在任务设置中更改结果去向。" };
        if (StockBriefing.Matches(job.Prompt))
            return await ExecuteStockBriefingAsync(job, run, target, token);

        var settings = ResolveModel(job.ModelId, job.ModelSelection);
        if (!ScheduleConnectionValid(job, settings))
            return ScheduleFailure(target, run, "任务执行连接已移除或地址已更改，请编辑任务并核对执行模型。");
        if (job.ProjectId.HasValue && FindProject(job.ProjectId) == null)
            return ScheduleFailure(target, run, "关联项目已移除或无法读取，请检查项目设置。");
        var references = new List<TextAttachment>();
        foreach (var documentId in job.DocumentIds)
        {
            var document = Library.Find(documentId);
            if (document == null)
                return ScheduleFailure(target, run, "计划引用的资料已移除，请编辑定时任务。");
            references.Add(document.ToAttachment());
        }

        if (!run.Manual && ScheduledSearchNeedsApproval(job))
            return run with { State = ReplyState.Skipped, Notice = "联网搜索需要批准，请点击「立即执行」确认本次联网。" };
        var request = new ChatMessage
        {
            IsUser = true,
            Text = job.Prompt,
            Workflow = job.Workflow,
            Attachments = references,
            Tool = job.WebSearch ? ChatTool.Search : ChatTool.None,
            SearchService = job.WebSearch ? job.SearchService : null
        };
        var issue = RequestIssue(request, settings, job.ProjectId);
        if (issue != null)
            return ScheduleFailure(target, run, issue);

        var conversation = target ?? new Conversation
        {
            Id = run.Id, ProjectId = job.ProjectId, ModelId = settings.Id, ModelSelection = job.ModelSelection
        };
        var reply = await RunAsync(conversation, request, settings, run, deliveryJob: target == null ? null : job,
            scheduledCancellation: token);
        var completed = run with { State = reply.State, Notice = reply.Notice, ConversationId = conversation.Id };
        return target == null ? completed : ReportScheduledDelivery(target, completed);
    }

    private async Task<ScheduledRun> ExecuteStockBriefingAsync(ScheduledJob job, ScheduledRun run, Conversation? target,
        CancellationToken token)
    {
        var output = await StockBriefing.RunAsync(job.Prompt, run.StartedAt, _store,
            allowNetwork: run.Manual || !RequiresApproval(reason: null), token);
        token.ThrowIfCancellationRequested();
        var completed = run with { State = output.State, Notice = output.Notice };
        if (output.State == ReplyState.Skipped)
            return completed;

        var conversation = target ?? History.FirstOrDefault(item => item.Messages.Any(message =>
                message.IsScheduleConfirmation && !message.IsScheduleNote && message.ScheduledJobId == job.Id))
            ?? History.FirstOrDefault(item => item.Id == job.Id)
            ?? new Conversation { Id = job.Id, Title = job.Name, ProjectId = job.ProjectId, ModelId = job.ModelId };
        return AppendScheduledNote(conversation, completed, new ChatMessage
        {
            ModelLabel = target == null ? "定时播报" : $"定时播报 · {job.Name}",
            ScheduledRunId = run.Id,
            IsScheduleNote = true,
            Text = output.Text,
            Notice = output.State == ReplyState.Failed ? "" : output.Notice,
            State = output.State
        });
    }

    private ScheduledRun RecoverScheduledRun(ScheduledRun run)
    {
        var conversation = History.FirstOrDefault(item => item.Id == run.Id) ??
            History.FirstOrDefault(item => item.Messages.Any(message => message.ScheduledRunId == run.Id));
        var reply = conversation?.Messages.FirstOrDefault(message => message.ScheduledRunId == run.Id);
        return reply == null
            ? run with { State = ReplyState.Canceled, Notice = "上次退出时任务尚未完成。" }
            : run with { State = reply.State, Notice = reply.Notice, ConversationId = conversation!.Id };
    }
}
