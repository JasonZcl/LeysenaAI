namespace LeysenaAI;

// The connection selects a protocol. A model ID on an arbitrary gateway never selects another vendor's API.
internal static class ProviderCapabilities
{
    public const string LegacyHunyuan = "https://api.hunyuan.cloud.tencent.com/v1";
    public const string TokenHub = "https://tokenhub.tencentmaas.com/v1";

    internal static string Service(this ModelSettings settings)
    {
        if (settings.Provider != ModelProvider.Compatible)
        {
            return settings.Provider switch
            {
                ModelProvider.OpenAI => "openai",
                ModelProvider.Claude => "claude",
                ModelProvider.Gemini => "gemini",
                _ => ""
            };
        }

        if (settings.IsOfficialOpenAI) return "openai";
        var address = settings.BaseUrl.TrimEnd('/');
        if (address == LegacyHunyuan) return "hunyuan-legacy";
        if (address == "https://api.deepseek.com/v1") return "deepseek";
        if (IsQwenWorkspace(address)) return "qwen";
        return settings.Preset is { Id: not "custom", Provider: ModelProvider.Compatible } preset
            ? preset.Id : ModelPresets.Match(settings)?.Id ?? "custom";
    }

    private static bool IsQwenWorkspace(string address) =>
        ModelSettings.TryGetAddress(address, out var endpoint) && endpoint.Scheme == "https" && endpoint.IsDefaultPort &&
        endpoint.IdnHost.EndsWith(".maas.aliyuncs.com", StringComparison.OrdinalIgnoreCase) &&
        endpoint.AbsolutePath.TrimEnd('/') == "/compatible-mode/v1";

    public static bool SupportsTool(this ModelSettings service, ChatTool tool)
    {
        if (service.UsePlanFirst && tool is ChatTool.Image or ChatTool.Voice or ChatTool.Analyze) return false;
        var id = service.Service();
        return tool switch
        {
            ChatTool.Search => id is "openai" or "claude" or "gemini" or "deepseek" or "qwen" or "kimi"
                or "hunyuan" or "glm" or "doubao" or "openrouter" or "grok" or "mistral",
            ChatTool.Analyze => id is "openai" or "claude" or "gemini" or "qwen" or "grok" or "mistral",
            ChatTool.Auto => id is "openai" or "claude" or "grok",
            ChatTool.Image => service.IsConnectionValid && id is ("openai" or "gemini" or "qwen" or "glm" or "doubao"
                or "minimax" or "siliconflow" or "custom" or "grok" or "openrouter"),
            ChatTool.Voice => service.IsOfficialOpenAI,
            _ => false
        };
    }

    internal static bool UsesResponses(this ModelSettings service, ChatTool tool)
    {
        if (service.Provider == ModelProvider.OpenAI) return true;
        if (service.Provider != ModelProvider.Compatible) return false;
        if (tool is not (ChatTool.Search or ChatTool.Analyze or ChatTool.Auto)) return false;

        return service.Service() switch
        {
            "openai" or "deepseek" or "grok" => true,
            "qwen" => tool == ChatTool.Analyze,
            _ => false
        };
    }

    internal static string ImageModel(this ModelSettings service)
    {
        var model = service.Model;
        var (prefix, fallback) = service.Service() switch
        {
            "gemini" => ("-image", ToolRouting.GeminiImage),
            "qwen" => ("qwen-image", "qwen-image-3.0"),
            "glm" => ("glm-image", "glm-image"),
            "doubao" => ("seedream", "doubao-seedream-4-5-251128"),
            "minimax" => ("H3-Image", "MiniMax-H3-Image"),
            "siliconflow" => ("/Qwen-Image", "Qwen/Qwen-Image"),
            "grok" => ("grok-imagine-image", "grok-imagine-image-2.0"),
            "openrouter" => ("/seedream", "bytedance-seed/seedream-4.5"),
            _ => ("gpt-image-", ChatTools.ImageModel)
        };
        return model.Contains(prefix, StringComparison.OrdinalIgnoreCase) ? model : fallback;
    }

    internal static string? ImageIssue(this ModelSettings service, int count) => service.Service() switch
    {
        "glm" when count > 0 => "智谱 GLM-Image 支持文生图，请移除参考图或选择其他编辑服务。",
        "siliconflow" when count > 3 => "硅基流动图片编辑最多传入 3 张图片。",
        "siliconflow" when count > 0 && ModelAvailability.IdComparer.Equals(service.Model, "Qwen/Qwen-Image") =>
            "请在「工具与计价」选择硅基流动图片编辑模型，例如 Qwen/Qwen-Image-Edit-2509。",
        "grok" when count > 1 => "请仅保留一张 Grok 编辑参考图。",
        _ => null
    };

