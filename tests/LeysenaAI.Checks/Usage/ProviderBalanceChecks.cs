using System.IO;
using System.Net;
using System.Net.Http;
using LeysenaAI;

internal static partial class Checks
{
    private sealed class BalanceMock : HttpMessageHandler
    {
        internal string Json = "";
        internal string? Url;
        internal int Requests;
        internal HttpStatusCode Status = HttpStatusCode.OK;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Requests++;
            Url = request.RequestUri!.AbsoluteUri;
            var auth = request.RequestUri.AbsolutePath switch
            {
                "/api/monitor/usage/quota/limit" => "fixture-token",
                "/account/query_balance" => "Bearer sk-api-fixture-token",
                _ => "Bearer fixture-token"
            };
            Verify(request.Method == HttpMethod.Get && request.Content == null &&
                request.Headers.GetValues("Authorization").Single() == auth,
                "read-only quota queries use only the current connection's key and provider-specific scheme");
            return Task.FromResult(new HttpResponseMessage(Status) { Content = new StringContent(Json) });
        }
    }

    private static async Task ProviderBalanceChecks(string root)
    {
        var handler = new BalanceMock();
        using var store = new WorkspaceStore(Path.Combine(root, "provider-balance"), handler);
        static ModelSettings Profile(string id) => new()
        {
            PresetId = id, Provider = ModelProvider.Compatible, BaseUrl = ModelPresets.Find(id)!.BaseUrl, ApiKey = "fixture-token"
        };
        var deepseek = Profile("deepseek");
        var kimi = Profile("kimi");
        var router = Profile("openrouter");
        var glm = Profile("glm");
        var mini = Profile("minimax");
        var wallet = mini with { ApiKey = "sk-api-fixture-token" };
        foreach (var preset in ModelPresets.All)
        {
            var profile = Profile(preset.Id) with { Provider = preset.Provider };
            string? dashboard = ProviderBalanceReader.Dashboard(profile);
            if (preset.Id is "custom" or "ollama" or "lmstudio")
                Verify(dashboard == null, "no vendor console for custom or local gateways");
            else
                Verify(Uri.TryCreate(dashboard, UriKind.Absolute, out var url) &&
                    url.Scheme == "https" && url.UserInfo == "" && !dashboard!.Contains("fixture-token"),
                    $"official console without credentials for {preset.Id}");
            Verify(ProviderBalanceReader.Dashboard(profile with { BaseUrl = "https://proxy.invalid/v1" }) == null,
                "a user-defined host does not inherit its preset's console");
        }
        Task<ProviderBalance> Read(ModelSettings model) =>
            ProviderBalanceReader.ReadDetailsAsync(model, store, CancellationToken.None);
        async Task Reject(ModelSettings model)
        {
            try { await Read(model); throw new InvalidOperationException("invalid balance accepted"); }
            catch (AssistantException error)
            {
                Verify(!error.Message.Contains("fixture-token"), "provider errors never echo credentials");
            }
        }
        foreach (var model in new[]
        {
            ModelSettings.Unconfigured, Profile("siliconflow"), deepseek with { BaseUrl = "https://api.deepseek.com.evil.test" },
            deepseek with { BaseUrl = "https://api.deepseek.com:8443" }, deepseek with { BaseUrl = "https://api.deepseek.com/gateway/v1" },
            deepseek with { BaseUrl = "https://api.deepseek.com/v1?query" }, deepseek with { BaseUrl = "http://api.deepseek.com/v1" },
            deepseek with { BaseUrl = kimi.BaseUrl }, router with { Provider = ModelProvider.Claude },
            glm with { BaseUrl = "https://api.z.ai.proxy.invalid/api/coding/paas/v4" },
            glm with { Provider = ModelProvider.OpenAI }, mini with { Provider = ModelProvider.Claude },
            mini with { BaseUrl = "https://api.minimax.cn/v1/#key" },
            router with { BaseUrl = "https://openrouter.ai@other.test/api/v1" }
        })
        {
            Verify(!ProviderBalanceReader.Supports(model) && ProviderBalanceReader.Label(model).Length > 0,
                "unrelated gateways, retired APIs and mismatched presets stay local");
            await Reject(model);
        }
        await Reject(deepseek with { PresetId = "custom", ApiKey = "" });
        await Reject(deepseek with { ApiKey = "invalid\r\nvalue" });
        Verify(handler.Requests == 0, "invalid connections never send keys");

        handler.Json = """{"balance_infos":[{"currency":"CNY","total_balance":"12.34"},{"currency":"USD","total_balance":"0"}]}""";
        Verify(await Read(deepseek with { BaseUrl = "https://api.deepseek.com/v1/", PresetId = "custom" })
            is { Display: "¥12.34 · $0.00", Limit: null } && handler.Url == "https://api.deepseek.com/user/balance",
            "same-origin custom profile, separate currencies and explicit zero");
        handler.Json = """{"code":0,"data":{"available_balance":49.58894,"cash_balance":3}}""";
        Verify(await ProviderBalanceReader.ReadAsync(kimi, store, CancellationToken.None) == "¥49.58894" &&
            handler.Url == "https://api.moonshot.cn/v1/users/me/balance", "Kimi includes vouchers in available CNY");
        Verify((await Read(kimi with { BaseUrl = "https://api.moonshot.ai/v1" })).Display == "$49.58894" &&
            handler.Url == "https://api.moonshot.ai/v1/users/me/balance", "international billing never routes to mainland");
        handler.Json = """{"available_amount":"12.30","cash_balance":"1.00","base_resp":{"status_code":0}}""";
        Verify((await Read(wallet)) is { Display: "¥12.30", Limit: null, Windows.Length: 0 } &&
            handler.Url == "https://api.minimax.cn/account/query_balance" &&
            ProviderBalanceReader.Label(wallet) == "账户余额", "MiniMax pay-as-you-go available amount");
        var international = wallet with { BaseUrl = "https://api.minimax.io/anthropic/v1", Provider = ModelProvider.Claude, PresetId = "custom" };
        Verify((await Read(international)).Display == "$12.30" &&
            handler.Url == "https://api.minimax.io/account/query_balance" &&
            ProviderBalanceReader.Dashboard(international) == "https://platform.minimax.io/console/usage",
            "MiniMax international billing and console stay international");
        handler.Json = """
            {"model_remains":[{"model_name":"general",
             "current_interval_used_percent":"8.5%","current_interval_total_percent":"100%","current_interval_status":1,
             "end_time":1912345678000,
             "current_weekly_used_percent":"19%","current_weekly_total_percent":"100%","current_weekly_status":1,
             "weekly_end_time":1912545678000}],"base_resp":{"status_code":0}}
            """;
        var plans = await Read(mini);
        using (var monitor = new PlanQuotaMonitor(null, false))
        using (var card = new ChatQuota(store, monitor))
        {
            card.Select(mini with { Model = "MiniMax-M4" });
            await card.RefreshAsync();
            Verify(card.Meters is [{ Remaining: "81%" }] && card.HasDashboard && card.Notice.Contains("每周"),
                "MiniMax weekly-only models display only the applicable plan window");
            var before = handler.Requests;
            card.Select(mini with { Model = "MiniMax-M3.1-Flash" });
            Verify(card.Meters.Length == 2 && handler.Requests == before, "same subscription can expose both windows without requerying");
        }
        Verify(ProviderBalanceReader.WeeklyOnly(mini with { Model = "MiniMax-M4" }) &&
            ProviderBalanceReader.WeeklyOnly(mini with { Model = "DeepSeek-Flash" }) &&
            !ProviderBalanceReader.WeeklyOnly(mini with { Model = "MiniMax-M3.1-Flash" }) &&
            !ProviderBalanceReader.WeeklyOnly(wallet with { Model = "MiniMax-M4" }) &&
            !ProviderBalanceReader.WeeklyOnly(deepseek with { Model = "DeepSeek-Flash" }),
            "MiniMax weekly-only rules never apply to other providers, models or pay-as-you-go keys");
        Verify(handler.Url == "https://api.minimax.cn/backend/account/token_plan/remains_percent" &&
            plans.Windows is [{ UsedPercent: 8.5, Minutes: 300 }, { UsedPercent: 19, Minutes: 10080 }] &&
            plans.Windows[0].ResetsAt == DateTimeOffset.FromUnixTimeMilliseconds(1912345678000) &&
            plans.Limit == plans.Windows[1] && ProviderBalanceReader.Label(mini) == "额度来源",
            "MiniMax reports distinct used percentages and resets for each plan window");
        handler.Json = """
            {"model_remains":[{"model_name":"general","current_interval_status":3,
             "current_weekly_status":2,"current_weekly_used_percent":"100%","current_weekly_total_percent":"100%"}],
             "base_resp":{"status_code":0}}
            """;
        Verify((await Read(mini)).Windows is [{ UsedPercent: 100, Minutes: 10080, ResetsAt: null }],
            "MiniMax unlimited window is hidden and depleted window remains visible");
        handler.Json = handler.Json.Replace("used_percent\":\"100%", "used_percent\":\"110%");
        await Reject(mini);
        handler.Json = """{"available_amount":"777","base_resp":{"status_code":1003}}""";
        await Reject(wallet);
        handler.Json = """
            {"code":200,"success":true,"data":{"limits":[
              {"type":"TIME_LIMIT","unit":5,"number":1,"percentage":9},
              {"type":"TOKENS_LIMIT","unit":6,"number":1,"percentage":99,"nextResetTime":1912545678000},
              {"type":"CREDIT_LIMIT","unit":3,"number":5,"percentage":15,"nextResetTime":1912345678000},
              {"type":"UNSUPPORTED","unit":6,"number":1,"percentage":100}
            ]}}
            """;
        var coding = await Read(glm);
        Verify(handler.Url == "https://open.bigmodel.cn/api/monitor/usage/quota/limit" &&
            coding.Windows is [{ UsedPercent: 15, Minutes: 300 }, { UsedPercent: 99, Minutes: 10080 },
                { UsedPercent: 9, Minutes: null, ResetsAt: null }] &&
            coding.Limit == coding.Windows[1] && coding.Limit.ResetsAt == DateTimeOffset.FromUnixTimeMilliseconds(1912545678000),
            "GLM orders known plan windows independently of array position and preserves optional timestamps");
        var zai = glm with { BaseUrl = "https://api.z.ai/api/coding/paas/v4", PresetId = "custom" };
        Verify((await Read(zai)).Windows.Length == 3 && handler.Url == "https://api.z.ai/api/monitor/usage/quota/limit" &&
            ProviderBalanceReader.Dashboard(zai) == "https://z.ai/manage-apikey/coding-plan/personal/usage", "international GLM coding route");
        var bigModel = glm with { BaseUrl = "https://bigmodel.cn/api/anthropic/v1", Provider = ModelProvider.Claude, PresetId = "custom" };
        Verify((await Read(bigModel)).Windows.Length == 3 && handler.Url == "https://bigmodel.cn/api/monitor/usage/quota/limit" &&
            ProviderBalanceReader.Dashboard(bigModel) == "https://bigmodel.cn/coding-plan/personal/usage", "BigModel same-origin Messages route");
        handler.Json = handler.Json.Replace("\"UNSUPPORTED\"", "\"TOKENS_LIMIT\"");
        await Reject(glm);
        handler.Json = """{"code":1113,"success":false,"msg":"fixture-token"}""";
        await Reject(glm);
        handler.Json = """{"code":401,"data":{"available_balance":123}}""";
        await Reject(kimi);
        handler.Json = """{"data":{"effective_budget":{"limit_usd":50,"remaining_usd":17.5,"reset_interval":"weekly","resets_at":"2030-10-12T00:00:00.000Z"},"limit":100,"limit_remaining":74.5}}""";
        var scoped = await Read(router);
        Verify(scoped.Display == "$17.50" && scoped.Windows.Single() == scoped.Limit &&
            scoped.Limit is { UsedPercent: 65, Minutes: 10080, Label: "7d · API 预算" } &&
            scoped.Limit.ResetsAt == new DateTimeOffset(2030, 10, 12, 0, 0, 0, TimeSpan.Zero) &&
            handler.Url == "https://openrouter.ai/api/v1/key" && ProviderBalanceReader.Label(router) == "可用预算",
            "current effective budget takes precedence over the standalone key cap");
        handler.Json = """{"data":{"limit":20,"limit_remaining":0,"limit_reset":"monthly"}}""";
        Verify(await Read(router) is { Display: "$0.00", Limit: { UsedPercent: 100, Minutes: null, ResetsAt: null } },
            "no inferred reset timestamp or fixed length for calendar months");
        handler.Json = """{"data":{"limit":null,"limit_remaining":null}}""";
        await Reject(router);
        handler.Json = """{"balance_infos":[{"currency":"CNY","total_balance":"nan"}]}""";
        await Reject(deepseek);
        handler.Json = new string('a', 140 * 1024);
        await Reject(deepseek);
        handler.Status = HttpStatusCode.Forbidden;
        handler.Json = "fixture-token";
        await Reject(router);
        var requests = handler.Requests;
        try
        {
            await ProviderBalanceReader.ReadAsync(deepseek, store, new CancellationToken(true));
            throw new InvalidOperationException("cancelled balance query started");
        }
        catch (OperationCanceledException) { Verify(handler.Requests == requests, "cancel before dispatch"); }
        Console.WriteLine("Verified official provider balances, key budgets, reset timing and credential isolation.");
    }
}
