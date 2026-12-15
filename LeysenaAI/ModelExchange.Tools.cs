using System.Text.Json;
using static LeysenaAI.ModelStream;

namespace LeysenaAI;

internal sealed partial class ModelExchange
{
    public string? ToolFailure { get; private set; }

    private void AddSource(JsonElement source, string field)
    {
        if (Text(source, field) is not { Length: <= 4096 } url || !WebCitation.TryUri(url, out var uri) ||
            Sources.Count >= 32 || Sources.Any(item => item.Url == url)) return;
        var title = Text(source, "title");
        Sources.Add(new WebCitation(title is { Length: > 0 and <= 300 } ? title : uri.Host, url));
    }

    private static IEnumerable<JsonElement> Children(JsonElement item, string key) =>
        Property(item, key) is { ValueKind: JsonValueKind.Array } children ? children.EnumerateArray() : [];

    private void ObserveClaude(JsonElement packet, string? type, Action<string>? progress)
    {
        if (type == "content_block_start") ObserveBlock(Property(packet, "content_block"));
        if (type == "content_block_delta")
        {
            var citation = Property(Property(packet, "delta"), "citation");
            if (Text(citation, "type") == "web_search_result_location") AddSource(citation, "url");
        }
        foreach (var block in Children(packet, "content")) ObserveBlock(block);

        void ObserveBlock(JsonElement block)
        {
            var content = Property(block, "content");
            switch (Text(block, "type"))
            {
                case "server_tool_use":
                    progress?.Invoke(Text(block, "name") == "web_search" ? "Claude 正在搜索网页…" : "Claude 正在运行云端计算…");
                    break;
                case "web_search_tool_result":
                    if (content.ValueKind != JsonValueKind.Array)
                    {
                        ToolFailure = "Claude 联网搜索未成功，请检查组织是否已启用搜索及工具额度。";
                        return;
                    }
                    _searches.Add(Text(block, "tool_use_id") ?? $"claude-{SearchCount}");
                    foreach (var source in content.EnumerateArray())
                        if (Text(source, "type") == "web_search_result") AddSource(source, "url");
                    break;
                case "text":
                    foreach (var citation in Children(block, "citations"))
                        if (Text(citation, "type") == "web_search_result_location") AddSource(citation, "url");
                    break;
                case "bash_code_execution_tool_result" or "code_execution_tool_result":
                    if (Text(content, "type") is "bash_code_execution_result" or "code_execution_result" &&
                        ApiPricing.Number(content, "return_code") == 0)
                        Analyzed = true;
                    else ToolFailure = "Claude 云端计算未成功，请检查模型工具权限或调整数据。";
                    break;
            }
        }
    }

    private void ObserveGemini(JsonElement packet, Action<string>? progress)
    {
        var candidate = Children(packet, "candidates").FirstOrDefault();
        var grounding = Property(candidate, "groundingMetadata");
        foreach (var query in Children(grounding, "webSearchQueries"))
            if (query.ValueKind == JsonValueKind.String && query.GetString() is { Length: > 0 } text)
                _searches.Add(text);
        foreach (var chunk in Children(grounding, "groundingChunks")) AddSource(Property(chunk, "web"), "uri");
        if (SearchCount > 0) progress?.Invoke("Gemini 已检索网页，正在整理来源…");
        foreach (var part in Children(Property(candidate, "content"), "parts"))
        {
            if (Property(part, "executableCode").ValueKind == JsonValueKind.Object)
                progress?.Invoke("Gemini 正在运行云端计算…");
            var result = Property(part, "codeExecutionResult");
            if (result.ValueKind != JsonValueKind.Object) continue;
            if (Text(result, "outcome") == "OUTCOME_OK") Analyzed = true;
            else ToolFailure = "Gemini 云端计算未成功，请检查数据或重试。";
        }
    }

    public void RequireEvidence(ChatTool tool)
    {
        var searched = SearchCount > 0 || Sources.Count > 0;
        if (ToolFailure != null) throw new AssistantException(ToolFailure);
        if (tool == ChatTool.Search && !searched || tool == ChatTool.Analyze && !Analyzed)
            throw new AssistantException($"服务没有返回{tool.Label()}执行记录，请核对模型的工具支持或在「工具与计价」改用其他服务。");
    }
}
