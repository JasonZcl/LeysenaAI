using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;

namespace LeysenaAI;

internal sealed record OfficialModelSource(string Website, string Feed, string? Pattern,
    string? StopAt = null, string[]? Exclude = null, bool LowercaseIds = false);

internal static class OfficialModelCatalog
{
    // Prefer the provider's Markdown documentation when it publishes a machine-readable version.
    private static readonly IReadOnlyDictionary<string, OfficialModelSource> Sources =
        new Dictionary<string, OfficialModelSource>(StringComparer.Ordinal)
    {
        ["openai"] = new(
            "https://developers.openai.com/api/docs/models/all",
            "https://developers.openai.com/api/docs/models/all.md",
            """/api/docs/models/(?<id>gpt-[4-9][a-z0-9.-]*|o[1-9][a-z0-9.-]*|chat-latest)\.md\)""",
            StopAt: "## Deprecated models",
            Exclude: ["-audio", "-transcribe", "-realtime", "-image", "-tts", "-cyber", "-deep-research", "-search-preview"]),
        ["claude"] = new(
            "https://platform.claude.com/docs/en/models/overview",
            "https://platform.claude.com/docs/en/models/overview.md",
            """`(?<id>claude-(?:fable|opus|sonnet|haiku)-[a-z0-9.-]+)`"""),
        ["gemini"] = new(
            "https://aistudio.google.com/docs/models",
            "https://ai.google.dev/gemini-api/docs/models.md",
            """\*Model code\*\s+\*\*(?<id>gemini-[a-z0-9.-]+)\*\*""",
            StopAt: "## Previous models",
            Exclude: ["-live", "-image", "-tts", "-transcribe", "-embedding", "-robotics", "-decision", "-omni", "-computer-use", "-audio"]),
        ["deepseek"] = new(
            "https://api-docs.deepseek.com/",
            "https://api-docs.deepseek.com/",
            """<code(?:\s[^>]*)?>(?<id>deepseek-(?:flash|pro|v[0-9.]+-pro))</code>"""),
        ["qwen"] = new(
            "https://help.aliyun.com/zh/model-studio/models",
            "https://help.aliyun.com/zh/model-studio/models.md",
            """<Card title="(?<id>qwen[0-9.]*-(?:max|plus|flash|turbo)[a-z0-9.-]*)"(?=\s|>)"""),
        ["kimi"] = new(
            "https://platform.kimi.com/docs/pricing/chat",
            "https://platform.kimi.com/docs/pricing/chat.md",
            """`(?<id>kimi-k[0-9][a-z0-9.-]*)`"""),
        ["hunyuan"] = new(
            "https://cloud.tencent.com/document/product/1823/130079",
            "https://cloud.tencent.com/document/product/1823/130079",
            """\b(?<id>hy[0-9]+(?:-(?:preview|flash|pro|turbo))?|hunyuan-(?:turbos|turbo|standard|lite)-latest)\b(?![.-])""",
            Exclude: ["-image"]),
        ["glm"] = new(
            "https://docs.bigmodel.cn/cn/guide/start/model-overview",
            "https://docs.bigmodel.cn/cn/guide/start/model-overview.md",
            """^\|\s*\[(?<id>GLM-[0-9][A-Za-z0-9.-]*)\]\(""",
            Exclude: ["-voice", "-tts", "-asr", "-ocr", "-image", "-embedding"], LowercaseIds: true),
        ["doubao"] = new(
            "https://ark.volcengine.com/region:cn-beijing/docs/model-list",
            "https://ark.volcengine.com/region:cn-beijing/docs/model-list.md",
            """^\|\s*\[(?<id>doubao-seed-[a-z0-9.-]+)\]\([^\r\n\|]+\)(?!\s*`即将下线`)""",
            Exclude: ["-audio", "-live"]),
        ["minimax"] = new(
            "https://platform.minimax.cn/docs/api-reference/text-openai-api",
            "https://platform.minimax.cn/docs/api-reference/text-openai-api.md",
            """(?:^\|\s*|<td>\s*)(?<id>MiniMax-M[0-9][A-Za-z0-9.-]*)\s*(?:\||</td>)"""),
        ["siliconflow"] = new(
            "https://cloud.siliconflow.cn/models",
            "https://docs.siliconflow.cn/docs/userguide/capabilities/text-generation",
            """["`](?<id>(?:Pro/)?(?:deepseek-ai|Qwen|moonshotai|zai-org|THUDM|MiniMaxAI)/[A-Za-z0-9_.-]+)["`]"""),
        ["openrouter"] = new("https://openrouter.ai/models", "https://openrouter.ai/api/v1", null),
        ["grok"] = new(
            "https://docs.grok.com/developers/models",
            "https://docs.grok.com/developers/models",
            """^\|\s*`?(?<id>grok-[0-9][a-z0-9.-]*)`?(?=\s|\|)""",
            StopAt: "### Image"),
        ["mistral"] = new(
            "https://docs.mistral.ai/models/",
            "https://docs.mistral.ai/inference/conversations/chat-completion.md",
            """\b(?<id>mistral-(?:large|medium|small)-latest)\b""")
    };

