using System.Net;
using System.Net.Http;
using LeysenaAI;

internal static partial class Checks
{
    private static void PlanResponseQuotaChecks()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        const string primary = "x-codex-primary-";
        const string secondary = "x-codex-secondary-";
        const string percent = primary + "used-percent";
        const string period = primary + "window-minutes";
        PlanQuotaSnapshot? Read(params (string Name, string Value)[] headers)
        {
            using var reply = new HttpResponseMessage();
            foreach (var (name, value) in headers) reply.Headers.TryAddWithoutValidation(name, value);
            return PlanResponseQuota.Parse(reply, now);
        }

        var both = Read((percent, "12.5"), (period, "300"), (primary + "reset-at", "1800001800"),
            (secondary + "used-percent", "100"), (secondary + "window-minutes", "10080"),
            (secondary + "reset-after-seconds", "90000"));
        Verify(both is { Email: "", Plan: "ChatGPT", Balance: null, ResetCredits: null } && both.FetchedAt == now &&
            both.Windows is [{ Bucket: "codex", UsedPercent: 12.5, Minutes: 300 }, { UsedPercent: 100, Minutes: 10080 }] &&
            both.Windows[0].ResetsAt == now.AddMinutes(30) && both.Windows[1].ResetsAt == now.AddHours(25),
            "explicit membership windows with absolute and relative resets");
        Verify(Read((percent, "0"), (period, "300"))?.Windows is [{ UsedPercent: 0, ResetsAt: null }] &&
            Read((percent, "1"), (secondary + "window-minutes", "300")) == null &&
            Read((percent, "1"), (period, "0")) == null && Read((percent, "1"), (period, "2147483648")) == null &&
            Read((percent, "1"), (percent, "2"), (period, "300")) == null &&
            Read((percent, "1"), (period, "300"), (primary + "reset-at", "1799999999")) == null &&
            Read((percent, "1"), (period, "300"), (primary + "reset-after-seconds", "18001")) == null,
            "missing, duplicate, expired and invalid timing fields");
        foreach (var invalid in new[] { "-1", "100.001", "NaN", "Infinity", "1e5", "32,5", "3, 5", "4%" })
            Verify(Read((percent, invalid), (period, "300")) == null, "reject invalid membership percentages");

        using var response = new HttpResponseMessage(HttpStatusCode.TooManyRequests);
        response.Headers.TryAddWithoutValidation("x-ratelimit-remaining-tokens", "0");
        response.Headers.TryAddWithoutValidation("x-ratelimit-limit-requests", "60");
        response.Headers.TryAddWithoutValidation("Retry-After", "120");
        Verify(PlanResponseQuota.Parse(response, now) == null, "generic 429 and API token limits never set plan quota");
        response.Headers.TryAddWithoutValidation(percent, "100");
        response.Headers.TryAddWithoutValidation(period, "300");
        foreach (var (target, expected) in new[] { ("https://api.openai.com/v1/models", true),
            ("https://api.openai.com/v1/responses", true), ("https://api.openai.com.example.org/v1/models", false),
            ("http://api.openai.com/v1/models", false), ("https://api.openai.com:9200/v1/models", false),
            ("https://api.openai.com/v1/chat/completions", false) })
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, target);
            response.RequestMessage = request;
            Verify((PlanResponseQuota.Parse(response, now) != null) == expected,
                "accept only known ChatGPT plan endpoints");
        }
    }
}
