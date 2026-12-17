using System.Diagnostics.CodeAnalysis;
using System.Text.Json.Serialization;

namespace LeysenaAI;

// Keep numeric values for the settings saved by the first version.
public enum ModelProvider { OpenAI = 1, Compatible, Claude, Gemini }
public enum ChatGptBilling { ApiOnly, ApiThenPlan, PlanOnly }

public sealed record ModelSettings
{
    public const string OpenAiBase = "https://api.openai.com/v1";
    public const string DefaultModel = "gpt-6-luna";
    public static ModelSettings Unconfigured { get; } = new() { Id = Guid.Empty, Model = "", BaseUrl = "" };

    public Guid Id { get; init; } = Guid.NewGuid();
    public string PresetId { get; init; } = "";
    public string Name { get; init; } = "";
    public ModelProvider Provider { get; init; }
    public string BaseUrl { get; init; } = OpenAiBase;
    public string Model { get; init; } = DefaultModel;

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ServiceTier { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ReasoningEffort { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool RequestStreamUsage { get; init; }

    [JsonInclude, JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    internal CustomBalanceSettings? CustomBalance { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public ChatGptBilling Billing { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public Guid ChatGptAccountId { get; init; }

    [JsonIgnore] public bool HasChatGptPlan => IsOfficialOpenAI &&
        Billing is ChatGptBilling.ApiThenPlan or ChatGptBilling.PlanOnly && ChatGptAccountId != Guid.Empty;
    [JsonIgnore] public bool UsePlanFirst => HasChatGptPlan && (Billing == ChatGptBilling.PlanOnly || ResolveKey().Length == 0);
    [JsonIgnore] public string BillingLabel => UsePlanFirst ? "使用 ChatGPT 会员" : HasChatGptPlan ? "API 优先 · 余额用完转会员" : "";

    [JsonIgnore]
    public bool CanTunePerformance => IsValid && (this.CanSetSpeed() || this.Efforts().Length != 0);

    [JsonIgnore]
    public bool IsOfficialOpenAI => Provider is ModelProvider.OpenAI or ModelProvider.Compatible &&
        TryGetAddress(BaseUrl, out var uri) && IsOpenAiOrigin(uri) && uri.AbsolutePath.TrimEnd('/') == "/v1";

    internal static bool IsOpenAiOrigin(Uri? uri) =>
        uri is { IsAbsoluteUri: true, Scheme: "https", IsDefaultPort: true, UserInfo.Length: 0 } &&
        uri.IdnHost.Equals("api.openai.com", StringComparison.OrdinalIgnoreCase);

    [JsonIgnore]
    public string ApiKey { get; init; } = "";

    [JsonIgnore]
    public bool RememberKey { get; init; }

    [JsonIgnore]
    public string Label => Id == Guid.Empty ? "选择模型" : string.IsNullOrWhiteSpace(Name)
        ? (Model.Length == 0 ? ConnectionLabel : Model) : Name;

    [JsonIgnore]
    public string ChatLabel => !IsValid ? "选择模型" :
        this.EffectiveEffort() is { } effort ? $"{Label} · {ProviderCapabilities.EffortLabel(effort)}" : Label;

    [JsonIgnore]
    public string ConnectionLabel => Preset is { Id: not "custom" } preset ? preset.Name
        : TryGetAddress(BaseUrl, out var address) ? address.Authority : "自定义 API";

    [JsonIgnore]
    public string Detail => Id == Guid.Empty ? "在模型中心添加连接" : $"{Preset?.Name ?? ModelPresets.ProtocolName(Provider)} · {Model}";

    [JsonIgnore]
    public bool RequiresKey => TryGetAddress(BaseUrl, out var address) &&
        !address.IsLoopback && (Provider != ModelProvider.Compatible || Preset?.EnvironmentKey != null);

    [JsonIgnore]
    public bool CanBrowseCatalog => IsConnectionValid && (HasChatGptPlan || !RequiresKey || ResolveKey().Length > 0);

    [JsonIgnore]
    public bool IsAvailable => IsValid && CanBrowseCatalog;

    [JsonIgnore]
    public string ConnectionHint => Id != Guid.Empty && !IsAvailable ? $"{Detail} · 待配置密钥" : Detail;

    [JsonIgnore]
    public ModelPreset? Preset => ModelPresets.Find(PresetId);

    internal string ResolveKey() => IsOfficialOpenAI && Billing == ChatGptBilling.PlanOnly ? "" :
        ApiKey.Length > 0 ? ApiKey : EnvironmentKey();

    internal string EnvironmentKey()
    {
        if (Preset is not { EnvironmentKey: { } variable } preset ||
            Provider != preset.Provider || !(string.Equals(BaseUrl.TrimEnd('/'), preset.BaseUrl, StringComparison.Ordinal) ||
                preset.Id == "hunyuan" && BaseUrl.TrimEnd('/') == ProviderCapabilities.LegacyHunyuan))
            return "";

        if (preset.Id == "hunyuan" && BaseUrl.TrimEnd('/') == ProviderCapabilities.LegacyHunyuan)
            variable = "HUNYUAN_API_KEY";
        var key = Environment.GetEnvironmentVariable(variable)?.Trim() ?? "";
        return key.Any(char.IsWhiteSpace) ? "" : key;
    }

    internal static bool TryGetAddress(string? address, [NotNullWhen(true)] out Uri? endpoint)
    {
        return Uri.TryCreate(address, UriKind.Absolute, out endpoint) && endpoint.Host.Length > 0 &&
            (endpoint.Scheme == Uri.UriSchemeHttps || (endpoint.Scheme == Uri.UriSchemeHttp && endpoint.IsLoopback)) &&
            endpoint.UserInfo.Length == 0 && endpoint.Query.Length == 0 && endpoint.Fragment.Length == 0;
    }

    internal bool IsConnectionValid => Enum.IsDefined(Provider) &&
        Id != Guid.Empty && TryGetAddress(BaseUrl, out _);

    internal bool IsValid => IsConnectionValid && IsModelName(Model);

    internal static bool IsModelName([NotNullWhen(true)] string? name) =>
        !string.IsNullOrWhiteSpace(name) && name.Length <= 200 && !name.Any(char.IsWhiteSpace);
}

public sealed record ModelSelection(string Model, string? ServiceTier, string? ReasoningEffort)
{
    internal ModelSettings ApplyTo(ModelSettings connection) =>
        connection.Id != Guid.Empty && ModelSettings.IsModelName(Model)
            ? connection with
            {
                Model = Model,
                Name = ModelAvailability.IdComparer.Equals(Model, connection.Model) ? connection.Name : "",
                ServiceTier = ServiceTier,
                ReasoningEffort = ReasoningEffort
            }
            : connection;
}

public sealed record ModelPreset(string Id, string Name, ModelProvider Provider, string BaseUrl,
    string? EnvironmentKey = null, string SuggestedModel = "")
{
    public string Protocol => ModelPresets.ProtocolName(Provider);
}

internal static class ModelPresets
{
    public static IReadOnlyList<ModelPreset> All { get; } =
    [
        new("openai", "OpenAI", ModelProvider.OpenAI, ModelSettings.OpenAiBase, "OPENAI_API_KEY", ModelSettings.DefaultModel),
        new("claude", "Anthropic Claude", ModelProvider.Claude, "https://api.anthropic.com/v1", "ANTHROPIC_API_KEY"),
        new("gemini", "Google Gemini", ModelProvider.Gemini, "https://generativelanguage.googleapis.com/v1beta", "GEMINI_API_KEY"),
        new("deepseek", "DeepSeek", ModelProvider.Compatible, "https://api.deepseek.com", "DEEPSEEK_API_KEY", "deepseek-flash"),
        new("qwen", "通义千问 · 阿里云百炼", ModelProvider.Compatible, "https://dashscope.aliyuncs.com/compatible-mode/v1", "DASHSCOPE_API_KEY", "qwen3.7-plus"),
        new("kimi", "Kimi · 月之暗面", ModelProvider.Compatible, "https://api.moonshot.cn/v1", "MOONSHOT_API_KEY", "kimi-k3.1-pro"),
        new("hunyuan", "混元 · 腾讯云 TokenHub", ModelProvider.Compatible, ProviderCapabilities.TokenHub, "TOKENHUB_API_KEY", "hy3"),
        new("glm", "GLM · 智谱", ModelProvider.Compatible, "https://open.bigmodel.cn/api/paas/v4", "ZHIPUAI_API_KEY", "glm-5.3-flash"),
        new("doubao", "豆包 · 火山方舟", ModelProvider.Compatible, "https://ark.cn-beijing.volces.com/api/v3", "ARK_API_KEY", "doubao-seed-2-0-lite-260428"),
        new("minimax", "MiniMax", ModelProvider.Compatible, "https://api.minimax.cn/v1", "MINIMAX_API_KEY", "MiniMax-M4"),
        new("siliconflow", "硅基流动", ModelProvider.Compatible, "https://api.siliconflow.cn/v1", "SILICONFLOW_API_KEY", "deepseek-ai/DeepSeek-V4-Flash"),
        new("openrouter", "OpenRouter", ModelProvider.Compatible, "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY"),
        new("grok", "Grok · xAI", ModelProvider.Compatible, "https://api.x.ai/v1", "XAI_API_KEY"),
        new("mistral", "Mistral", ModelProvider.Compatible, "https://api.mistral.ai/v1", "MISTRAL_API_KEY", "mistral-small-latest"),
        new("ollama", "Ollama", ModelProvider.Compatible, "http://localhost:11434/v1"),
        new("lmstudio", "LM Studio", ModelProvider.Compatible, "http://localhost:1234/v1"),
        new("custom", "自定义 API", ModelProvider.Compatible, "")
    ];

    public static ModelPreset OpenAi => All[0];

    public static ModelPreset? Find(string? id) => All.FirstOrDefault(item => item.Id == id);

    public static ModelPreset? Match(ModelSettings settings) => All.FirstOrDefault(item => item.Provider == settings.Provider &&
        string.Equals(item.BaseUrl, settings.BaseUrl?.TrimEnd('/'), StringComparison.OrdinalIgnoreCase));

    public static string ProtocolName(ModelProvider provider) => provider switch
    {
        ModelProvider.OpenAI => "OpenAI Responses",
        ModelProvider.Claude => "Anthropic Messages",
        ModelProvider.Gemini => "Gemini GenerateContent",
        ModelProvider.Compatible => "Chat Completions",
        _ => "未配置"
    };
}

internal sealed record ModelProfiles(Guid DefaultId, IReadOnlyList<ModelSettings> Items, ModelSelection? DefaultSelection = null)
{
    public static ModelProfiles Empty { get; } = new(Guid.Empty, []);

    public ModelSettings Get(Guid id) => Items.FirstOrDefault(profile => profile.Id == id) ?? ModelSettings.Unconfigured;
}
