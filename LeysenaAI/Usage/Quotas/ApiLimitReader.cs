using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;

namespace LeysenaAI;

// Read a single API response, never combining limits from different requests or providers.
internal static class ApiLimitReader
{
    private static readonly Regex Duration = new(
        @"\A(?:(?<d>[0-9]{1,8})d)?(?:(?<h>[0-9]{1,8})h)?(?:(?<m>[0-9]{1,8})m)?" +
        @"(?:(?<s>[0-9]{1,8}(?:\.[0-9]{1,9})?)s)?(?:(?<ms>[0-9]{1,8}(?:\.[0-9]{1,6})?)ms)?\z",
        RegexOptions.CultureInvariant);

    internal static PlanQuotaWindow[] Parse(HttpResponseMessage response, DateTimeOffset now)
    {
        if (!response.IsSuccessStatusCode && response.StatusCode != HttpStatusCode.TooManyRequests) return [];
        // Avoid presenting short-lived API throttling alongside a gateway's explicit usage windows.
        var gateway = PlanResponseQuota.ReadGatewayWindows(response, now);
        if (gateway.Length != 0) return gateway;

        var windows = new List<PlanQuotaWindow>();
        Add("requests", "请求限额");
        Add("tokens", "Token 限额");
        Add("project-tokens", "项目 Token 限额");
        Add("input-tokens", "输入 Token 限额");
        Add("output-tokens", "输出 Token 限额");
        Read("anthropic-fast-input-tokens-", "", "快速输入 Token 限额", 1);
        Read("anthropic-fast-output-tokens-", "", "快速输出 Token 限额", 1);
        return windows.ToArray();

        void Add(string metric, string label)
        {
            if (!Read("anthropic-ratelimit-" + metric + "-", "", label))
                Read("x-ratelimit-", "-" + metric, label);
        }

        bool Read(string prefix, string suffix, string label, int? minutes = null)
        {
            if (!long.TryParse(Field("limit"), NumberStyles.None, CultureInfo.InvariantCulture, out var maximum) ||
                maximum <= 0 ||
                !long.TryParse(Field("remaining"), NumberStyles.None, CultureInfo.InvariantCulture, out var remaining) ||
                remaining > maximum) return false;
            DateTimeOffset? reset = null;
            if (Field("reset") is { } raw)
            {
                reset = ParseReset(raw, now);
                if (reset == null || reset <= now) return false;
            }
            // Time until replenishment does not tell us how long the rate window lasts.
            var used = (double)((maximum - remaining) * 100m / maximum);
            windows.Add(new PlanQuotaWindow("api", label, used, minutes, reset));
            return true;

            string? Field(string name)
            {
                if (!response.Headers.TryGetValues(prefix + name + suffix, out var values)) return null;
                using var fields = values.GetEnumerator();
                if (!fields.MoveNext()) return "";
                var raw = fields.Current;
                return fields.MoveNext() || raw.Length > 64 || raw.Any(char.IsControl) ? "" : raw.Trim();
            }
        }
    }

    private static DateTimeOffset? ParseReset(string raw, DateTimeOffset now)
    {
        // Anthropic uses RFC 3339. Reject timestamps without an explicit time zone.
        if (raw.Length >= 20 && raw[10] == 'T')
        {
            if (!(raw.EndsWith('Z') || raw[^6] is '+' or '-')) return null;
            return DateTimeOffset.TryParseExact(raw, "yyyy-MM-dd'T'HH:mm:ss.FFFFFFFK",
                CultureInfo.InvariantCulture, DateTimeStyles.None, out var at) ? at : null;
        }

        // OpenAI-compatible APIs use durations such as 6m0s, 2m59.56s or 350ms.
        // A bare number or Retry-After could describe a different limit and is not a reset.
        var parts = Duration.Match(raw);
        if (!parts.Success) return null;
        decimal Part(string unit) => parts.Groups[unit].Success
            ? decimal.Parse(parts.Groups[unit].Value, CultureInfo.InvariantCulture) : 0;
        var ticks = Part("d") * TimeSpan.TicksPerDay + Part("h") * TimeSpan.TicksPerHour +
            Part("m") * TimeSpan.TicksPerMinute + Part("s") * TimeSpan.TicksPerSecond +
            Part("ms") * TimeSpan.TicksPerMillisecond;
        if (ticks < 1 || ticks > DateTime.MaxValue.Ticks - Math.Max(now.UtcTicks, now.Ticks)) return null;
        return now.AddTicks((long)ticks);
    }
}
