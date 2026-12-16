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
        if (endpoint.IsLoopback && endpoint.Port is 11434 or 1234) return endpoint.Port == 11434 ? "ollama" : "lmstudio";
        foreach (var preset in ModelPresets.All)
        {
            if (!Uri.TryCreate(preset.BaseUrl, UriKind.Absolute, out var known)) continue;
            if (known.IdnHost.Equals(endpoint.IdnHost, StringComparison.OrdinalIgnoreCase) && known.Port == endpoint.Port)
                return preset.Id;
        }
        if (endpoint.IdnHost.EndsWith(".maas.aliyuncs.com", StringComparison.OrdinalIgnoreCase) ||
            endpoint.IdnHost is "dashscope-intl.aliyuncs.com" or "dashscope-us.aliyuncs.com") return "qwen";
        if (endpoint.IdnHost == "api.minimax.io") return "minimax";
        if (endpoint.IdnHost == "api.siliconflow.com") return "siliconflow";
        if (endpoint.IdnHost == "api.hunyuan.cloud.tencent.com") return "hunyuan";
        return "custom";
    }

    internal static string Service(ModelSettings settings) =>
        ModelSettings.TryGetAddress(settings.BaseUrl, out var endpoint) ? Service(endpoint) : "custom";

    internal static string ResolveSpelling(IEnumerable<string> offered, string entered)
    {
        var id = entered.Trim();
        return offered.FirstOrDefault(option => IdComparer.Equals(option, id)) ?? entered;
    }

    internal static bool IsRetired(string id, string service, DateTimeOffset now)
    {
        if (service is "ollama" or "lmstudio" or "chatgpt") return false;
        if (service is "custom" or "openrouter")
        {
            // Only recognize exact vendor IDs. A private deployment such as team/gpt-4
            // is not the public gpt-4 endpoint, and could still be served.
            var slash = id.IndexOf('/');
            if (slash >= 0)
            {
                service = id[..slash].ToLowerInvariant() switch
                {
                    "openai" => "openai", "anthropic" => "claude", "google" or "models" => "gemini",
                    "deepseek" => "deepseek", "bytedance" => "doubao", "tencent" => "hunyuan",
                    "x-ai" or "xai" => "grok", "minimax" => "minimax", _ => ""
                };
                id = id[(slash + 1)..];
            }
            else
            {
                // Aggregators also retire third-party models. Those dates only apply on their own hosts.
                bool Prefix(string prefix) => id.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
                if (Prefix("qwen") || Prefix("qwq-") || Prefix("qvq-")) service = "qwen";
                else if (Prefix("doubao-")) service = "doubao";
                else if (Prefix("hy") || Prefix("hunyuan")) service = "hunyuan";
                else if (Prefix("grok-")) service = "grok";
                else if (Prefix("minimax-") || Prefix("m2-")) service = "minimax";
                else if (Prefix("mistral-") || Prefix("codestral-")) service = "mistral";
                else return HasShutdown("openai", id, now) || HasShutdown("claude", id, now) ||
                    HasShutdown("gemini", id, now) || HasShutdown("deepseek", id, now);
            }
        }
        return HasShutdown(service, id, now);
    }

    private static bool HasShutdown(string service, string id, DateTimeOffset now)
    {
        if (!Shutdowns.TryGetValue(service, out var models)) return false;
        if (service == "openai" && id.StartsWith("ft:", StringComparison.OrdinalIgnoreCase))
            id = id.Split(':', 3)[1];
        var date = service is "openai" or "claude" or "gemini" or "mistral" or "grok" ? now.UtcDateTime : now.ToOffset(TimeSpan.FromHours(8)).DateTime;
        return models.TryGetValue(id, out var shutdown) && shutdown <= DateOnly.FromDateTime(date);
    }

    internal static bool IsUnavailable(JsonElement entry, DateTimeOffset now)
    {
        if (entry.ValueKind != JsonValueKind.Object) return false;
        foreach (var field in entry.EnumerateObject())
        {
            var key = field.Name.Replace("_", "").Replace("-", "").ToLowerInvariant();
            var value = field.Value;
            var text = value.ValueKind == JsonValueKind.String ? value.GetString()?.Trim() : null;
            switch (key)
            {
                case "enabled" or "isenabled" or "active" or "isactive" or "available" or "isavailable":
                    if (value.ValueKind == JsonValueKind.False || IsFlag(value, text, false)) return true;
                    break;
                case "disabled" or "isdisabled" or "retired" or "isretired" or "deleted" or "isdeleted"
                    or "archived" or "isarchived" or "shutdown" or "isshutdown" or "offline" or "isoffline":
                    if (value.ValueKind == JsonValueKind.True || IsFlag(value, text, true)) return true;
                    break;
                case "status" or "state" or "availability" or "lifecycle" or "lifecyclestate" or "lifecyclestatus" or "modelstatus":
                    if (text?.Replace("-", "").Replace("_", "").Replace(" ", "").ToLowerInvariant() is
                        "retired" or "shutdown" or "disabled" or "deleted" or "unavailable" or "inactive" or "offline" or
                        "removed" or "archived" or "decommissioned" or "deactivated" or "expired" or "endoflife" or
                        "eol" or "已下线" or "已停用" or "已退役" or "已停止服务") return true;
                    if (value.ValueKind == JsonValueKind.Object && IsUnavailable(value, now)) return true;
                    break;
                case "shutdowndate" or "shutdownat" or "retirementdate" or "retiredat" or "retireat" or "expirationdate"
                    or "expiresat" or "endoflifedate" or "endoflifeat" or "eoldate" or "offlineat" or "offlinedate"
                    or "sunsetdate" or "sunsetat" or "retiredate":
                    if (Elapsed(value, text, now)) return true;
                    break;
            }
        }
        return false;
    }

    private static bool IsFlag(JsonElement value, string? text, bool expected) =>
        bool.TryParse(text, out var flag) ? flag == expected :
        (value.ValueKind == JsonValueKind.Number ? value.GetRawText() : text) == (expected ? "1" : "0");

    private static bool Elapsed(JsonElement value, string? text, DateTimeOffset now)
    {
        if (value.ValueKind == JsonValueKind.Number) text = value.GetRawText();
        if (string.IsNullOrWhiteSpace(text)) return false;
        if (long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out var stamp))
            return stamp >= 1_000_000_000 && (stamp >= 1_000_000_000_000 ? stamp <= now.ToUnixTimeMilliseconds() : stamp <= now.ToUnixTimeSeconds());
        return text.Length >= 10 && DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var date) && date <= now;
    }
}
