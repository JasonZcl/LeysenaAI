using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using LeysenaAI;

internal static partial class Checks
{
    private sealed class CatalogResponses(params string[] replies) : HttpMessageHandler
    {
        internal readonly List<Uri> Requests = [];

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Verify(request.Method == HttpMethod.Get && Requests.Count < replies.Length, "unexpected model discovery fallback");
            Requests.Add(request.RequestUri!);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(replies[Requests.Count - 1], Encoding.UTF8, "application/json")
            });
        }
    }

    private static async Task ModelCatalogChecks()
    {
        var now = new DateTimeOffset(2026, 12, 16, 0, 0, 0, TimeSpan.Zero);
        bool Retired(string service, string id) => ModelAvailability.IsRetired(id, service, now);
        Verify(Retired("openai", "GPT-4O-2024-05-13") && !Retired("openai", "gpt-4o") &&
            ModelAvailability.IsRetired("gpt-4o", "openai", new DateTimeOffset(2027, 1, 14, 0, 0, 0, TimeSpan.Zero)),
            "exact version and shutdown date, no premature removal");
        Verify(Retired("claude", "CLAUDE-3-5-SONNET-latest") && Retired("gemini", "Gemini-2.0-FLASH") &&
            Retired("custom", "OpenAI/GPT-4-32k") && !Retired("custom", "my-deployment/gpt-4-32k") &&
            !Retired("ollama", "gpt-4-32k") && !Retired("chatgpt", "gpt-4-32k"), "provider and deployment boundaries");
        Verify(Retired("qwen", "DeepSeek-V4-Flash") && !Retired("deepseek", "deepseek-v4-flash") &&
            !Retired("custom", "DeepSeek-V4-Flash") && Retired("siliconflow", "pro/ZAI-org/glm-5.1") &&
            !Retired("siliconflow", "zai-org/GLM-5.1") && Retired("doubao", "Doubao-Seed-1-8-251215") &&
            !Retired("hunyuan", "hy3") && Retired("hunyuan", "Hy3-Preview"), "host-specific retirement boundaries");

        bool Blocked(object entry) => ModelAvailability.IsUnavailable(JsonSerializer.SerializeToElement(entry), now);
        Verify(Blocked(new { lifecycle = new { Status = "EnD_of_LiFe" } }) && Blocked(new { IS_ENABLED = 0 }) &&
            Blocked(new { shutdown_date = "2026-12-15" }) && Blocked(new { offlineAt = now.ToUnixTimeSeconds() }) &&
            Blocked(new { expiration_date = now.ToUnixTimeMilliseconds() }) &&
            !Blocked(new { shutdownDate = "2026-12-16T08:00:01+08:00", deprecated = true, status = "deprecated" }) &&
            !Blocked(new { status = "discontinued", offline_at = 0 }) && !Blocked(new { status = "PRE_OFFLINE" }),
            "terminal model metadata, dates, seconds, milliseconds and planned retirements");

        var responses = new CatalogResponses(
            """
            {"data":[{"id":" MiniMax-M4 "},{"id":"Old-Server"},{"id":"GPT-4-32K"},
                     {"id":"Vendor/Private-preview","status":"DEPRECATED"},{"id":"Future","shutdown_date":"2999-01-01"},
                     {"id":"Past","shutdown_date":"2020-05-12"},{"id":"NoText","architecture":{"output_modalities":["image"]}}],
             "has_more":true,"last_id":"StAy-Cased"}
            """,
            """
            {"Data":[{"id":"minimax-m4"},{"ID":"OLD-SERVER","status":"oFfLiNe"},{"id":"No","is_available":false},
                     {"id":"  ","Model":"Team/My-LoRA"},{"ModelId":"A","architecture":{"output_modalities":["TEXT"]}}]}
            """,
            """
            {"models":[{"name":"MoDeLs/My-Gemini","supportedGenerationMethods":["GenerateContent"]},
                       {"name":"models/GEMINI-2.0-FLASH"},{"name":"models/Embed","supportedGenerationMethods":["embedContent"]}]}
            """,
            """{"data":[{"id":"GPT-4-32K"},{"id":"OTHER","lifecycle":"Retired"}]}""",
            """["DEEPSEEK-CHAT","deepseek-reasoner"]""");
        using var network = new WorkspaceNetwork(new ProxySettings(), responses);
        var client = new ModelClient(network);
        var list = await client.ListGatewayModelsAsync(ModelProvider.Compatible, new Uri("https://example.invalid/v1"), "", default);
        Verify(list.Models.SequenceEqual(["A", "Future", "MiniMax-M4", "Team/My-LoRA", "Vendor/Private-preview"]) &&
            list.Catalog.IsExcluded("OLD-server") && responses.Requests[1].Query == "?after_id=StAy-Cased",
            "first spelling retained, pagination cursor preserved, retired duplicates suppressed across pages");
        var gemini = await client.ListPublicModelsAsync(ModelProvider.Gemini, new Uri(ModelPresets.Find("gemini")!.BaseUrl), default);
        Verify(gemini.SequenceEqual(["My-Gemini"]), "Gemini resource names preserve the model ID");
        var empty = await OfficialModelCatalog.ForConnectionAsync(client, Official, new Uri(Official.BaseUrl), default);
        Verify(!empty.IsPublic && empty.Models.Count == 0 && empty.IsExcluded("other"), "all-retired account must not use public docs");
        var retired = await client.ListGatewayModelsAsync(ModelProvider.Compatible, new Uri("https://api.deepseek.com"), "", default);
        Verify(retired.Models.Count == 0 && retired.Catalog.HasExclusions && responses.Requests.Count == 5,
            "successful filtered lists stop protocol fallback");
        var merged = empty.MergePlan(new ModelDirectory(["Other", "OTHER"], PlanNames:
            new Dictionary<string, string>(ModelAvailability.IdComparer) { ["Other"] = "Member Model" }));
        Verify(merged.Models.SequenceEqual(["Other"]) && !merged.IsExcluded("Other") && merged.IsExcluded("gpt-4-32K"),
            "plan and API availability are independent");

        var doc = OfficialModelCatalog.ReadDocument(OfficialModelCatalog.Find("openai")!, """
            ## Deprecated models
            [a](/api/docs/models/GPT-6-Example.md)
            [b](/api/docs/models/gpt-6-example.md)
            [c](/api/docs/models/GPT-4-32K.md)
            ## Retired models
            [d](/api/docs/models/gpt-6-gone.md)
            ### Older snapshots
            [e](/api/docs/models/gpt-6-old.md)
            ## Active models
            [f](/api/docs/models/gpt-6-active.md)
            """);
        Verify(doc.Models.SequenceEqual(["GPT-6-Example", "gpt-6-active"]) && doc.IsExcluded("GPT-6-OLD"),
            "public docs respect nested shutdown headings without dropping still usable deprecated models");
        var doubao = OfficialModelCatalog.ReadDocument(OfficialModelCatalog.Find("doubao")!, """
            | [doubao-seed-soon](url) `即将下线` |
            | [doubao-seed-gone](url) `已下线` |
            """);
        Verify(doubao.Models.SequenceEqual(["doubao-seed-soon"]), "official notices distinguish scheduled and completed shutdowns");
        var tokenHub = OfficialModelCatalog.ReadDocument(OfficialModelCatalog.Find("hunyuan")!, """
            <table><tr><th>模型名称</th><th>model（调用参数）</th></tr>
            <tr><td>Hy4</td><td><span>hy4</span></td></tr>
            <tr><td>Example</td><td><span>example-1</span><span>EXAMPLE-2</span></td></tr>
            <tr><td>Example（2025-01-01下线）</td><td>example-old</td></tr></table>
            <table><tr><td>Picture</td><td>image-1</td></tr></table>
            """);
        Verify(tokenHub.Models.SequenceEqual(["hy4", "example-1", "EXAMPLE-2"]) && tokenHub.IsExcluded("exAMPLE-old"),
            "Tencent uses exact invocation IDs from the language table, not marketing titles");
        Console.WriteLine("Verified provider retirement dates, catalog pagination, casing, duplicate and fallback handling.");
    }
}
