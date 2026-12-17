namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    public ToolPreferences ToolServices { get; private set; } = new();
    public bool ShowToolSettings => _page == Page.ToolSettings;
    public void OpenToolSettings() => OpenPage(Page.ToolSettings);

    internal void SaveToolServices(ToolPreferences preferences)
    {
        foreach (var tool in new[] { ChatTool.Search, ChatTool.Analyze, ChatTool.Image, ChatTool.Voice })
            if (preferences.Get(tool) is { } binding)
                ToolRouting.Resolve(Settings, tool, binding, ConfiguredModels);
        _store.SaveToolServices(preferences);
        ToolServices = preferences;
        Notify(nameof(ToolServices));
        Notify(nameof(ActiveToolLabel));
    }

    internal ModelSettings ResolveTool(ChatTool tool) =>
        ToolRouting.Resolve(Settings, tool, ToolServices.Get(tool), ConfiguredModels);

    internal ToolPlan PlanTools(ModelSettings main, ChatTool tool, ToolBinding? scheduledSearch = null, bool editImage = false)
    {
        if (tool == ChatTool.None) return ToolPlan.Empty;
        if (tool == ChatTool.Voice || !Enum.IsDefined(tool)) throw new AssistantException("请选择有效的对话工具。");
        if (tool == ChatTool.Auto) return PlanAutomaticTools(main);

        var binding = tool == ChatTool.Search ? scheduledSearch ?? ToolServices.Search : ToolServices.Get(tool);
        var service = ToolRouting.Resolve(main, tool, binding, ConfiguredModels);
        var useDefaultImageEditor = tool == ChatTool.Image && editImage && binding == null;
        if (useDefaultImageEditor && service.Service() == "siliconflow" &&
            ModelAvailability.IdComparer.Equals(service.Model, "Qwen/Qwen-Image"))
            service = service with { Model = "Qwen/Qwen-Image-Edit-2509" };
        return new ToolPlan(tool, [new(tool, service)]);
    }

    private ToolPlan PlanAutomaticTools(ModelSettings main)
    {
        var choices = new List<ToolStep>();
        foreach (var kind in new[] { ChatTool.Search, ChatTool.Analyze })
        {
            var binding = ToolServices.Get(kind);
            if (binding != null || ToolRouting.Supports(main, kind))
                choices.Add(new ToolStep(kind, ToolRouting.Resolve(main, kind, binding, ConfiguredModels)));
        }
        if (choices.Count == 0) throw new AssistantException("请先为联网搜索或数据分析选择共享服务。");
        // Some vendors use different endpoints for analysis and search, even on one model.
        if (choices.Count == 2 && choices[0].Service == choices[1].Service && choices[0].Service.SupportsTool(ChatTool.Auto))
            return new ToolPlan(ChatTool.Auto, [new(ChatTool.Auto, choices[0].Service)]);
        return new ToolPlan(ChatTool.Auto, choices.ToArray());
    }

    internal string ToolDescription(ChatTool tool)
    {
        try
        {
            if (tool == ChatTool.Voice) return ResolveTool(tool).ConnectionLabel + " · 独立语音通话";
            var plan = PlanTools(Settings, tool, editImage: HasImages);
            return (plan.Shared(Settings) ? "共享 · " : "当前 · ") + plan.Summary;
        }
        catch (AssistantException) { return "点击配置可用服务"; }
    }

    internal ToolBinding BindSearch(ModelSettings main) => ToolBinding.For(PlanTools(main, ChatTool.Search).Steps[0].Service);
}