    public static OfficialModelSource? Find(string presetId) => Sources.GetValueOrDefault(presetId);

    // Only built-in endpoints can fall back to public docs. Neither endpoint nor credentials go to the public feed.
    internal static async Task<(IReadOnlyList<string> Models, bool IsPublic)> ForConnectionAsync(ModelClient client, ModelSettings profile,
        Uri address, CancellationToken token)
    {
        if (profile.UsePlanFirst)
        {
            if (client.ChatGpt == null) throw new AssistantException("请在模型中心登录 ChatGPT。");
            var available = await client.ChatGpt.ModelsAsync(profile.ChatGptAccountId, token);
            return (available.Select(item => item.Id).ToArray(), false);
        }
        var preset = ModelPresets.Match(profile);
        var source = preset == null ? null : Find(preset.Id);
        try
        {
            var catalog = await client.ListGatewayModelsAsync(profile.Provider, address, profile.ResolveKey(), token);
            if (catalog.Models.Count != 0 || source == null) return (catalog.Models, false);
        }
        catch (AssistantException error) when (source != null && error.StatusCode is not (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests))
        {
            token.ThrowIfCancellationRequested();
        }
        return (await FetchAsync(client, source!, token), true);
    }

    public static async Task<IReadOnlyList<string>> FetchAsync(ModelClient client, OfficialModelSource source, CancellationToken token)
    {
        if (source.Pattern == null)
            return await client.ListPublicModelsAsync(ModelProvider.Compatible, new Uri(source.Feed), token).ConfigureAwait(false);

        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, source.Feed);
            request.Headers.UserAgent.ParseAdd("LeysenaAI/1.0");
            request.Headers.Accept.ParseAdd("text/markdown, text/html;q=0.9, text/plain;q=0.8");
            using var lease = client.Network.Open();
            using var response = await lease.Http.Documentation.SendAsync(request, token).ConfigureAwait(false);
            response.EnsureSuccessStatusCode();
            var document = await response.Content.ReadAsStringAsync(token).ConfigureAwait(false);
            return ReadDocument(source, document);
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            throw new AssistantException("读取官网目录超时。");
        }
        catch (Exception error) when (error is HttpRequestException or IOException or RegexMatchTimeoutException)
        {
            throw new AssistantException("暂时无法读取官网公开目录。");
        }
    }

    internal static IReadOnlyList<string> ReadDocument(OfficialModelSource source, string document)
    {
        if (source.StopAt is { } marker)
        {
            var end = document.IndexOf(marker, StringComparison.Ordinal);
            if (end >= 0)
                document = document[..end];
        }

        var matches = Regex.Matches(WebUtility.HtmlDecode(document), source.Pattern!,
            RegexOptions.Multiline | RegexOptions.CultureInvariant, TimeSpan.FromSeconds(2));
        return matches.Select(match => match.Groups["id"].Value)
            .Where(id => ModelSettings.IsModelName(id) &&
                (source.Exclude == null || !source.Exclude.Any(part => id.Contains(part, StringComparison.OrdinalIgnoreCase))))
            .Select(id => source.LowercaseIds ? id.ToLowerInvariant() : id)
            .Distinct(StringComparer.Ordinal)
            .ToArray();
    }
}
