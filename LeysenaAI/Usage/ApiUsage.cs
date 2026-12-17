using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using static LeysenaAI.ModelStream;

namespace LeysenaAI;

// Snapshot the estimate when the call completes. New prices must not reprice older conversations.
public sealed record ApiUsage(DateTimeOffset At, string Provider, string Model, string Activity, long Input, long Output,
    long Cached, bool Reported, bool Official, decimal? Cost, int Searches = 0, int Containers = 0)
{
    [JsonIgnore] public long Total => Input + Output;
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] public Guid ConnectionId { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] public bool ChatGptPlan { get; init; }

    internal static string Money(decimal value) => value is > 0 and < 0.000001m
        ? "< $0.000001" : "$" + value.ToString("0.00####", CultureInfo.InvariantCulture);

    internal static string Describe(IReadOnlyList<ApiUsage> calls, Func<decimal, string>? money = null)
    {
        if (calls.Count == 0) return "";
        var reported = calls.Where(call => call.Reported).ToArray();
        var source = calls.Any(c => c.ChatGptPlan) ? "ChatGPT 会员  ·  " : "";
        if (reported.Length == 0) return source + "用量未返回";
        var label = source + $"{reported.Sum(call => call.Total):N0} tokens";
        if (calls.Any(call => call.Cost.HasValue))
            label += "  ·  约 " + (money ?? Money)(calls.Sum(call => call.Cost ?? 0));
        if (reported.Length < calls.Count) label += "  ·  部分用量缺失";
        if (calls.Any(c => c.Cost.HasValue) && calls.Any(c => !c.ChatGptPlan && !c.Cost.HasValue)) label += "  ·  部分未估价";
        return label;
    }

    [JsonIgnore]
    public string Detail => DescribeDetail(Money);

    internal string DescribeDetail(Func<decimal, string> money)
    {
        var tokens = Reported ? $"输入 {Input:N0}（缓存 {Cached:N0}） · 输出 {Output:N0}" : "服务未返回完整用量";
        var detail = $"{Activity} · {Provider} / {Model}\n{tokens}";
        if (Searches > 0) detail += $" · 搜索 {Searches} 次";
        if (Containers > 0) detail += $" · 沙箱 {Containers} 个";

        var charge = this switch
        {
            { ChatGptPlan: true } => "计入会员用量",
            { Cost: { } cost } => $"约 {money(cost)}",
            { Official: true } => "未估价",
            _ => "以服务商账单为准"
        };
        return $"{detail} · {charge}";
    }
}

internal static class ApiPricing
{
    // https://developers.openai.com/api/docs/pricing — standard USD per million tokens, 2026-12-15.
    private static readonly Dictionary<string, (decimal In, decimal Cache, decimal Out)> Rates = new()
    {
        ["gpt-6.3-astra"] = (8, .4m, 40), ["gpt-6.2-astra"] = (8, .4m, 40),
        ["gpt-6.2-sol"] = (2, .1m, 10), ["gpt-6.1-sol"] = (2, .1m, 10),
        ["gpt-6.1-terra"] = (1, .05m, 5), ["gpt-6-luna"] = (.10m, .01m, .50m),
        ["gpt-6-sol"] = (2, .2m, 10), ["gpt-6-astra"] = (10, 1, 50),
        ["gpt-5.6-sol"] = (5, .5m, 30), ["gpt-5.6-terra"] = (2, .2m, 12),
        ["gpt-5.6-luna"] = (.2m, .02m, 1.2m), ["gpt-5.5"] = (5, .5m, 30),
        ["gpt-5.4"] = (2.5m, .25m, 15)
    };

    internal static long? Number(JsonElement obj, string key) =>
        Property(obj, key) is { ValueKind: JsonValueKind.Number } value && value.TryGetInt64(out var n) && n is >= 0 and <= int.MaxValue ? n : null;

    public static decimal? Estimate(string model, string? tier, long input, long cached, long output,
        int searches, int containers, JsonElement usage)
    {
        // Normalize only for the pricing table, never the ID sent to the provider.
        model = model.ToLowerInvariant();
        var inputDetails = Property(usage, "input_tokens_details");
        if (inputDetails.ValueKind != JsonValueKind.Object) inputDetails = Property(usage, "prompt_tokens_details");
        if (model is "gpt-image-2.6-flare" or "gpt-image-2.6-sunburst")
        {
            if (Number(inputDetails, "image_tokens") is not { } image || image > input) return null;
            return ((input - image) * 5m + image * 8m + output * 30m) / 1_000_000;
        }
        if (model == RealtimeVoice.Model)
        {
            var audioIn = Property(usage, "input_token_details");
            var audioOut = Property(usage, "output_token_details");
            var cachedAudio = Number(Property(audioIn, "cached_tokens_details"), "audio_tokens") ?? 0;
            if (Number(audioIn, "audio_tokens") is not { } a || Number(audioOut, "audio_tokens") is not { } b ||
                a > input || b > output || cachedAudio > a || cachedAudio > cached || cached - cachedAudio > input - a)
                return null;
            return ((input - a - cached + cachedAudio) * .6m + (a - cachedAudio) * 10m +
                (cached - cachedAudio) * .06m + cachedAudio * .3m + (output - b) * 2.4m + b * 20m) / 1_000_000;
        }
        if (model.Length > 11 && model[^11] == '-' &&
            DateOnly.TryParseExact(model[^10..], "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _))
            model = model[..^11];
        if (!Rates.TryGetValue(model, out var rate) || cached > input || input > 272_000) return null;
        var factor = tier switch
        {
            null or "" or "default" or "auto" or "standard" => 1,
            "fast" or "priority" when model.StartsWith("gpt-6", StringComparison.Ordinal) => 2,
            _ => 0
        };
        if (factor == 0) return null;
        var writes = Number(inputDetails, "cache_write_tokens") ?? 0;
        var details = Property(inputDetails, "cache_write_tokens_details");
        var shortWrites = Number(details, "ttl_30m_tokens") ?? 0;
        var longWrites = Number(details, "ttl_12h_tokens") ?? 0;
        if (writes + cached > input || writes != shortWrites + longWrites) return null;
        var ordinary = input - writes - cached;
        return ((ordinary + 1.25m * shortWrites + 2.5m * longWrites) * rate.In + cached * rate.Cache + output * rate.Out) * factor / 1_000_000
            + searches * .01m + containers * .03m;
    }
}
