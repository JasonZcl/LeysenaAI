using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using LeysenaAI;

internal static partial class Checks
{
    private sealed class SwitchedConnectionMock : HttpMessageHandler
    {
        internal readonly TaskCompletionSource<HttpResponseMessage> First = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal int Requests;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Requests++;
            if (request.RequestUri!.Host == "api.deepseek.com") return First.Task;
            if (request.RequestUri.Host == "api.moonshot.cn")
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"code":0,"data":{"available_balance":23.5}}""")
                });
            Verify(request.Method == HttpMethod.Post && request.RequestUri.Host == "gateway.example",
                "limits never require a second inference request");
            var reply = new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("""{"choices":[{"message":{"role":"assistant","content":"ok"}}]}""", Encoding.UTF8, "application/json")
            };
            reply.Headers.Add("x-ratelimit-limit-tokens", "4000");
            reply.Headers.Add("x-ratelimit-remaining-tokens", "3000");
            reply.Headers.Add("x-ratelimit-reset-tokens", "3m");
            return Task.FromResult(reply);
        }
    }

    private static async Task ChatQuotaChecks(string root)
    {
        var mock = new SwitchedConnectionMock();
        using var session = new WorkspaceSession(new WorkspaceStore(Path.Combine(root, "switch-quota"), mock));
        static ModelSettings Api(string id) => new()
        {
            PresetId = id, BaseUrl = ModelPresets.Find(id)!.BaseUrl, Provider = ModelProvider.Compatible, ApiKey = "fixture",
            Model = "sample"
        };
        var first = Api("deepseek");
        var second = Api("kimi");
        var chat = session.ChatQuota;
        session.SaveModel(first, true);
        var delayed = session.RefreshPlanAsync();
        Verify(chat.IsBusy && !chat.ShowAmount, "first provider balance queried asynchronously");
        session.SaveModel(second, true);
        session.UpdateVisibleQuota();
        for (var i = 0; chat.IsBusy && i < 50; i++) await Task.Delay(10);
        Verify(chat.Amount == "¥23.50" && !chat.HasMeter && mock.Requests == 2, "provider selection automatically queries the new balance");
        mock.First.SetResult(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent("""{"balance_infos":[{"currency":"CNY","total_balance":"12.34"}]}""")
        });
        await delayed;
        session.UpdateVisibleQuota();
        Verify(chat.Amount == "¥23.50" && !chat.IsBusy && mock.Requests == 2, "late balance cannot replace the selected connection's value");
        var custom = Api("custom") with { BaseUrl = "https://gateway.example/v1" };
        session.SaveModel(custom, true);
        session.UpdateVisibleQuota();
        Verify(!chat.ShowAmount && !chat.HasMeter && mock.Requests == 2, "unknown gateway gets no balance probes and inherits no data");
        await session.Client.ReplyAsync(custom, [], new ChatMessage { IsUser = true, Text = "test" }, _ => { }, default);
        Verify(chat.Meters is [{ Remaining: "75%", Title: "Token 限额", ResetAt: not null }] &&
            !chat.Membership && !session.Quota.CanReset && mock.Requests == 3, "actual reply headers drive the selected API rate card");
        session.SelectModel(second.Id, second.Model);
        Verify(!chat.HasMeter && chat.Amount == "¥23.50", "switching back reuses only the selected provider's fresh balance");
        session.SelectModel(custom.Id, custom.Model);
        Verify(chat.HasMeter && !chat.ShowAmount, "rate windows cached only by connection and model");
        session.SelectModel(custom.Id, "SAMPLE");
        Verify(chat.Meters is [{ Remaining: "75%" }], "case-only selection keeps the same model rate window");
        chat.Observe(custom, [new("api", "Token 限额", 99, 10, DateTimeOffset.UtcNow.AddMinutes(10))], DateTimeOffset.UtcNow.AddMinutes(-1));
        Verify(chat.Meters is [{ Remaining: "75%" }], "an older response cannot replace a more recent rate window");
        session.SelectModel(custom.Id, "sample-other");
        Verify(!chat.HasMeter, "different model on the same gateway does not inherit rate windows");
        session.SelectModel(custom.Id, custom.Model);
        session.SaveModel(custom with { ApiKey = "new-test-key" }, true);
        Verify(!chat.HasMeter, "changing credentials on the same connection drops old windows");

        var now = DateTimeOffset.UtcNow;
        var account = new ChatGptAccount(Guid.NewGuid(), "client", "sub", "test@example.org", "fake", "", "",
            ChatGptAuthorization.DirectScope, default, default);
        PlanQuotaSnapshot Reading(int count, int used) => PlanQuotaSnapshot.Parse(
            JsonSerializer.SerializeToElement(new { account = new { type = "chatgpt", email = account.Email } }),
            JsonSerializer.SerializeToElement(new { rateLimits = new { primary = new { usedPercent = used,
                windowDurationMins = 10080, resetsAt = now.AddDays(5).ToUnixTimeSeconds() } },
                rateLimitResetCredits = new { availableCount = count } }), now);
        using var plan = new PlanQuotaMonitor(_ => Task.FromResult(Reading(2, 50)), true);
        plan.SetAccount(account.Id, account);
        await plan.RefreshAsync();
        var consumed = 0;
        var completion = new TaskCompletionSource<PlanQuotaSnapshot>();
        Task<PlanQuotaSnapshot> Simulate(PlanQuotaSnapshot old, string address, Guid request, CancellationToken ct)
        {
            Verify(request != Guid.Empty && address == account.Email && old.ResetCredits == 2, "only redeem the confirmed snapshot");
            consumed++;
            return completion.Task;
        }
        await plan.ConfirmResetAsync(Simulate);
        Verify(consumed == 0, "no redemption without a confirmation");
        plan.BeginReset();
        var reset = plan.ConfirmResetAsync(Simulate);
        await plan.ConfirmResetAsync(Simulate);
        Verify(consumed == 1 && plan.IsBusy, "double-click cannot consume a second credit");
        completion.SetResult(Reading(1, 3));
        await reset;
        Verify(plan.Snapshot?.ResetCredits == 1 && plan.Meters.Single().Remaining == "97%" && !plan.IsBusy,
            "successful redemption displays actual returned limits");
        plan.BeginReset();
        await plan.ConfirmResetAsync((_, _, _, _) => throw new IOException());
        Verify(!plan.CanReset && plan.HasWarning && !plan.IsBusy, "uncertain redemption requires a fresh read before retrying");
        Console.WriteLine("Verified selected-provider quota switching, response limits and confirmation guards.");
    }
}
