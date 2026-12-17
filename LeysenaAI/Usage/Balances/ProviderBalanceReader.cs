using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;
using static LeysenaAI.ModelStream;

namespace LeysenaAI;

internal sealed record ProviderBalance(string Display, PlanQuotaWindow? Limit = null)
{
    internal PlanQuotaWindow[] Windows { get; private init; } = Limit is null ? [] : [Limit];

    internal static ProviderBalance Plan(string name, PlanQuotaWindow[] windows) =>
        new(name, windows.MaxBy(window => window.UsedPercent)) { Windows = windows };
}

// Only read official, same-origin endpoints with the selected connection's normal inference key.
// A model ID, a preset name on a different gateway or a generic /v1 path is not authorization.
internal static class ProviderBalanceReader
{
    private sealed record Route(string Provider, Uri Endpoint);

    // Links are fixed console destinations. A model name or a gateway masquerading
    // as a preset must never determine what the system browser opens.
    internal static string? Dashboard(ModelSettings settings)
    {
        if (!settings.IsConnectionValid) return null;
        if (settings.IsOfficialOpenAI && settings.PresetId is "" or "openai" or "custom")
            return OpenAiPlatform.Url(settings.HasChatGptPlan ? "plan" : "usage");
        if (settings.Provider == ModelProvider.Compatible && settings.PresetId is "" or "custom" or "hunyuan" &&
            settings.BaseUrl.TrimEnd('/') == ProviderCapabilities.LegacyHunyuan)
            return "https://console.cloud.tencent.com/expense/bill/view?tab=overview";
        var preset = ModelPresets.Match(settings);
        if (preset != null && settings.PresetId is not ("" or "custom") && preset.Id != settings.PresetId)
            return null;
        if (Resolve(settings) is { } route)
        {
            return route.Endpoint.IdnHost switch
            {
                "api.deepseek.com" => "https://platform.deepseek.com/",
                "api.moonshot.cn" => "https://platform.kimi.com/console/account",
                "api.moonshot.ai" => "https://platform.kimi.ai/console/account",
                "openrouter.ai" => "https://openrouter.ai/activity",
                "api.minimax.cn" => "https://platform.minimax.cn/console/usage",
                "api.minimax.io" => "https://platform.minimax.io/console/usage",
                "open.bigmodel.cn" or "bigmodel.cn" => settings.BaseUrl.TrimEnd('/').EndsWith("/api/paas/v4", StringComparison.Ordinal)
                    ? "https://bigmodel.cn/finance/expensebill/list" : "https://bigmodel.cn/coding-plan/personal/usage",
                "api.z.ai" => settings.BaseUrl.TrimEnd('/').EndsWith("/api/paas/v4", StringComparison.Ordinal)
                    ? "https://z.ai/manage-apikey/billing" : "https://z.ai/manage-apikey/coding-plan/personal/usage",
                _ => null
            };
        }
        return preset?.Id switch
        {
            "claude" => "https://platform.claude.com/spending/api-usage",
            "gemini" => "https://aistudio.google.com/usage",
            "qwen" => "https://bailian.console.aliyun.com/cn-beijing/costing-balance/usage-statistics",
            "hunyuan" => "https://console.cloud.tencent.com/tokenhub/monitor",
            "doubao" => "https://ark.volcengine.com/region:cn-beijing/usageTracking",
            "siliconflow" => "https://cloud.siliconflow.cn/bills",
            "grok" => "https://console.x.ai/team/default/usage",
            "mistral" => "https://admin.mistral.ai/organization/usage",
            _ => null
        };
    }

