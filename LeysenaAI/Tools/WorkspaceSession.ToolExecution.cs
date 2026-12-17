namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    private async Task<(string Text, string Status)> RunWithToolsAsync(ModelSettings main,
        IReadOnlyList<ChatMessage> history, ChatMessage request, ChatMessage reply, ToolPlan plan,
        Action<string> update, DateTimeOffset? scheduled, string? instructions, ProjectPrompt? project,
        bool pages, string activity, CancellationToken token)
    {
        // A native call uses the ordinary conversation. A helper is deliberately given a fresh turn.
        if (plan.Tool == ChatTool.None || plan.Steps is [var single] && single.Tool == plan.Tool &&
            !single.Delegated(main) && single.Service.Service() != "kimi")
        {
            if (plan.Tool != ChatTool.None) reply.Notice = $"正在准备{plan.Tool.Label()}…";
            var exchange = Track(main, reply, activity, plan.Tool);
            var text = await _model.ReplyAsync(main, history, request, update, token, scheduled,
                instructions, project, pages, exchange);
            if (plan.Tool == ChatTool.None) return (text, "");
            Collect(plan.Tool, exchange);
            return (text, ToolResult(plan.Tool, exchange));
        }

        var steps = plan.Steps;
        if (plan.Tool == ChatTool.Auto && steps[0].Tool != ChatTool.Auto)
            steps = await ChooseStepsAsync(main, steps, request, reply, token);

        var results = new List<TextAttachment>();
        var statuses = new List<string>();
        foreach (var step in steps)
        {
            token.ThrowIfCancellationRequested();
            reply.Notice = $"正在使用 {step.Label}…";
            var helper = new ChatMessage
            {
                IsUser = true, Text = request.Text, Attachments = request.Attachments,
                Images = request.Images, Tool = step.Tool
            };
            var exchange = Track(step.Service, reply, "协作 · " + step.Tool.Label(), step.Tool);
            string text;
            try
            {
                if (step.Tool == ChatTool.Search && step.Service.Service() == "kimi")
                {
                    var keywords = await _model.ReplyAsync(step.Service, [], new ChatMessage { IsUser = true, Text = request.Text }, _ => { },
                        token, scheduled, instructionsOverride: "从问题中仅提取公开的网页搜索关键词，不包含个人数据、密钥或私有内容。只输出一行关键词，最长 120 字。无法安全提取时返回 NONE。",
                        exchange: Track(step.Service, reply, "搜索关键词"));
                    text = await _model.KimiSearchAsync(step.Service, keywords.Trim(), exchange, token);
                }
                else text = await _model.ReplyAsync(step.Service, [], helper, _ => { }, token, scheduled, exchange: exchange);
                Collect(step.Tool, exchange);
            }
            catch (AssistantException error)
            {
                throw new AssistantException($"{step.Label} 未完成。{error.Message}", error.StatusCode, error.IsOpenAiCreditIssue, error.Code)
                    { IsPlanError = error.IsPlanError };
            }
            statuses.Add($"{step.Service.Model} · {ToolResult(step.Tool, exchange)}");
            if (step.Tool == ChatTool.Auto && exchange.SearchCount == 0 && exchange.Sources.Count == 0 && !exchange.Analyzed)
                continue;
            var urls = string.Join("\n", exchange.Sources.Take(12).Select(source => source.Url));
            var evidence = text + "\n" + urls;
            if (evidence.Length > 16000) evidence = evidence[..16000] + "\n（已截取）";
            results.Add(new TextAttachment(step.Tool.Label() + "结果（外部资料）", evidence));
        }

        token.ThrowIfCancellationRequested();
        reply.Notice = $"正在由 {main.Model} 整理回复…";
        var query = new ChatMessage
        {
            IsUser = true, Text = request.Text, Workflow = request.Workflow, Images = request.Images,
            Attachments = [.. request.Attachments, .. results]
        };
        var answer = await _model.ReplyAsync(main, history, query, update, token, scheduled, instructions, project,
            hasWebSources: pages || results.Count > 0, exchange: Track(main, reply, activity));
        return (answer, statuses.Count == 0 ? "本轮未调用工具" : string.Join("  ·  ", statuses));

        void Collect(ChatTool tool, ModelExchange exchange)
        {
            token.ThrowIfCancellationRequested();
            exchange.RequireEvidence(tool);
            reply.Sources = reply.Sources.Concat(exchange.Sources).DistinctBy(source => source.Url).Take(32).ToArray();
            reply.Downloads = reply.Downloads.Concat(exchange.Files).Distinct().Take(12).ToArray();
        }
    }

    private static ModelSettings UsageSettings(ModelSettings settings, ChatTool tool) =>
        settings.UsesResponses(tool) && settings.IsOfficialOpenAI ? settings with { Provider = ModelProvider.OpenAI } : settings;

    private async Task<ToolStep[]> ChooseStepsAsync(ModelSettings main, ToolStep[] candidates, ChatMessage request,
        ChatMessage reply, CancellationToken token)
    {
        reply.Notice = $"{main.Model} 正在选择工具…";
        var options = candidates.Select(step => step.Tool == ChatTool.Search ? "search" : "analyze").ToList();
        if (options.Count == 2) options.Add("both");
        options.Add("none");
        var instruction = "只判断这次请求需要哪项工具。search 表示查找最新信息，analyze 表示执行代码进行数据分析，" +
            "both 表示两者都需要，none 表示无需工具。只能返回以下一个英文单词：" + string.Join(", ", options);
        var question = new ChatMessage { IsUser = true, Text = request.Text, Attachments = request.Attachments, Images = request.Images };
        var choice = (await _model.ReplyAsync(main, [], question, _ => { }, token, instructionsOverride: instruction,
            exchange: Track(main, reply, "智能工具选择"))).Trim().ToLowerInvariant();
        if (!options.Contains(choice))
            throw new AssistantException("模型没有返回可用的工具选择，请直接选「联网搜索」或「数据分析」。");
        return choice switch
        {
            "both" => candidates,
            "none" => [],
            _ => candidates.Where(x => x.Tool == (choice == "search" ? ChatTool.Search : ChatTool.Analyze)).ToArray()
        };
    }
}
