using System.Collections.Concurrent;
using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using LeysenaAI;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

internal static partial class Checks
{
    private static async Task<int> PublicCatalogChecks()
    {
        using var network = new WorkspaceNetwork(new ProxySettings());
        var client = new ModelClient(network);
        var results = await Task.WhenAll(ModelPresets.All.Select(async preset =>
        {
            if (OfficialModelCatalog.Find(preset.Id) is not { } source) return true;
            try
            {
                var models = await OfficialModelCatalog.FetchAsync(client, source, CancellationToken.None);
                Console.WriteLine($"{preset.Id}: {models.Count} {string.Join(", ", models.Take(7))}");
                return models.Count > 0;
            }
            catch (AssistantException error) { Console.WriteLine($"{preset.Id}: {error.Message}"); return false; }
        }));
        return results.All(ok => ok) ? 0 : 1;
    }

    private static async Task ProviderChecks(string root)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        await using var mock = builder.Build();
        var observed = new ConcurrentQueue<string>();
        var logo = await File.ReadAllBytesAsync(Path.Combine("LeysenaAI", "Assets", "LeysenaAI.png"));
        mock.MapPost("/{vendor}/{**operation}", async ctx =>
        {
            var id = (string)ctx.Request.RouteValues["vendor"]!;
            var route = (string)ctx.Request.RouteValues["operation"]!;
            var headers = ctx.Request.Headers;
            Verify(headers.Authorization == "Bearer fixture-" + id && !headers.ContainsKey("x-api-key") &&
                !headers.ContainsKey("x-goog-api-key"), id + " credentials");
            using var read = await JsonDocument.ParseAsync(ctx.Request.Body);
            var body = read.RootElement;
            bool Has(string name) => body.TryGetProperty(name, out _);
            JsonElement Get(string name) => body.GetProperty(name);
            var searching = Has("tools") || Has("enable_search") || Has("web_search_options");
            observed.Enqueue(id + "/" + route + (searching ? "/tool" : ""));
            Verify(!Has("service_tier") || id == "custom", "no invalid speed parameter: " + id);
            if (route.StartsWith("images"))
            {
                Verify(Get("prompt").GetString() == "paint" && !Has("quality") && !Has("output_format"), id + " image schema");
                if (id == "siliconflow") Verify(Has("image_size"), "SiliconFlow size");
                if (id == "minimax" && route == "images/edits") Verify(Get("images")[0].GetProperty("image_url").GetString()!.StartsWith("data:"), "MiniMax reference");
                if (id == "openrouter") Verify(route == "images", "OpenRouter route");
                if (Get("model").GetString() == "blocked-url")
                    await ctx.Response.WriteAsJsonAsync(new { data = new[] { new { url = "https://127.0.0.1/private" } } });
                else await ctx.Response.WriteAsJsonAsync(new { data = new[] { new { b64_json = logo } } });
                return;
            }
            if (route == "tools/search_pro")
            {
                Verify(id == "kimi" && Get("text_query").GetString() == "public-keywords" && !Has("messages") && !Has("model"), "Kimi query minimization");
                await ctx.Response.WriteAsJsonAsync(new { search_results = new[] { new { url = "https://example.org/kimi",
                    title = "Kimi", snippet = "kimi-snippet", chunks = new[] { new { text = "kimi-extract" } } } } });
                return;
            }
            if (route == "conversations")
            {
                Verify(id == "mistral" && Has("inputs") && !Get("store").GetBoolean(), "Mistral request");
                await ctx.Response.WriteAsJsonAsync(new { outputs = new object[]
                {
                    new { type = "tool.execution", name = Get("tools")[0].GetProperty("type").GetString(), completed_at = "2026-10-01", id = "execution" },
                    new { type = "message.output", content = new object[] { new { type = "text", text = "result" },
                        new { type = "tool_reference", url = "https://example.org/mistral" } } }
                }, usage = new { prompt_tokens = 3, completion_tokens = 4 } });
                return;
            }
            if (route == "responses")
            {
                var type = Get("tools")[0].GetProperty("type").GetString();
                Verify(Has("input") && !Has("messages") && !Has("tool_choice") && !Has("max_tool_calls") &&
                    !Get("tools")[0].TryGetProperty("container", out _), "non-OpenAI Responses parameters " + id);
                if (id == "deepseek")
                    Verify(type == (Get("model").GetString() == "deepseek-v4-pro" ? "web_search" : "deepseek_web_search"), "DeepSeek tool version");
                var action = type == "code_interpreter" ? "code_interpreter_call" : "web_search_call";
                await ctx.Response.WriteAsJsonAsync(new { status = "completed", output = new object[] {
                    new { type = action, id = "t", status = "completed", results = new[] { new { title = "original", url = "https://example.org/" + id } } },
                    new { type = "message", content = new[] { new { type = "output_text", text = "result" } } } },
                    usage = new { input_tokens = 3, output_tokens = 4 } });
                return;
            }

            Verify(route == "chat/completions" && Get("stream").GetBoolean(), "chat route " + id);
            if (!searching)
            {
                Verify(id is "deepseek" or "kimi" or "minimax" or "custom" || !Has("reasoning_effort"), "effort isolation " + id);
                if (id == "kimi") Verify(Get("reasoning_effort").GetString() == "high", "Kimi K3 effort");
                if (id is "glm" or "doubao" or "hunyuan")
                    Verify(Get("thinking").GetProperty("type").GetString() == "disabled", id + " thinking mode");
                if (id is "qwen" or "siliconflow") Verify(!Get("enable_thinking").GetBoolean(), id + " thinking mode");
                if (id == "deepseek") Verify(Get("reasoning_effort").GetString() == "high", "DeepSeek effort");
                if (id == "openrouter") Verify(Get("reasoning").GetProperty("effort").GetString() == "high", "OpenRouter reasoning");
                var prompt = Get("messages").ToString();
                if (id == "kimi" && prompt.Contains("kimi-snippet")) Verify(prompt.Contains("kimi-extract"), "Kimi synthesis evidence");
                await ctx.Response.WriteAsJsonAsync(new { choices = new[] { new { message = new { content =
                    prompt.Contains("只输出一行关键词") ? "public-keywords" : "ok" }, finish_reason = "stop" } },
                    usage = new { prompt_tokens = 3, completion_tokens = 4 } });
                return;
            }
            if (id == "qwen")
            {
                Verify(Get("enable_search").GetBoolean() && Get("search_options").GetProperty("forced_search").GetBoolean() &&
                    Get("include_tool_usage").GetBoolean() && Get("stream_options").GetProperty("include_usage").GetBoolean(), "Bailian search flags");
                ctx.Response.ContentType = "text/event-stream";
                await ctx.Response.WriteAsync("data: " + """{"choices":[{"delta":{"content":"result"},"finish_reason":"stop"}]}""" + "\n\n");
                await ctx.Response.WriteAsync("data: " + """{"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4,"x_tools":{"search":{"count":2}}}}""" + "\n\ndata: [DONE]\n\n");
                return;
            }
            var source = new { url = "https://example.org/" + id, title = id };
            var message = new Dictionary<string, object> { ["content"] = "result" };
            var answer = new Dictionary<string, object> { ["choices"] = new[] { new { message, finish_reason = "stop" } },
                ["usage"] = new { prompt_tokens = 3, completion_tokens = 4 } };
            switch (id)
            {
                case "hunyuan":
                    Verify(Get("web_search_options").GetProperty("enable").GetBoolean(), "TokenHub activation");
                    message["search_results"] = new[] { source };
                    break;
                case "glm":
                    Verify(Get("tools")[0].GetProperty("web_search").GetProperty("search_result").GetBoolean(), "GLM request");
                    answer["web_search"] = new[] { new { link = source.url, title = id } };
                    break;
                case "doubao" or "openrouter":
                    Verify(id == "doubao" ? !Get("web_search_options").EnumerateObject().Any() :
                        Get("tools")[0].GetProperty("type").GetString() == "openrouter:web_search", "Ark and OpenRouter search");
                    message["annotations"] = new[] { new { type = "url_citation", url_citation = source } };
                    break;
                default: throw new Exception("unexpected local tool route " + id);
            }
            await ctx.Response.WriteAsJsonAsync(answer);
        });
        await mock.StartAsync();
        var folder = Path.Combine(root, "provider-matrix");
        var window = Open(folder);
        var session = (WorkspaceSession)window.DataContext;
        session.SetApprovalMode(OperationApprovalMode.FullAccess);
        var settings = new ModelSettingsWindow(session) { ShowActivated = false, ShowInTaskbar = false,
            WindowStartupLocation = WindowStartupLocation.Manual, Left = -12000, Top = -12000 };
        settings.Show();
        var connections = new Dictionary<string, ModelSettings>();
        foreach (var preset in ModelPresets.All)
        {
            settings.PresetBox.SelectedItem = preset;
            settings.UpdateLayout();
            var profile = new ModelSettings { PresetId = preset.Id, Provider = preset.Provider, BaseUrl = mock.Urls.Single() + "/" + preset.Id,
                Model = preset.SuggestedModel.Length > 0 ? preset.SuggestedModel : "test", ApiKey = "fixture-" + preset.Id,
                ServiceTier = "priority", ReasoningEffort = preset.Id is "glm" or "doubao" or "hunyuan" or "qwen" or "siliconflow" ? "disabled" : "high" };
            connections[preset.Id] = profile;
            if (preset.Id == "qwen")
            {
                Verify(!settings.SpeedSection.IsVisible && settings.EffortSection.IsVisible, "Qwen thinking UI");
                Capture((FrameworkElement)settings.Content, Path.Combine(root, "domestic-model.png"));
            }
            if (preset.Id == "deepseek")
                Verify(!settings.SpeedSection.IsVisible && settings.ProtocolHint.Text.Contains("联网搜索"), "DeepSeek form");
            if (preset.Id == "hunyuan")
                Verify(settings.AddressBox.Text == ProviderCapabilities.TokenHub && settings.ModelBox.Text == "hy3", "TokenHub default");
        }
        settings.Close();
        Verify(connections.Count == 17, "all model center choices covered");
        Verify((connections["hunyuan"] with { BaseUrl = ProviderCapabilities.LegacyHunyuan }).Service() == "hunyuan-legacy", "legacy Tencent stays separate");
        Verify((connections["custom"] with { Model = "deepseek-flash" }).Service() == "custom", "model name alone cannot select APIs");
        Verify((connections["custom"] with { BaseUrl = "https://api.deepseek.com/v1" }).Service() == "deepseek", "official custom endpoint recognized");
        var client = session.Client;
        var compatible = connections.Values.Where(x => x.Provider == ModelProvider.Compatible).ToArray();
        foreach (var profile in compatible)
        {
            session.NewConversation();
            session.SaveModel(profile, true);
            var id = profile.PresetId;
            session.Current.Draft = "plain";
            await session.SendAsync();
            var plain = session.Current.Messages.Last();
            Verify(plain.State == ReplyState.Complete && plain.Text == "ok" && plain.Usage.Single().Total == 7, "plain " + id + " " + plain.Notice);
            foreach (var tool in new[] { ChatTool.Search, ChatTool.Analyze })
            {
                if (!profile.SupportsTool(tool)) continue;
                session.SelectTool(tool);
                session.Current.Draft = "public query";
                await session.SendAsync();
                var answer = session.Current.Messages.Last();
                Verify(answer.State == ReplyState.Complete && answer.Tool == tool && answer.Usage.Last().Total == 7,
                    $"{id} {tool} {answer.Notice} {session.Notice}");
                if (tool == ChatTool.Search)
                    Verify(id == "qwen" ? answer.Usage.Single().Searches == 2 : answer.Sources.Single().Host == "example.org", "search evidence " + id);
                else Verify(answer.Notice.Contains("完成计算"), "analysis evidence " + id);
            }
            if (id == "deepseek")
            {
                session.SelectModel(profile.Id, "deepseek-v4-pro");
                session.SelectTool(ChatTool.Search);
                session.Current.Draft = "query with Pro";
                await session.SendAsync();
                Verify(session.Current.Messages.Last().State == ReplyState.Complete, "DeepSeek Pro search");
            }
            if (id == "custom" || !profile.SupportsTool(ChatTool.Image)) continue;
            if (id == "siliconflow")
                Verify(session.PlanTools(profile, ChatTool.Image, editImage: true).Steps.Single().Service.Model.EndsWith("Edit-2509"), "auto SiliconFlow edit model");
            var imageService = session.ResolveTool(ChatTool.Image);
            Verify(!imageService.Model.StartsWith("gpt-image-"), "own image model " + id);
            foreach (var edit in new[] { false, true })
            {
                if (edit && id == "glm") continue;
                var target = edit && id == "siliconflow" ? imageService with { Model = "Qwen/Qwen-Image-Edit-2509" } : imageService;
                var bytes = await client.CreateImageAsync(target, new ChatMessage { IsUser = true, Text = "paint",
                    Images = edit ? [await ClipboardImage.FromFileAsync(Path.Combine("LeysenaAI", "Assets", "LeysenaAI.png"))] : [] },
                    new ModelExchange(target, "test", _ => { }), default);
                Verify(bytes.SequenceEqual(logo), "image result " + id);
            }
        }
        var bad = connections["glm"] with { Model = "blocked-url" };
        try
        {
            await client.CreateImageAsync(bad, new ChatMessage { Text = "paint" }, new ModelExchange(bad, "test", _ => { }), default);
            throw new Exception("untrusted image URL accepted");
        }
        catch (AssistantException ex) { Verify(ex.Message.Contains("地址不可用"), "no private downloads"); }
        var qwen = connections["qwen"];
        session.SaveToolServices(new ToolPreferences(Search: ToolBinding.For(qwen), Analyze: ToolBinding.For(qwen),
            Image: ToolBinding.For(qwen with { Model = qwen.ImageModel() })));
        foreach (var profile in compatible)
        {
            var plan = session.PlanTools(profile, ChatTool.Auto);
            Verify(plan.Steps.Length == 2 && plan.Steps.All(s => s.Service.Id == qwen.Id), "shared tools for " + profile.PresetId);
        }
        session.NewConversation();
        session.SaveModel(connections["siliconflow"], true);
        session.SelectTool(ChatTool.Analyze);
        session.Current.Draft = "calculate";
        await session.SendAsync();
        Verify(session.Current.Messages.Last().Usage.Select(call => call.Model).SequenceEqual([qwen.Model, connections["siliconflow"].Model]),
            "SiliconFlow with a domestic analysis service");
        window.Close();
        Console.WriteLine($"Verified {connections.Count} presets, {compatible.Length} Chat Completions profiles, {observed.Count} local HTTP calls.");
    }
}
