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
    internal string DescribeDetail(Func<decimal, string> money) => $"{Activity} · {Provider} / {Model}\n" + (Reported
        ? $"输入 {Input:N0}（缓存 {Cached:N0}） · 输出 {Output:N0}"
        : "服务未返回完整用量") +
        (Searches > 0 ? $" · 搜索 {Searches} 次" : "") +
        (Containers > 0 ? $" · 沙箱 {Containers} 个" : "") +
        (ChatGptPlan ? " · 计入会员用量" : Cost.HasValue ? $" · 约 {money(Cost.Value)}" : Official ? " · 未估价" : " · 以服务商账单为准");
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

internal sealed partial class ModelExchange(ModelSettings settings, string activity, Action<ApiUsage> record,
    Action<string>? progress = null, TokenRate? customRate = null)
{
    private long? _input, _output;
    private long _cached;
    private decimal _writePremium;
    private readonly DateTimeOffset _started = DateTimeOffset.Now;
    private string? _tier;
    private bool _recorded;
    private bool _plan;
    internal void UseChatGptPlan(bool fallback)
    {
        _plan = true;
        progress?.Invoke(fallback ? "API 余额已用完，正在使用 ChatGPT 会员继续…" : "正在使用 ChatGPT 会员…");
    }
    private readonly HashSet<string> _containers = [];
    private readonly HashSet<string> _searches = [];
    public List<WebCitation> Sources { get; } = [];
    public List<SandboxFile> Files { get; } = [];
    public bool Analyzed { get; private set; }
    public int SearchCount => Math.Max(_reportedSearches, _searches.Count);
    public bool HasUsage => _input.HasValue && _output.HasValue;

    public void Observe(JsonElement packet)
    {
        var type = Text(packet, "type");
        if (settings.Provider == ModelProvider.Claude) ObserveClaude(packet, type, progress);
        if (settings.Provider == ModelProvider.Gemini) ObserveGemini(packet, progress);
        if (type is "response.output_text.delta" or "response.reasoning_summary_text.delta" or "content_block_delta")
            return;
        var body = type switch
        {
            "message_start" => Property(packet, "message"),
            "response.completed" or "response.incomplete" or "response.failed" => Property(packet, "response"),
            _ => packet
        };
        if (type is "response.web_search_call.searching" or "response.web_search_call.in_progress")
            progress?.Invoke("正在检索网页…");
        if (type is "response.code_interpreter_call.interpreting" or "response.code_interpreter_call.in_progress")
            progress?.Invoke("正在云端沙箱中分析数据…");
        if (type == "response.output_item.done")
            ObserveOutput(Property(packet, "item"), (ApiPricing.Number(packet, "output_index") ?? 0).ToString());
        if (type == "response.output_text.annotation.added")
            ObserveAnnotation(Property(packet, "annotation"));
        if (Property(body, "output") is { ValueKind: JsonValueKind.Array } items)
        {
            var index = 0;
            foreach (var item in items.EnumerateArray()) ObserveOutput(item, (index++).ToString());
        }

        if (settings.Provider == ModelProvider.Compatible) ObserveCompatible(packet, body, _service);
        _tier = Text(body, "service_tier") ?? _tier;
        var usage = Property(body, settings.Provider == ModelProvider.Gemini ? "usageMetadata" : "usage");
        if (usage.ValueKind != JsonValueKind.Object) return;
        var details = Property(usage, "input_tokens_details");
        switch (settings.Provider)
        {
            case ModelProvider.Compatible:
                _input = ApiPricing.Number(usage, "prompt_tokens") ?? ApiPricing.Number(usage, "input_tokens") ?? _input;
                _output = ApiPricing.Number(usage, "completion_tokens") ?? ApiPricing.Number(usage, "output_tokens") ?? _output;
                if (Property(usage, "prompt_tokens_details") is { ValueKind: JsonValueKind.Object } promptDetails)
                    details = promptDetails;
                _cached = ApiPricing.Number(usage, "prompt_cache_hit_tokens") ?? _cached;
                break;
            case ModelProvider.Gemini:
                _input = ApiPricing.Number(usage, "promptTokenCount");
                _output = ApiPricing.Number(usage, "totalTokenCount") - _input ??
                    ApiPricing.Number(usage, "candidatesTokenCount") + (ApiPricing.Number(usage, "thoughtsTokenCount") ?? 0);
                _cached = ApiPricing.Number(usage, "cachedContentTokenCount") ?? 0;
                break;
            case ModelProvider.Claude:
                if (ApiPricing.Number(usage, "input_tokens") is { } amount)
                {
                    _cached = ApiPricing.Number(usage, "cache_read_input_tokens") ?? 0;
                    var writes = ApiPricing.Number(usage, "cache_creation_input_tokens") ?? 0;
                    var hour = Math.Min(writes, ApiPricing.Number(Property(usage, "cache_creation"), "ephemeral_1h_input_tokens") ?? 0);
                    _input = amount + _cached + writes;
                    _writePremium = .25m * (writes - hour) + hour;
                }
                _output = ApiPricing.Number(usage, "output_tokens") ?? _output;
                break;
            default:
                _input = ApiPricing.Number(usage, "input_tokens");
                _output = ApiPricing.Number(usage, "output_tokens");
                if (settings.Model == RealtimeVoice.Model) details = Property(usage, "input_token_details");
                break;
        }
        _cached = ApiPricing.Number(details, "cached_tokens") ?? _cached;
        if (_input is not >= 0 || _output is not >= 0) return;
        if (customRate != null)
            _cost = customRate.Estimate(_input.Value, _cached, _output.Value);
        else if (settings.IsOfficialOpenAI)
            _cost = ApiPricing.Estimate(settings.Model, _tier ?? settings.ServiceTier, _input.Value, _cached, _output.Value,
                _searches.Count, _containers.Count, usage);
        else
            _cost = ProviderPricing.RateFor(settings, _input.Value, _started)?.Estimate(_input.Value, _cached, _output.Value, _writePremium);
    }

    private decimal? _cost;

    private void ObserveOutput(JsonElement item, string index)
    {
        var id = Text(item, "id") ?? index;
        switch (Text(item, "type"))
        {
            case "web_search_call" when Text(item, "status") is null or "completed":
                _searches.Add(id);
                AddSource(Property(item, "page"), "url");
                foreach (var source in Children(item, "results")) AddSource(source, "url");
                foreach (var source in Children(Property(item, "action"), "sources")) AddSource(source, "url");
                break;
            case "web_search_call" when Text(item, "status") is "failed" or "incomplete":
                ToolFailure = "联网检索未成功，请检查模型权限或重试。";
                break;
            case "code_interpreter_call":
                if (Text(item, "status") == "completed") Analyzed = true;
                if (Text(item, "status") is "failed" or "incomplete")
                    ToolFailure = "云端计算未成功，请检查模型权限或重试。";
                _containers.Add(Text(item, "container_id") ?? "auto");
                break;
            case "message" when Property(item, "content") is { ValueKind: JsonValueKind.Array } parts:
                foreach (var part in parts.EnumerateArray())
                    if (Property(part, "annotations") is { ValueKind: JsonValueKind.Array } annotations)
                        foreach (var annotation in annotations.EnumerateArray()) ObserveAnnotation(annotation);
                break;
        }
    }

    private void ObserveAnnotation(JsonElement item)
    {
        if (Text(item, "type") == "url_citation") AddSource(item, "url");
        if (Text(item, "type") == "container_file_citation" &&
            Text(item, "container_id") is { } container && Text(item, "file_id") is { } file &&
            Text(item, "filename") is { } name && Files.Count < 12 && !Files.Any(f => f.FileId == file))
        {
            var reference = new SandboxFile(settings.Id, settings.BaseUrl, container, file, name);
            if (reference.Valid) Files.Add(reference);
        }
    }

    public void Finish()
    {
        if (_recorded) return;
        _recorded = true;
        var ok = _input is >= 0 && _output is >= 0 && _cached <= _input;
        record(new ApiUsage(DateTimeOffset.Now, _plan ? "ChatGPT 会员" : settings.ConnectionLabel, settings.Model, activity,
            ok ? _input!.Value : 0, ok ? _output!.Value : 0, ok ? _cached : 0, ok, settings.IsOfficialOpenAI,
            ok && !_plan ? _cost : null, SearchCount, _containers.Count) { ChatGptPlan = _plan, ConnectionId = settings.Id });
    }
}
