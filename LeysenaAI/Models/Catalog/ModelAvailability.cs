using System.Globalization;
using System.Text.Json;

namespace LeysenaAI;

// A successful response containing only retired IDs is authoritative, not an absent catalog.
internal sealed record ModelDirectory(IReadOnlyList<string> Models, bool IsPublic = false,
    IReadOnlySet<string>? Excluded = null, IReadOnlyDictionary<string, string>? PlanNames = null)
{
    internal DateTimeOffset LoadedAt { get; } = DateTimeOffset.UtcNow;
    internal bool NeedsRefresh => DateTimeOffset.UtcNow - LoadedAt > TimeSpan.FromMinutes(15) ||
        LoadedAt.UtcDateTime.Date != DateTime.UtcNow.Date;
    internal bool IsExcluded(string id) => Excluded?.Contains(id) == true;
    internal bool HasExclusions => Excluded is { Count: > 0 };
    internal bool HasCatalogData => Models.Count > 0 || HasExclusions;

    internal ModelDirectory MergePlan(ModelDirectory plan)
    {
        // An API shutdown doesn't imply a subscription shutdown, or vice versa.
        var offered = Models.Concat(plan.Models).Distinct(ModelAvailability.IdComparer).ToArray();
        var excluded = new HashSet<string>(ModelAvailability.IdComparer);
        if (Excluded != null) excluded.UnionWith(Excluded);
        if (plan.Excluded != null) excluded.UnionWith(plan.Excluded);
        excluded.ExceptWith(offered);
        return new(offered, false, excluded, plan.PlanNames);
    }
}

internal static partial class ModelAvailability
{
    internal static readonly StringComparer IdComparer = StringComparer.OrdinalIgnoreCase;
    private static readonly Dictionary<string, Dictionary<string, DateOnly>> Shutdowns = BuildShutdowns();

    private static Dictionary<string, Dictionary<string, DateOnly>> BuildShutdowns()
    {
        var records = new Dictionary<string, Dictionary<string, DateOnly>>(IdComparer);
        void Add(string vendor, string shutdown, string[] ids)
        {
            var date = DateOnly.ParseExact(shutdown, "yyyy-MM-dd", CultureInfo.InvariantCulture);
            if (!records.TryGetValue(vendor, out var models)) records[vendor] = models = new(IdComparer);
            foreach (var id in ids) models[id] = date;
        }
        AddOpenAi(Add);
        AddClaudeGemini(Add);
        AddGrokMistral(Add);
        AddDomestic(Add);
        return records;
    }

    internal static string Service(Uri endpoint)
    {
        if (endpoint is { IsLoopback: true, Port: 11434 }) return "ollama";
        if (endpoint is { IsLoopback: true, Port: 1234 }) return "lmstudio";
        foreach (var preset in ModelPresets.All)
        {
            if (!Uri.TryCreate(preset.BaseUrl, UriKind.Absolute, out var known)) continue;
            if (known.IdnHost.Equals(endpoint.IdnHost, StringComparison.OrdinalIgnoreCase) && known.Port == endpoint.Port)
                return preset.Id;
        }
        return endpoint.IdnHost switch
        {
            "dashscope-intl.aliyuncs.com" or "dashscope-us.aliyuncs.com" => "qwen",
            var host when host.EndsWith(".maas.aliyuncs.com", StringComparison.OrdinalIgnoreCase) => "qwen",
            "api.minimax.io" => "minimax",
            "api.siliconflow.com" => "siliconflow",
            "api.hunyuan.cloud.tencent.com" => "hunyuan",
            _ => "custom"
        };
    }

    internal static string Service(ModelSettings settings) =>
        ModelSettings.TryGetAddress(settings.BaseUrl, out var endpoint) ? Service(endpoint) : "custom";

    internal static string ResolveSpelling(IEnumerable<string> offered, string entered)
    {
        var id = entered.Trim();
        return offered.FirstOrDefault(option => IdComparer.Equals(option, id)) ?? entered;
    }

    internal static bool IsRetired(string id, string service, DateTimeOffset now) => service switch
    {
        "ollama" or "lmstudio" or "chatgpt" => false,
        "custom" or "openrouter" => IsGatewayModelRetired(id, now),
        _ => HasShutdown(service, id, now)
    };

