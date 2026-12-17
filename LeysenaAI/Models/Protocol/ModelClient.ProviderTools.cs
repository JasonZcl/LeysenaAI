using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using static LeysenaAI.ModelStream;

namespace LeysenaAI;

internal sealed partial class ModelClient
{
    private static void AddChatSearch(string service, Dictionary<string, object> body)
    {
        switch (service)
        {
            case "qwen":
                body["enable_search"] = true;
                body["search_options"] = new { forced_search = true };
                body["include_tool_usage"] = true;
                body["stream_options"] = new { include_usage = true };
                break;
            case "hunyuan":
                body["web_search_options"] = new { enable = true };
                break;
            case "glm":
                body["tools"] = new[] { new { type = "web_search", web_search = new { enable = true, search_result = true } } };
                break;
            case "doubao":
                body["web_search_options"] = new { };
                break;
            case "openrouter":
                body["tools"] = new[] { new { type = "openrouter:web_search" } };
                break;
            default:
                throw new AssistantException("此连接需要指定联网搜索服务，请打开「工具与计价」。");
        }
    }

    private async Task<JsonDocument> ToolJsonAsync(ModelSettings settings, string route, object body, CancellationToken token)
    {
        var key = settings.ResolveKey();
        using var message = CreateRequest(settings, route, key);
        message.Content = new ByteArrayContent(JsonSerializer.SerializeToUtf8Bytes(body, RequestJson));
        message.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        using var lease = Network.Open();
        using var response = await lease.Http.Models.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, token);
        if (!response.IsSuccessStatusCode) throw await CreateHttpErrorAsync(response, key, token);
        var bytes = await ReadBoundedAsync(response, 2 * 1024 * 1024, token);
        var doc = JsonDocument.Parse(bytes);
        if (Property(doc.RootElement, "error").ValueKind is JsonValueKind.Object or JsonValueKind.String)
        {
            var error = ServiceError(doc.RootElement, key, settings.IsOfficialOpenAI);
            doc.Dispose();
            throw error ?? new AssistantException("工具服务未能完成请求。");
        }
        return doc;
    }

    internal Task<string> KimiSearchAsync(ModelSettings service, string keywords, ModelExchange meter, CancellationToken token) =>
        WithDeadlineAsync(TimeSpan.FromSeconds(50), token, async ct =>
        {
            if (keywords.Length is 0 or > 160 || keywords.Any(char.IsControl) || keywords.Equals("NONE", StringComparison.OrdinalIgnoreCase))
                throw new AssistantException("无法提取公开的搜索词，请直接输入较短的查询内容。");
            await meter.WaitForResumeAsync(ct);
            using var result = await ToolJsonAsync(service, "/tools/search_pro",
                new { text_query = keywords, limit = 5, timeout_seconds = 30 }, ct);
            try
            {
                await meter.WaitForResumeAsync(ct);
                var root = result.RootElement;
                meter.Observe(root);
                var evidence = new StringBuilder();
                if (Property(root, "search_results") is { ValueKind: JsonValueKind.Array } sources)
                {
                    foreach (var source in sources.EnumerateArray().Take(5))
                    {
                        if (!WebCitation.TryUri(Text(source, "url"), out var link)) continue;
                        evidence.AppendLine(Text(source, "title")).AppendLine(link.AbsoluteUri);
                        evidence.AppendLine(Text(source, "snippet"));
                        if (Property(source, "chunks") is { ValueKind: JsonValueKind.Array } chunks)
                            foreach (var chunk in chunks.EnumerateArray().Take(3)) evidence.AppendLine(Text(chunk, "text"));
                    }
                }
                if (evidence.Length == 0) throw new AssistantException("Kimi 搜索没有返回可用的网页来源。");
                return evidence.ToString();
            }
            finally { meter.Finish(); }
        });

    private async Task<string> MistralToolsAsync(ModelSettings settings, IReadOnlyList<InputMessage> context,
        string instructions, ChatTool tool, Action<string> update, ModelExchange? exchange, CancellationToken token)
    {
        var body = new
        {
            model = settings.Model, store = false, stream = false, instructions,
            inputs = context.Select(item => Message(item, ModelProvider.Compatible)),
            tools = new[] { new { type = tool == ChatTool.Search ? "web_search" : "code_interpreter" } }
        };
        if (exchange != null) await exchange.WaitForResumeAsync(token);
        using var result = await ToolJsonAsync(settings, "/conversations", body, token);
        try
        {
            if (exchange != null) await exchange.WaitForResumeAsync(token);
            var root = result.RootElement;
            exchange?.Observe(root);
            var text = new StringBuilder();
            if (Property(root, "outputs") is { ValueKind: JsonValueKind.Array } outputs)
            {
                foreach (var item in outputs.EnumerateArray().Where(x => Text(x, "type") == "message.output"))
                {
                    var content = Property(item, "content");
                    if (content.ValueKind == JsonValueKind.String) text.AppendLine(content.GetString());
                    if (content.ValueKind == JsonValueKind.Array)
                        foreach (var part in content.EnumerateArray().Where(x => Text(x, "type") == "text"))
                            text.Append(Text(part, "text"));
                }
            }
            var answer = text.ToString().Trim();
            if (answer.Length is 0 or > 120000) throw new AssistantException("Mistral 未返回可用的工具回复。");
            update(answer);
            return answer;
        }
        finally { exchange?.Finish(); }
    }
}