    internal static string[] ImageSuggestions(this ModelSettings service) => service.Service() switch
    {
        "qwen" => ["qwen-image-3.0", "qwen-image-3.0-pro", "qwen-image-2.1-pro", "qwen-image-2.1-turbo"],
        "siliconflow" => ["Qwen/Qwen-Image", "Qwen/Qwen-Image-Edit-2509"],
        "minimax" => ["MiniMax-H3-Image", "MiniMax-H3-Image-Highspeed"],
        "custom" => [],
        _ => [service.ImageModel()]
    };

    internal static bool MayGenerateImages(string model) =>
        new[] { "image", "seedream", "flux", "stable-diffusion", "cogview", "dall-e" }
            .Any(word => model.Contains(word, StringComparison.OrdinalIgnoreCase));

    public static string CapabilityHint(this ModelSettings service)
    {
        var names = new List<string>();
        if (service.SupportsTool(ChatTool.Search)) names.Add("联网搜索");
        if (service.SupportsTool(ChatTool.Analyze)) names.Add("云端计算");
        if (service.SupportsTool(ChatTool.Image)) names.Add(service.Service() == "glm" ? "文生图" : "绘图");
        if (service.SupportsTool(ChatTool.Voice)) names.Add("实时语音");
        var native = names.Count == 0 ? "可在「工具与计价」指定协作服务" : "可接入" + string.Join("、", names);
        return $"{ModelPresets.ProtocolName(service.Provider)} · {native}。";
    }

    public static bool CanSetSpeed(this ModelSettings service) => !service.UsePlanFirst && service.Service() is "openai" or "custom";
    private static readonly string[] Full = ["low", "medium", "high", "xhigh", "max"];
    private static readonly string[] Toggle = ["enabled", "disabled"];
    public static string[] Efforts(this ModelSettings service)
    {
        var model = service.Model.ToLowerInvariant();
        return service.Service() switch
        {
            "openai" or "custom" => Full,
            "deepseek" => ["disabled", "low", "high", "max"],
            "kimi" when model.StartsWith("kimi-k3") => ["low", "high", "max"],
            "qwen" when model.Contains("qwen3") || model.Contains("qwen4") || model is "qwen-plus" or "qwen-flash" => Toggle,
            "glm" when model.StartsWith("glm-5") || model.StartsWith("glm-4.") => Toggle,
            "hunyuan" when model.StartsWith("hy3") || model.StartsWith("hy4") => Toggle,
            "doubao" when model.StartsWith("doubao-seed-") || model.StartsWith("ep-") => Toggle,
            "minimax" when model.StartsWith("minimax-m4") || model.StartsWith("minimax-m3.1-flash") => Full,
            "siliconflow" when model.Contains("qwen3") || model.Contains("glm-") || model.Contains("deepseek-v") => Toggle,
            "openrouter" => Full,
            _ => []
        };
    }

    public static string? EffectiveEffort(this ModelSettings service) =>
        service.ReasoningEffort is { } effort && service.Efforts().Contains(effort) ? effort : null;

    public static string EffortLabel(string effort) => effort switch
    {
        "disabled" => "关闭思考", "enabled" => "开启思考", _ => effort
    };

    public static void ApplyOptions(this ModelSettings settings, Dictionary<string, object> body, ChatTool tool)
    {
        if (settings.CanSetSpeed() && settings.ServiceTier is { Length: > 0 } tier) body["service_tier"] = tier;
        if (settings.EffectiveEffort() is not { } effort) return;
        var service = settings.Service();
        if (service is "qwen" or "siliconflow") body["enable_thinking"] = effort == "enabled";
        else if (service is "glm" or "hunyuan" or "doubao") body["thinking"] = new { type = effort };
        else if (settings.UsesResponses(tool) || service == "openrouter")
            body["reasoning"] = new { effort = effort == "disabled" ? "none" : effort };
        else if (service == "deepseek")
        {
            body["thinking"] = new { type = effort == "disabled" ? "disabled" : "enabled" };
            if (effort != "disabled") body["reasoning_effort"] = effort;
        }
        else body["reasoning_effort"] = effort;
    }
}
