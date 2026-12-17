using System.Globalization;
using System.Net;
using System.Net.Http;

namespace LeysenaAI;

internal static class PlanResponseQuota
{
    // Only called for authenticated ChatGPT plan requests. Ordinary API limits are unrelated.
    internal static PlanQuotaSnapshot? Parse(HttpResponseMessage response, DateTimeOffset now)
    {
        if (!response.IsSuccessStatusCode && response.StatusCode != HttpStatusCode.TooManyRequests) return null;
        if (response.RequestMessage?.RequestUri is { } uri &&
            (!uri.IsAbsoluteUri || uri.Scheme != Uri.UriSchemeHttps || !uri.IsDefaultPort ||
             uri.IdnHost != "api.openai.com" || uri.UserInfo.Length != 0 || uri.Query.Length != 0 ||
             uri.Fragment.Length != 0 || uri.AbsolutePath is not ("/v1/responses" or "/v1/models"))) return null;

        var windows = ReadWindows(response, now, "codex");
        return windows.Length == 0 ? null : new PlanQuotaSnapshot("", "ChatGPT", now, windows, null, null);
    }

    // Gateways can report the same fields but cannot authenticate an official membership.
    internal static PlanQuotaWindow[] ReadGatewayWindows(HttpResponseMessage response, DateTimeOffset now) =>
        ReadWindows(response, now, "gateway");

    private static PlanQuotaWindow[] ReadWindows(HttpResponseMessage response, DateTimeOffset now, string bucket)
    {
        var windows = new List<PlanQuotaWindow>(2);
        foreach (var prefix in new[] { "x-codex-primary-", "x-codex-secondary-" })
        {
            var raw = Field(prefix + "used-percent");
            if (raw is not { Length: > 0 } || !double.TryParse(raw, NumberStyles.AllowDecimalPoint,
                CultureInfo.InvariantCulture, out var used) || used is not (>= 0 and <= 100) ||
                !int.TryParse(Field(prefix + "window-minutes"), NumberStyles.None, CultureInfo.InvariantCulture,
                    out var minutes) || minutes <= 0) continue;

            DateTimeOffset? reset = null;
            var span = (long)minutes * 60;
            var epoch = now.ToUnixTimeSeconds();
            if (Field(prefix + "reset-after-seconds") is { } relative)
            {
                if (!long.TryParse(relative, NumberStyles.None, CultureInfo.InvariantCulture, out var seconds) ||
                    seconds <= 0 || seconds > span || seconds > DateTimeOffset.MaxValue.ToUnixTimeSeconds() - epoch) continue;
                reset = DateTimeOffset.FromUnixTimeSeconds(epoch + seconds);
            }
            if (Field(prefix + "reset-at") is { } absolute)
            {
                if (!long.TryParse(absolute, NumberStyles.None, CultureInfo.InvariantCulture, out var at) ||
                    at <= epoch || at > DateTimeOffset.MaxValue.ToUnixTimeSeconds() || at - epoch > span) continue;
                reset = DateTimeOffset.FromUnixTimeSeconds(at);
            }
            var window = new PlanQuotaWindow(bucket, "", used, minutes, reset);
            if (windows.Count > 0 && windows[0].Minutes == minutes)
            {
                if (windows[0] != window) return [];
                continue;
            }
            windows.Add(window);
        }
        return windows.ToArray();

        // Missing optional fields are null. Malformed or repeated values invalidate that window.
        string? Field(string name)
        {
            if (!response.Headers.TryGetValues(name, out var values)) return null;
            using var fields = values.GetEnumerator();
            if (!fields.MoveNext()) return "";
            var value = fields.Current.Trim();
            return fields.MoveNext() || value.Length > 24 || value.Any(c => !char.IsAsciiDigit(c) && c != '.') ? "" : value;
        }
    }
}