    private static Route? Resolve(ModelSettings settings)
    {
        if (settings.Id == Guid.Empty || !ModelSettings.TryGetAddress(settings.BaseUrl, out var address) ||
            address.Scheme != Uri.UriSchemeHttps || !address.IsDefaultPort) return null;

        Route? route = (address.IdnHost, settings.Provider, address.AbsolutePath.TrimEnd('/')) switch
        {
            ("api.deepseek.com", ModelProvider.Compatible, "" or "/v1") => new("deepseek", new(address, "/user/balance")),
            ("api.moonshot.cn" or "api.moonshot.ai", ModelProvider.Compatible, "/v1") => new("kimi", new(address, "/v1/users/me/balance")),
            ("openrouter.ai", ModelProvider.Compatible, "/api/v1") => new("openrouter", new(address, "/api/v1/key")),
            ("open.bigmodel.cn" or "bigmodel.cn" or "api.z.ai", ModelProvider.Compatible, "/api/paas/v4" or "/api/coding/paas/v4") or
            ("open.bigmodel.cn" or "bigmodel.cn" or "api.z.ai", ModelProvider.Claude, "/api/anthropic/v1") or
            ("open.bigmodel.cn" or "bigmodel.cn" or "api.z.ai", ModelProvider.OpenAI, "/api/v1") =>
                new("glm", new(address, "/api/monitor/usage/quota/limit")),
            ("api.minimax.cn" or "api.minimax.io", ModelProvider.Compatible, "/v1") or
            ("api.minimax.cn" or "api.minimax.io", ModelProvider.Claude, "/anthropic/v1") =>
                new("minimax", new(address, "/backend/account/token_plan/remains_percent")),
            _ => null
        };
        if (route == null || (settings.PresetId is not ("" or "custom") && settings.PresetId != route.Provider))
            return null;
        return route;
    }

    internal static bool Supports(ModelSettings settings) => Resolve(settings) != null;
    internal static string Label(ModelSettings settings) => Resolve(settings)?.Provider switch
    {
        "openrouter" => "可用预算",
        "glm" => "额度来源",
        "minimax" when !MiniMaxWallet(settings.ResolveKey()) => "额度来源",
        _ => "账户余额"
    };

    // MiniMax CLI routes pay-as-you-go inference keys separately from plan keys.
    // https://github.com/MiniMax-AI/cli/blob/main/src/client/endpoints.ts
    private static bool MiniMaxWallet(string key) => key.StartsWith("sk-api-", StringComparison.Ordinal);

    // The pool is account-wide, but not all text models consume both windows.
    internal static bool WeeklyOnly(ModelSettings settings) =>
        (string.Equals(settings.Model, "MiniMax-M4", StringComparison.OrdinalIgnoreCase) ||
         string.Equals(settings.Model, "DeepSeek-Flash", StringComparison.OrdinalIgnoreCase)) &&
        Resolve(settings)?.Provider == "minimax" && !MiniMaxWallet(settings.ResolveKey());

    internal static async Task<string> ReadAsync(ModelSettings settings, WorkspaceStore store, CancellationToken token) =>
        (await ReadDetailsAsync(settings, store, token)).Display;

