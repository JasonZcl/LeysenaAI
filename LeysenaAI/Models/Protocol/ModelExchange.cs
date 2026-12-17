using System.Text.Json;
using static LeysenaAI.ModelStream;

namespace LeysenaAI;

internal sealed partial class ModelExchange(ModelSettings settings, string activity, Action<ApiUsage> record,
    Action<string>? progress = null, TokenRate? customRate = null)
{
    internal ReplyPause? Pause { get; init; }
    internal ValueTask WaitForResumeAsync(CancellationToken token) => Pause?.WaitAsync(token) ?? ValueTask.CompletedTask;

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
                if (ModelAvailability.IdComparer.Equals(settings.Model, RealtimeVoice.Model))
                    details = Property(usage, "input_token_details");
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
