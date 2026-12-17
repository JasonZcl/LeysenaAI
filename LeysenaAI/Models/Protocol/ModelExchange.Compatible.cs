using System.Text.Json;
using static LeysenaAI.ModelStream;

namespace LeysenaAI;

internal sealed partial class ModelExchange
{
    private int _reportedSearches;
    private readonly string _service = settings.Service();
    private void ObserveCompatible(JsonElement packet, JsonElement body, string service)
    {
        var usage = Property(body, "usage");
        var server = Property(usage, "server_tool_use");
        var tools = Property(usage, "x_tools");
        var count = ApiPricing.Number(server, "web_search_requests") ?? ApiPricing.Number(server, "web_search_calls") ??
            ApiPricing.Number(Property(tools, "search"), "count") ?? ApiPricing.Number(Property(usage, "tool_usage"), "web_search") ?? 0;
        if (count is > 0 and <= 10000) _reportedSearches = Math.Max(_reportedSearches, (int)count);
        if (service == "qwen" && ApiPricing.Number(Property(tools, "code_interpreter"), "count") > 0) Analyzed = true;

        foreach (var source in Children(packet, "web_search")) AddSource(source, "link");
        foreach (var source in Children(packet, "search_results")) AddSource(source, "url");
        foreach (var source in Children(Property(packet, "search_info"), "search_results")) AddSource(source, "url");
        foreach (var source in Children(body, "citations"))
            if (source.ValueKind == JsonValueKind.String && source.GetString() is { Length: <= 4096 } url &&
                WebCitation.TryUri(url, out var link) && Sources.Count < 32 && !Sources.Any(x => x.Url == url))
                Sources.Add(new WebCitation(link.Host, url));

        var choice = Children(packet, "choices").FirstOrDefault();
        foreach (var field in new[] { "delta", "message" })
        {
            var message = Property(choice, field);
            foreach (var source in Children(message, "search_results")) AddSource(source, "url");
            foreach (var annotation in Children(message, "annotations"))
            {
                if (Text(annotation, "type") != "url_citation") continue;
                AddSource(annotation, "url");
                AddSource(Property(annotation, "url_citation"), "url");
            }
        }

        if (service == "mistral")
            foreach (var item in Children(packet, "outputs"))
            {
                if (Text(item, "type") == "tool.execution" && Text(item, "completed_at") is { Length: > 0 })
                {
                    if (Text(item, "name") == "web_search") _searches.Add(Text(item, "id") ?? "mistral");
                    if (Text(item, "name") == "code_interpreter") Analyzed = true;
                }
                foreach (var part in Children(item, "content"))
                    if (Text(part, "type") == "tool_reference") AddSource(part, "url");
            }
        if (Sources.Count > 0 && service == "kimi") _reportedSearches = Math.Max(1, _reportedSearches);
    }
}
