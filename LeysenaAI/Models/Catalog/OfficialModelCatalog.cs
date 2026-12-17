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
            Exclude: ["-audio", "-transcribe", "-realtime", "-image", "-tts", "-cyber", "-deep-research", "-search-preview", "-live"]),
        ["claude"] = new(
            "https://platform.claude.com/docs/en/models/overview",
            "https://platform.claude.com/docs/en/models/overview.md",
            """`(?<id>claude-(?:fable|opus|sonnet|haiku)-[a-z0-9.-]+)`"""),
        ["gemini"] = new(
            "https://aistudio.google.com/docs/models",
            "https://ai.google.dev/gemini-api/docs/models.md",
            """\*Model code\*\s+\*\*(?<id>gemini-[a-z0-9.-]+)\*\*""",
            Exclude: ["-live", "-image", "-tts", "-transcribe", "-embedding", "-robotics", "-decision", "-omni", "-computer-use", "-audio"]),
        ["deepseek"] = new(
            "https://api-docs.deepseek.com/",
            "https://api-docs.deepseek.com/",
            """<code(?:\s[^>]*)?>(?<id>deepseek-(?:v[0-9.]+-)?(?:flash|pro))</code>"""),
        ["qwen"] = new(
            "https://help.aliyun.com/zh/model-studio/models",
            "https://help.aliyun.com/zh/model-studio/models.md",
            """<Card title="(?<id>qwen[0-9.]*-(?:max|plus|flash|turbo)[a-z0-9.-]*)"(?=\s|>)"""),
        ["kimi"] = new(
            "https://platform.kimi.com/docs/pricing/chat",
            "https://platform.kimi.com/docs/pricing/chat.md",
            """`(?<id>kimi-k[0-9][a-z0-9.-]*)`"""),
        ["hunyuan"] = new(
            "https://cloud.tencent.com/document/product/1823/130051",
            "https://cloud.tencent.com/document/product/1823/130051",
            """^(?<id>[a-z0-9][a-z0-9./_-]*)(?=\s|$)"""),
        ["glm"] = new(
            "https://docs.bigmodel.cn/cn/guide/start/model-overview",
            "https://docs.bigmodel.cn/cn/guide/start/model-overview.md",
            """^(?:>\s*)?\|\s*\[(?<id>GLM-[0-9][A-Za-z0-9.-]*)\]\(""",
            Exclude: ["-voice", "-tts", "-asr", "-ocr", "-image", "-embedding"], LowercaseIds: true),
        ["doubao"] = new(
            "https://ark.volcengine.com/region:cn-beijing/docs/model-list",
            "https://ark.volcengine.com/region:cn-beijing/docs/model-list.md",
            """^\|\s*\[(?<id>doubao-seed-[a-z0-9.-]+)\]\([^\r\n\|]+\)""",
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
    internal static async Task<ModelDirectory> ForConnectionAsync(ModelClient client, ModelSettings profile,
        Uri address, CancellationToken token)
    {
        if (profile.UsePlanFirst)
        {
            if (client.ChatGpt == null) throw new AssistantException("请在模型中心登录 ChatGPT。");
            return await client.ChatGpt.CatalogAsync(profile.ChatGptAccountId, token);
        }
        var preset = ModelPresets.Match(profile);
        var source = preset == null ? null : Find(preset.Id);
        try
        {
            var catalog = await client.ListGatewayModelsAsync(profile.Provider, address, profile.ResolveKey(), token);
            if (source == null || catalog.Catalog.HasCatalogData) return catalog.Catalog;
        }
        catch (AssistantException error) when (source != null && CanUsePublicCatalog(error.StatusCode))
        {
            token.ThrowIfCancellationRequested();
        }
        return await FetchDirectoryAsync(client, source!, token);
    }

    private static bool CanUsePublicCatalog(HttpStatusCode? status) =>
        status is not (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests);

    public static async Task<IReadOnlyList<string>> FetchAsync(ModelClient client, OfficialModelSource source, CancellationToken token) =>
        (await FetchDirectoryAsync(client, source, token).ConfigureAwait(false)).Models;

    internal static async Task<ModelDirectory> FetchDirectoryAsync(ModelClient client, OfficialModelSource source, CancellationToken token)
    {
        if (source.Pattern == null)
            return (await client.ListPublicDirectoryAsync(ModelProvider.Compatible, new Uri(source.Feed), token).ConfigureAwait(false))
                with { IsPublic = true };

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

    // The first TokenHub table contains language model IDs. Display names can differ from
    // the request parameter (Hy-Role-Latest vs hunyuan-role-latest), and a cell may list several IDs.
    private static IEnumerable<string> TokenHubIds(string html, DateTimeOffset now)
    {
        var header = html.IndexOf("model（调用参数）", StringComparison.OrdinalIgnoreCase);
        if (header < 0) yield break;
        var end = html.IndexOf("</table>", header, StringComparison.OrdinalIgnoreCase);
        if (end < 0) yield break;
        var timeout = TimeSpan.FromSeconds(2);
        const RegexOptions options = RegexOptions.Singleline | RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
        var today = DateOnly.FromDateTime(now.ToOffset(TimeSpan.FromHours(8)).DateTime);
        foreach (Match row in Regex.Matches(html[header..end], @"<tr\b[^>]*>(.*?)</tr>", options, timeout))
        {
            var cells = Regex.Matches(row.Value, @"<td\b[^>]*>(.*?)</td>", options, timeout);
            if (cells.Count < 2) continue;
            var title = Regex.Replace(cells[0].Value, "<[^>]*>", "", options, timeout);
            var shutdown = Regex.Match(title, @"(\d{4}-\d{2}-\d{2})\s*下线", options, timeout);
            var retired = title.Contains("已下线") || (DateOnly.TryParseExact(shutdown.Groups[1].Value, "yyyy-MM-dd",
                System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out var date) && date <= today);
            var ids = Regex.Replace(cells[1].Value, "<[^>]*>", " ", options, timeout);
            foreach (var id in ids.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries))
                yield return retired ? id + " 已下线" : id;
        }
    }

    internal static ModelDirectory ReadDocument(OfficialModelSource source, string document)
    {
        if (source.StopAt is { } marker)
        {
            var end = document.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
            if (end >= 0)
                document = document[..end];
        }

        var service = Sources.FirstOrDefault(pair => pair.Value == source).Key ?? "custom";
        var now = DateTimeOffset.UtcNow;
        var excluded = new HashSet<string>(ModelAvailability.IdComparer);
        var models = new List<string>();
        const RegexOptions options = RegexOptions.Multiline | RegexOptions.CultureInvariant | RegexOptions.IgnoreCase;
        document = WebUtility.HtmlDecode(document);
        if (service == "hunyuan") document = string.Join('\n', TokenHubIds(document, now));
        var headings = Regex.Match(document, @"^(#{1,6})[ \t]+([^\r\n]+)", options, TimeSpan.FromSeconds(2));
        var retiredLevel = 0;
        foreach (Match match in Regex.Matches(document, source.Pattern!, options, TimeSpan.FromSeconds(2)))
        {
            while (headings.Success && headings.Index < match.Index)
            {
                var level = headings.Groups[1].Length;
                if (level <= retiredLevel) retiredLevel = 0;
                if (retiredLevel == 0 && headings.Groups[2].Value.Trim().ToLowerInvariant() is
                    "retired models" or "shutdown models" or "decommissioned models" or "已下线模型" or "已停用模型")
                    retiredLevel = level;
                headings = headings.NextMatch();
            }
            var id = match.Groups["id"].Value;
            if (!ModelSettings.IsModelName(id) || source.Exclude?.Any(part => id.Contains(part, StringComparison.OrdinalIgnoreCase)) == true)
                continue;
            // Only the GLM website advertises display titles instead of API IDs.
            if (source.LowercaseIds) id = id.ToLowerInvariant();
            if (retiredLevel != 0 || ModelAvailability.IsRetired(id, service, now) ||
                HasRetirementNotice(document.AsSpan(match.Index + match.Length)))
                excluded.Add(id);
            else
                models.Add(id);
        }
        return new ModelDirectory(models.Except(excluded, ModelAvailability.IdComparer).ToArray(), IsPublic: true, Excluded: excluded);
    }

    private static bool HasRetirementNotice(ReadOnlySpan<char> suffix)
    {
        var notice = suffix[..Math.Min(80, suffix.Length)].TrimStart(" \t|`*([（".AsSpan());
        return notice.StartsWith("已下线") || notice.StartsWith("已停用") ||
            notice.StartsWith("retired", StringComparison.OrdinalIgnoreCase) ||
            notice.StartsWith("decommissioned", StringComparison.OrdinalIgnoreCase);
    }
}
