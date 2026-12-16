using System.Security.Cryptography;
using System.Text;

namespace LeysenaAI;

// A tool remembers the exact endpoint the user selected. Keys remain in the model store.
public sealed record ToolBinding(Guid ConnectionId, string Endpoint, string Model)
{
    internal static ToolBinding For(ModelSettings service) =>
        new(service.Id, Fingerprint(service), service.Model);

    internal static string Fingerprint(ModelSettings service) => Convert.ToHexString(SHA256.HashData(
        Encoding.UTF8.GetBytes($"{service.Provider}\n{service.BaseUrl.TrimEnd('/')}")));

    internal bool Matches(ModelSettings service) => ConnectionId == service.Id && Endpoint == Fingerprint(service);
}

internal sealed record ToolPreferences(ToolBinding? Search = null, ToolBinding? Analyze = null,
    ToolBinding? Image = null, ToolBinding? Voice = null)
{
    public ToolBinding? Get(ChatTool tool) => tool switch
    {
        ChatTool.Search => Search,
        ChatTool.Analyze => Analyze,
        ChatTool.Image => Image,
        ChatTool.Voice => Voice,
        _ => null
    };
}

internal sealed record ToolStep(ChatTool Tool, ModelSettings Service)
{
    public string Label => $"{Tool.Label()} · {Service.ConnectionLabel} / {Service.Model}";
    public bool Delegated(ModelSettings primary) => Service.Id != primary.Id || Service.Model != primary.Model;
}

internal sealed record ToolPlan(ChatTool Tool, ToolStep[] Steps)
{
    public static ToolPlan Empty { get; } = new(ChatTool.None, []);
    public bool Shared(ModelSettings main) => Steps.Any(x => x.Delegated(main));
    public string Summary => string.Join("、", Steps.Select(x => x.Service.ConnectionLabel + " / " + x.Service.Model).Distinct());
}

internal static class ToolRouting
{
    public const string GeminiImage = "gemini-3.1-flash-image";
    public static bool Supports(ModelSettings connection, ChatTool tool) => connection.SupportsTool(tool);

    public static string SuggestedModel(ModelSettings settings, ChatTool tool) => tool switch
    {
        ChatTool.Voice => RealtimeVoice.Model,
        ChatTool.Image => settings.ImageModel(),
        _ => settings.Model
    };

    internal static ModelSettings Resolve(ModelSettings primary, ChatTool tool, ToolBinding? binding,
        IReadOnlyList<ModelSettings> profiles)
    {
        var service = binding == null ? primary : profiles.FirstOrDefault(binding.Matches)
            ?? throw new AssistantException($"{tool.Label()}的连接已移除或地址已更改，请在「工具与计价」重新选择。");
        if (!Supports(service, tool))
            throw new AssistantException($"当前连接未提供{tool.Label()}，请在「工具与计价」指定服务。");
        var model = binding == null ? SuggestedModel(service, tool) : binding.Model;
        if (!ModelSettings.IsModelName(model))
            throw new AssistantException($"请在「工具与计价」填写{tool.Label()}的模型 ID。");
        if (service.Model != model)
            service = service with { Model = model, ServiceTier = null, ReasoningEffort = null };
        if (!service.IsAvailable)
            throw new AssistantException($"请在模型中心补充 {service.ConnectionLabel} 的密钥。");
        if (service.Id == primary.Id && service.Model == primary.Model) service = primary;
        if (tool == ChatTool.Image || tool == ChatTool.Voice)
            service = service with { ServiceTier = null, ReasoningEffort = null };
        return service;
    }
}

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
        if (tool != ChatTool.Auto)
        {
            var binding = tool == ChatTool.Search ? scheduledSearch ?? ToolServices.Search : ToolServices.Get(tool);
            var service = ToolRouting.Resolve(main, tool, binding, ConfiguredModels);
            if (tool == ChatTool.Image && editImage && service.Service() == "siliconflow" &&
                binding == null && ModelAvailability.IdComparer.Equals(service.Model, "Qwen/Qwen-Image"))
                service = service with { Model = "Qwen/Qwen-Image-Edit-2509" };
            return new ToolPlan(tool, [new(tool, service)]);
        }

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
            return new ToolPlan(tool, [new(ChatTool.Auto, choices[0].Service)]);
        return new ToolPlan(tool, choices.ToArray());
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
