using System.IO;
using System.Text.Json;
using LeysenaAI;

internal static partial class Checks
{
    // In-memory protocol only. No Codex process or actual redemption is used by this test.
    private static async Task QuotaResetChecks()
    {
        var now = DateTimeOffset.UtcNow;
        var resetAt = now.AddDays(3).ToUnixTimeSeconds();
        const string email = "test@example.org";
        var key = Guid.NewGuid();
        static JsonElement Account(string name = email, string workspaceName = "Demo") =>
            JsonSerializer.SerializeToElement(new { account = new { type = "chatgpt", email = name, planType = "pro", workspaceName } });
        JsonElement Limits(double count = 2, int used = 8, long? reset = null, long? expires = null) =>
            JsonSerializer.SerializeToElement(new
            {
                rateLimits = new { primary = new { usedPercent = used, windowDurationMins = 10080, resetsAt = reset ?? resetAt } },
                rateLimitResetCredits = new { availableCount = count,
                    credits = expires == null ? null : new[] { new { resetType = "codexRateLimits", status = "available", expiresAt = expires } } }
            });
        var expected = PlanQuotaSnapshot.Parse(Account(), Limits(), now);
        Verify(expected.CanRedeemReset(now) && !expected.CanRedeemReset(now.AddMinutes(10)) &&
            !PlanQuotaSnapshot.Parse(Account(), Limits(0), now).CanRedeemReset(now) &&
            !PlanQuotaSnapshot.Parse(Account(), Limits(used: 0), now).CanRedeemReset(now) &&
            !PlanQuotaSnapshot.Parse(Account(), Limits(reset: now.ToUnixTimeSeconds()), now).CanRedeemReset(now) &&
            !PlanQuotaSnapshot.Parse(Account(""), Limits(), now).CanRedeemReset(now) &&
            PlanQuotaSnapshot.Parse(Account(), Limits(1.4), now).ResetCredits == null &&
            !new PlanQuotaSnapshot(email, "Pro", now, expected.Windows, 2, null).CanRedeemReset(now),
            "only fresh, authenticated Codex readings with used quota and whole reset credits are eligible");

        async Task Check(string? error = null, string owner = email, Guid? attempt = null,
            JsonElement? initial = null, JsonElement? latest = null, JsonElement? recheck = null, string outcome = "reset",
            bool submitted = false, bool disconnect = false, bool changedAfter = false)
        {
            static string Reply(int id, object result) => JsonSerializer.Serialize(new { id, result });
            var protocol = string.Join('\n', Reply(1, new { }), Reply(2, initial ?? Account()),
                Reply(3, latest ?? Limits()), Reply(4, recheck ?? Account()), Reply(5, new { outcome }));
            if (!disconnect)
                protocol += "\n" + Reply(6, Limits(1, 1)) + "\n" + Reply(7, changedAfter ? Account("other@example.org") : Account());
            using var sent = new StringWriter();
            using var input = new StringReader(protocol);
            try
            {
                var updated = await CodexQuotaReader.ResetProtocolAsync(sent, input, expected, owner, attempt ?? key, default);
                Verify(error == null && updated.ResetCredits == 1 && updated.Windows.Single().UsedPercent == 1,
                    "reset returns the account's updated limits without inventing a full window");
            }
            catch (Exception ex) when (ex is QuotaIdentityException or AssistantException)
            {
                Verify(error != null && ex.Message.Contains(error), "expected redemption error " + error + " got " + ex.Message);
            }

            var calls = sent.ToString().Split('\n', StringSplitOptions.RemoveEmptyEntries)
                .Select(line => JsonSerializer.Deserialize<JsonElement>(line)).ToArray();
            var writes = calls.Where(c => c.GetProperty("method").GetString() == "account/rateLimitResetCredit/consume").ToArray();
            Verify(writes.Length == (submitted ? 1 : 0), "no reset without fresh preflight and no duplicate spending");
            if (!submitted) return;
            var parameters = writes[0].GetProperty("params");
            Verify(parameters.GetProperty("idempotencyKey").GetGuid() == key && parameters.EnumerateObject().Count() == 1 &&
                !sent.ToString().Contains(email), "only send the caller's idempotency key, not the email or account credentials");
            if (error == null)
                Verify(calls.Select(c => c.GetProperty("method").GetString()).SequenceEqual(
                    ["initialize", "initialized", "account/read", "account/rateLimits/read", "account/read",
                     "account/rateLimitResetCredit/consume", "account/rateLimits/read", "account/read"]),
                    "check account before and after the redemption and always read back the real quota");
        }

        await Check("账号", owner: "");
        await Check("刷新", attempt: Guid.Empty);
        await Check("账号", initial: Account("other@example.org"));
        await Check("工作区", recheck: Account(workspaceName: "Another"));
        await Check("刷新", latest: Limits(0));
        await Check("刷新", latest: Limits(reset: resetAt + 3600));
        await Check("刷新", latest: Limits(expires: now.AddSeconds(-1).ToUnixTimeSeconds()));
        await Check("刷新", latest: Limits(used: 0));
        await Check("没有可用", outcome: "noCredit", submitted: true);
        await Check("未扣除", outcome: "nothingToReset", submitted: true);
        await Check("无法确认", outcome: "unknown", submitted: true);
        await Check("已重置", submitted: true, disconnect: true);
        await Check("已重置", submitted: true, changedAfter: true);
        await Check(submitted: true);
        await Check(outcome: "alreadyRedeemed", submitted: true);
        Console.WriteLine("Verified reset eligibility, account and window rechecks, idempotency and post-reset quota refresh.");
    }
}
