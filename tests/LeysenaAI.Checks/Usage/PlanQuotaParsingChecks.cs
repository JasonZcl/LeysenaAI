using System.Text.Json;
using LeysenaAI;

internal static partial class Checks
{
    private static void PlanQuotaParsingChecks()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        var account = JsonSerializer.SerializeToElement(new
        {
            account = new { type = "chatgpt", planType = "pro", email = "test@example.org" }
        });
        PlanQuotaSnapshot Read(string json, JsonElement? owner = null) =>
            PlanQuotaSnapshot.Parse(owner ?? account, JsonSerializer.Deserialize<JsonElement>(json), now);

        var multi = Read("""
            {
              "rateLimits": {"limitId":"codex","primary":{"usedPercent":1},"credits":{"balance":"3.00"}},
              "rateLimitsByLimitId": {
                "codex_other":{"limitName":"Other","primary":{"usedPercent":25,"windowDurationMins":60}},
                "codex":{"primary":{"usedPercent":25.5,"windowDurationMins":300,"resetsAt":1800006000},
                         "secondary":{"usedPercent":6,"windowDurationMins":10080,"resetsAt":1800100000}}
              },
              "rateLimitResetCredits":{"availableCount":2,"credits":[]}
            }
            """);
        Verify(multi.Email == "test@example.org" && !multi.ToString().Contains(multi.Email) &&
            multi.Plan == "Pro" && multi.FetchedAt == now, "quota identity and read time");
        Verify(multi.Windows is [
            { Bucket: "codex", Label: "", Minutes: 300, UsedPercent: 25.5 },
            { Bucket: "codex", Minutes: 10080, UsedPercent: 6 },
            { Bucket: "codex_other", Label: "Other", Minutes: 60, ResetsAt: null }
        ] && multi.Windows[0].ResetsAt == now.AddSeconds(6000), "multi-bucket precedence and window order");
        Verify(multi.Balance == "3.00" && multi.ResetCredits == 2, "reported balance and reset count");

        var anonymous = JsonSerializer.SerializeToElement(new { account = new { type = "chatgpt", email = (string?)null } });
        var single = Read("""
            {"rateLimits":{"planType":"plus","primary":null,"secondary":{"usedPercent":100},
                           "credits":{"unlimited":true,"balance":"0"}}}
            """, anonymous);
        Verify(single is { Email: "", Plan: "Plus", Balance: "不限量", ResetCredits: null } &&
            single.Windows is [{ Bucket: "codex", Minutes: null, ResetsAt: null, UsedPercent: 100 }],
            "single bucket, no email and no guessed duration or reset");

        var partial = Read("""
            {"rateLimitsByLimitId":{"codex":{"primary":{"usedPercent":-1},"secondary":{"usedPercent":101}}},
             "rateLimits":{"primary":{"usedPercent":0,"resetsAt":253402300800,"windowDurationMins":-1},
                           "secondary":{"usedPercent":0},"credits":{"balance":"unavailable"}},
             "rateLimitResetCredits":{"availableCount":-2}}
            """);
        Verify(partial.Windows is [{ UsedPercent: 0, Minutes: null, ResetsAt: null }] &&
            partial.Balance == null && partial.ResetCredits == null, "recover valid legacy window and ignore bad metadata");

        void Reject(string json, JsonElement? owner = null)
        {
            try { Read(json, owner); }
            catch (AssistantException) { return; }
            throw new InvalidOperationException("Invalid quota result accepted");
        }
        Reject("""{"rateLimits":{"primary":{"usedPercent":"0"},"secondary":{"usedPercent":1e400}}}""");
        Reject("""{"rateLimits":{"primary":{"usedPercent":1}}}""",
            JsonSerializer.SerializeToElement(new { account = new { type = "apiKey" } }));
        Reject("{}");
    }
}
