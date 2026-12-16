using System.Net;
using System.Net.Http;
using LeysenaAI;

internal static partial class Checks
{
    private static void ApiLimitChecks()
    {
        var now = new DateTimeOffset(2026, 12, 16, 0, 0, 0, TimeSpan.Zero);
        const string max = "x-ratelimit-limit-requests";
        const string left = "x-ratelimit-remaining-requests";
        const string reset = "x-ratelimit-reset-requests";
        const string used = "x-codex-primary-used-percent";
        const string period = "x-codex-primary-window-minutes";
        PlanQuotaWindow[] Read(params (string Name, string Value)[] headers)
        {
            using var response = new HttpResponseMessage();
            foreach (var (name, value) in headers) response.Headers.TryAddWithoutValidation(name, value);
            return ApiLimitReader.Parse(response, now);
        }

        var open = Read((max, "120"), (left, "111"), (reset, "2m59.56s"),
            ("x-ratelimit-limit-tokens", "12000"), ("X-RateLimit-Remaining-Tokens", "1800"),
            ("x-ratelimit-reset-tokens", "350ms"), ("x-ratelimit-limit-project-tokens", "60000"),
            ("x-ratelimit-remaining-project-tokens", "57000"), ("x-ratelimit-reset-project-tokens", "1h6m0s"));
        Verify(open is [{ Bucket: "api", UsedPercent: 7.5, Label: "请求限额" }, { UsedPercent: 85, Label: "Token 限额" },
            { UsedPercent: 5, Label: "项目 Token 限额" }] && open.All(w => w.Minutes == null) &&
            open[0].ResetsAt == now.AddMilliseconds(179560) && open[1].ResetsAt == now.AddMilliseconds(350) &&
            open[2].ResetsAt == now.AddMinutes(66), "rate limits with explicit units and independent reset durations");
        var claude = Read(("anthropic-ratelimit-requests-limit", "50"), ("anthropic-ratelimit-requests-remaining", "0"),
            ("anthropic-ratelimit-requests-reset", "2026-12-16T00:00:05Z"),
            ("anthropic-ratelimit-input-tokens-limit", "10000"), ("anthropic-ratelimit-input-tokens-remaining", "8000"),
            ("anthropic-ratelimit-input-tokens-reset", "2026-12-16T08:00:00.125+08:00"),
            ("anthropic-ratelimit-output-tokens-limit", "2000"), ("anthropic-ratelimit-output-tokens-remaining", "2000"),
            ("anthropic-fast-input-tokens-limit", "3000"), ("anthropic-fast-input-tokens-remaining", "1500"));
        Verify(claude is [{ UsedPercent: 100 }, { UsedPercent: 20 }, { UsedPercent: 0, ResetsAt: null },
            { UsedPercent: 50, Minutes: 1 }] && claude[0].ResetsAt == now.AddSeconds(5) &&
            claude[1].ResetsAt == now.AddMilliseconds(125), "Claude request, token, and fast mode limits");
        Verify(Read((max, "10"), (left, "2"), ("Retry-After", "30")) is [{ UsedPercent: 80, ResetsAt: null }] &&
            Read((max, "10"), ("anthropic-ratelimit-requests-remaining", "2")).Length == 0 &&
            Read((max, "10"), ("x-ratelimit-remaining-tokens", "2")).Length == 0 &&
            Read((max, "10"), (left, "2"), (left, "2")).Length == 0 &&
            Read((max, "0"), (left, "0")).Length == 0, "no guessed, combined, or duplicated limits");
        foreach (var invalid in new[] { "-1", "1.5", "11", "2e1", "+4", "123456789012345678901" })
            Verify(Read((max, "10"), (left, invalid)).Length == 0, "invalid remaining amount");
        foreach (var invalid in new[] { "0s", "35", "1h2h", "2ms1m", "1ss", "20m0", "2026-12-16T00:00:01",
                     "2026-12-15T22:00:00Z", "99999999d", "500s\r\nbad" })
            Verify(Read((max, "10"), (left, "1"), (reset, invalid)).Length == 0, "expired or ambiguous reset");

        using var request = new HttpRequestMessage(HttpMethod.Post, "https://gateway.example.org/v1/responses");
        using var reply = new HttpResponseMessage(HttpStatusCode.TooManyRequests) { RequestMessage = request };
        reply.Headers.TryAddWithoutValidation(used, "8");
        reply.Headers.TryAddWithoutValidation(period, "10080");
        reply.Headers.TryAddWithoutValidation("x-codex-secondary-used-percent", "12");
        reply.Headers.TryAddWithoutValidation("x-codex-secondary-window-minutes", "300");
        reply.Headers.TryAddWithoutValidation("x-codex-secondary-reset-after-seconds", "1200");
        reply.Headers.TryAddWithoutValidation(max, "20");
        reply.Headers.TryAddWithoutValidation(left, "0");
        Verify(ApiLimitReader.Parse(reply, now) is [{ Bucket: "gateway", Label: "", UsedPercent: 8, Minutes: 10080 },
            { Bucket: "gateway", UsedPercent: 12, Minutes: 300 }] && PlanResponseQuota.Parse(reply, now) == null,
            "explicit gateway data is distinct from both API throttling and membership");
        reply.StatusCode = HttpStatusCode.Unauthorized;
        Verify(ApiLimitReader.Parse(reply, now).Length == 0 && Read((used, "1")).Length == 0 &&
            Read((used, "1"), (period, "300"), ("x-codex-primary-reset-at", "33")).Length == 0,
            "ignore invalid responses and malformed or expired windows");
    }
}