    private static bool IsGatewayModelRetired(string id, DateTimeOffset now)
    {
        // Respect explicit namespaces. A private ID such as team/gpt-4 may still be served.
        var slash = id.IndexOf('/');
        if (slash >= 0)
        {
            var vendor = id[..slash].ToLowerInvariant() switch
            {
                "openai" => "openai",
                "anthropic" => "claude",
                "google" or "models" => "gemini",
                "deepseek" => "deepseek",
                "bytedance" => "doubao",
                "tencent" => "hunyuan",
                "x-ai" or "xai" => "grok",
                "minimax" => "minimax",
                _ => null
            };
            return vendor != null && HasShutdown(vendor, id[(slash + 1)..], now);
        }

        // Aggregators also retire third-party models. Those dates only apply on their own hosts.
        bool Prefix(string prefix) => id.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
        if (Prefix("qwen") || Prefix("qwq-") || Prefix("qvq-")) return HasShutdown("qwen", id, now);
        if (Prefix("doubao-")) return HasShutdown("doubao", id, now);
        if (Prefix("hy") || Prefix("hunyuan")) return HasShutdown("hunyuan", id, now);
        if (Prefix("grok-")) return HasShutdown("grok", id, now);
        if (Prefix("minimax-") || Prefix("m2-")) return HasShutdown("minimax", id, now);
        if (Prefix("mistral-") || Prefix("codestral-")) return HasShutdown("mistral", id, now);

        return HasShutdown("openai", id, now) || HasShutdown("claude", id, now) ||
            HasShutdown("gemini", id, now) || HasShutdown("deepseek", id, now);
    }

    private static bool HasShutdown(string service, string id, DateTimeOffset now)
    {
        if (!Shutdowns.TryGetValue(service, out var models)) return false;
        if (service == "openai" && id.StartsWith("ft:", StringComparison.OrdinalIgnoreCase))
            id = id.Split(':', 3)[1];
        if (!models.TryGetValue(id, out var shutdown)) return false;
        var localTime = service is "openai" or "claude" or "gemini" or "mistral" or "grok"
            ? now.UtcDateTime
            : now.ToOffset(TimeSpan.FromHours(8)).DateTime;
        return shutdown <= DateOnly.FromDateTime(localTime);
    }

    internal static bool IsUnavailable(JsonElement entry, DateTimeOffset now)
    {
        if (entry.ValueKind != JsonValueKind.Object) return false;
        foreach (var field in entry.EnumerateObject())
            if (MarksUnavailable(field, now)) return true;
        return false;
    }

    private static bool MarksUnavailable(JsonProperty field, DateTimeOffset now)
    {
        var key = field.Name.Replace("_", "").Replace("-", "").ToLowerInvariant();
        var value = field.Value;
        var text = value.ValueKind == JsonValueKind.String ? value.GetString()?.Trim() : null;
        return key switch
        {
            "enabled" or "isenabled" or "active" or "isactive" or "available" or "isavailable"
                => ReadFlag(value, text) == false,
            "disabled" or "isdisabled" or "retired" or "isretired" or "deleted" or "isdeleted" or
                "archived" or "isarchived" or "shutdown" or "isshutdown" or "offline" or "isoffline"
                => ReadFlag(value, text) == true,
            "status" or "state" or "availability" or "lifecycle" or "lifecyclestate" or "lifecyclestatus" or "modelstatus"
                => IsTerminalStatus(text) || IsUnavailable(value, now),
            "shutdowndate" or "shutdownat" or "retirementdate" or "retiredat" or "retireat" or "expirationdate" or
                "expiresat" or "endoflifedate" or "endoflifeat" or "eoldate" or "offlineat" or "offlinedate" or
                "sunsetdate" or "sunsetat" or "retiredate"
                => Elapsed(value, text, now),
            _ => false
        };
    }

    private static bool IsTerminalStatus(string? text) =>
        text?.Replace("-", "").Replace("_", "").Replace(" ", "").ToLowerInvariant() is
            "retired" or "shutdown" or "disabled" or "deleted" or "unavailable" or "inactive" or "offline" or
            "removed" or "archived" or "decommissioned" or "deactivated" or "expired" or "endoflife" or
            "eol" or "已下线" or "已停用" or "已退役" or "已停止服务";

    private static bool? ReadFlag(JsonElement value, string? text)
    {
        if (value.ValueKind is JsonValueKind.True or JsonValueKind.False) return value.GetBoolean();
        if (bool.TryParse(text, out var flag)) return flag;
        if (value.ValueKind == JsonValueKind.Number) text = value.GetRawText();
        return text switch { "1" => true, "0" => false, _ => null };
    }

    private static bool Elapsed(JsonElement value, string? text, DateTimeOffset now)
    {
        if (value.ValueKind == JsonValueKind.Number) text = value.GetRawText();
        if (string.IsNullOrWhiteSpace(text)) return false;
        if (long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out var stamp))
        {
            if (stamp < 1_000_000_000) return false;
            var current = stamp >= 1_000_000_000_000 ? now.ToUnixTimeMilliseconds() : now.ToUnixTimeSeconds();
            return stamp <= current;
        }
        return text.Length >= 10 && DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var date) && date <= now;
    }
}