    internal static async Task<ProviderBalance> ReadDetailsAsync(ModelSettings settings, WorkspaceStore store, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var route = Resolve(settings) ?? throw new AssistantException("此连接未提供可查询的额度接口。");
        var key = settings.ResolveKey();
        if (key.Length == 0 || key.Any(c => c is < '!' or > '~'))
            throw new AssistantException("请先在模型中心配置有效的 API 密钥。");
        var wallet = route.Provider == "minimax" && MiniMaxWallet(key);
        var endpoint = wallet ? new Uri(route.Endpoint, "/account/query_balance") : route.Endpoint;

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(12));
        try
        {
            using var lease = store.Network.Open();
            using var request = new HttpRequestMessage(HttpMethod.Get, endpoint);
            // GLM's official monitor plugin sends the key without a Bearer prefix.
            if (route.Provider == "glm")
                request.Headers.TryAddWithoutValidation("Authorization", key);
            else
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
            request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            using var response = await lease.Http.Models.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
            if (!response.IsSuccessStatusCode)
                throw new AssistantException(response.StatusCode switch
                {
                    HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden when route.Provider == "glm" =>
                        "当前密钥无法查询 GLM Coding Plan，请在服务商控制台核对套餐和密钥类型。",
                    HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden => "无法查询额度，请检查此连接的 API 密钥和查询权限。",
                    HttpStatusCode.TooManyRequests => "查询过于频繁，请稍后再试。",
                    _ => $"额度查询失败（HTTP {(int)response.StatusCode}）。"
                }, response.StatusCode);
            byte[] bytes;
            try { bytes = await ModelClient.ReadBoundedAsync(response, 128 * 1024, deadline.Token); }
            catch (AssistantException) { throw InvalidReading(); }
            deadline.Token.ThrowIfCancellationRequested();
            using var doc = JsonDocument.Parse(bytes, new JsonDocumentOptions { MaxDepth = 16 });
            var root = doc.RootElement;
            if (Property(root, "error").ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null))
                throw InvalidReading();
            return route.Provider switch
            {
                "deepseek" => DeepSeek(root),
                "kimi" => Kimi(root, route.Endpoint),
                "openrouter" => OpenRouter(Property(root, "data")),
                "glm" => GlmPlan(root),
                "minimax" => MiniMax(root, endpoint, wallet),
                _ => throw InvalidReading()
            };
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        { throw new AssistantException("查询额度超时，请稍后重试。"); }
        catch (Exception error) when (error is HttpRequestException or IOException or ObjectDisposedException)
        { throw new AssistantException("无法连接额度查询服务，请检查网络和代理。"); }
        catch (Exception error) when (error is JsonException or FormatException or ArgumentException)
        { throw InvalidReading(); }
    }

    private static AssistantException InvalidReading() => new("服务商未返回有效额度，请在官网查看。");

    private static decimal? Amount(JsonElement parent, string field)
    {
        var value = Property(parent, field);
        if (value.ValueKind == JsonValueKind.Number && value.TryGetDecimal(out var number)) return number;
        return value.ValueKind == JsonValueKind.String && value.GetString() is { Length: > 0 and <= 40 } text &&
            decimal.TryParse(text, NumberStyles.AllowDecimalPoint | NumberStyles.AllowLeadingSign,
                CultureInfo.InvariantCulture, out number) ? number : null;
    }

    private static string Money(decimal amount, string currency) =>
        currency + amount.ToString("0.00##########################", CultureInfo.InvariantCulture);

    private static ProviderBalance DeepSeek(JsonElement root)
    {
        var balances = Property(root, "balance_infos");
        if (balances.ValueKind != JsonValueKind.Array || balances.GetArrayLength() is < 1 or > 2) throw InvalidReading();
        var values = new Dictionary<string, string>();
        foreach (var item in balances.EnumerateArray())
        {
            var unit = Text(item, "currency") switch { "CNY" => "¥", "USD" => "$", _ => throw InvalidReading() };
            if (Amount(item, "total_balance") is not { } amount || !values.TryAdd(unit, Money(amount, unit)))
                throw InvalidReading();
        }
        return new(string.Join(" · ", values.Values));
    }

    private static ProviderBalance Kimi(JsonElement root, Uri endpoint)
    {
        var code = Property(root, "code");
        if ((code.ValueKind != JsonValueKind.Undefined && Amount(root, "code") != 0) ||
            Property(root, "status").ValueKind == JsonValueKind.False ||
            Amount(Property(root, "data"), "available_balance") is not { } balance) throw InvalidReading();
        return new(Money(balance, endpoint.IdnHost == "api.moonshot.cn" ? "¥" : "$"));
    }

    private static DateTimeOffset? ResetTime(JsonElement item, string field)
    {
        var value = Amount(item, field);
        if (value is not (>= 1_000_000_000_000 and <= 253_402_300_799_999) || value % 1 != 0) return null;
        return DateTimeOffset.FromUnixTimeMilliseconds((long)value);
    }

    // https://github.com/zai-org/zcode/blob/main/docs/bigmodel-coding-plan-usage-quota.md
    // There is no fixed array order and some plans omit the weekly or monthly pool.
    private static ProviderBalance GlmPlan(JsonElement root)
    {
        var limits = Property(Property(root, "data"), "limits");
        if (Amount(root, "code") != 200 || Property(root, "success").ValueKind == JsonValueKind.False ||
            limits.ValueKind != JsonValueKind.Array || limits.GetArrayLength() == 0)
            throw new AssistantException("当前密钥未返回 GLM Coding Plan 额度，请在控制台核对套餐和密钥类型。");
        var windows = new List<PlanQuotaWindow>();
        foreach (var item in limits.EnumerateArray())
        {
            (string label, int? minutes) = (Text(item, "type"), Amount(item, "unit"), Amount(item, "number")) switch
            {
                ("TOKENS_LIMIT" or "CREDIT_LIMIT", 3, 5) => ("5h · GLM", 300),
                ("TOKENS_LIMIT" or "CREDIT_LIMIT", 6, 1) => ("7d · GLM", 10080),
                ("TIME_LIMIT", 5, 1) => ("每月 MCP 工具", (int?)null),
                _ => ("", null)
            };
            if (label.Length == 0) continue;
            if (Amount(item, "percentage") is not { } used || used is < 0 or > 100 ||
                windows.Any(window => window.Label == label)) throw InvalidReading();
            windows.Add(new("budget", label, (double)used, minutes, ResetTime(item, "nextResetTime")));
        }
        if (windows.Count == 0) throw InvalidReading();
        return ProviderBalance.Plan("GLM Coding Plan", windows.OrderBy(w => w.Minutes ?? int.MaxValue).ToArray());
    }

    // https://platform.minimax.cn/docs/m-plan/usage-rules
    // The current endpoint reports used and total percentages, avoiding the
    // ambiguous usage_count field returned by older versions of the CLI API.
    private static ProviderBalance MiniMax(JsonElement root, Uri endpoint, bool wallet)
    {
        if (Amount(Property(root, "base_resp"), "status_code") != 0) throw InvalidReading();
        if (wallet)
        {
            if (Amount(root, "available_amount") is not { } amount) throw InvalidReading();
            var currency = Text(root, "currency") switch
            {
                "CNY" => "¥",
                "USD" => "$",
                null => endpoint.IdnHost == "api.minimax.cn" ? "¥" : "$",
                _ => throw InvalidReading()
            };
            return new(Money(amount, currency));
        }
        var pools = Property(root, "model_remains");
        if (pools.ValueKind != JsonValueKind.Array || pools.GetArrayLength() != 1 ||
            Text(pools[0], "model_name") != "general") throw InvalidReading();
        var pool = pools[0];
        var windows = new List<PlanQuotaWindow>();
        AddWindow("current_interval", "end_time", "5h · MiniMax", 300);
        AddWindow("current_weekly", "weekly_end_time", "7d · MiniMax", 10080);
        if (windows.Count == 0) throw InvalidReading();
        return ProviderBalance.Plan("MiniMax 订阅", windows.ToArray());

        void AddWindow(string prefix, string end, string label, int minutes)
        {
            var status = Amount(pool, prefix + "_status");
            if (status == 3 || Property(pool, prefix + "_status").ValueKind == JsonValueKind.Undefined) return;
            if (status is not (1 or 2)) throw InvalidReading();
            var used = Percent(prefix + "_used_percent");
            var total = Percent(prefix + "_total_percent");
            if (total <= 0 || used > total) throw InvalidReading();
            windows.Add(new("budget", label, (double)(used / total * 100), minutes, ResetTime(pool, end)));
        }
        decimal Percent(string field)
        {
            var text = Text(pool, field);
            if (text is not { Length: >= 2 and <= 20 } || !text.EndsWith('%') ||
                !decimal.TryParse(text.AsSpan(0, text.Length - 1), NumberStyles.AllowDecimalPoint,
                    CultureInfo.InvariantCulture, out var percent)) throw InvalidReading();
            return percent;
        }
    }

    // /credits requires an administrative key. /key exposes only the current key's own usable budget.
    private static ProviderBalance OpenRouter(JsonElement data)
    {
        var budget = Property(data, "effective_budget");
        var scoped = budget.ValueKind == JsonValueKind.Object;
        var source = scoped ? budget : data;
        var field = scoped ? "remaining_usd" : "limit_remaining";
        if (Amount(source, field) is not { } remaining)
        {
            if (!scoped && Property(data, "limit").ValueKind == JsonValueKind.Null &&
                Property(data, field).ValueKind == JsonValueKind.Null)
                throw new AssistantException("此密钥未设置独立预算，账户余额请在 OpenRouter 官网查看。");
            throw InvalidReading();
        }
        var display = Money(remaining, "$");
        if (Amount(source, scoped ? "limit_usd" : "limit") is not { } total ||
            total <= 0 || remaining < 0 || remaining > total)
            return new(display);
        var interval = Text(source, scoped ? "reset_interval" : "limit_reset");
        (string label, int? minutes) = interval switch
        {
            "daily" => ("1d · API 预算", 1440),
            "weekly" => ("7d · API 预算", 10080),
            "monthly" => ("每月 API 预算", (int?)null),
            _ => ("API 预算", null)
        };
        DateTimeOffset? reset = null;
        var timestamp = Property(source, "resets_at");
        if (timestamp.ValueKind == JsonValueKind.String && timestamp.GetString() is { Length: >= 20 } value &&
            (value.EndsWith('Z') || value[^6] is '+' or '-') && timestamp.TryGetDateTimeOffset(out var at))
            reset = at;
        return new(display, new PlanQuotaWindow("budget", label, (double)((1 - remaining / total) * 100), minutes, reset));
    }
}
