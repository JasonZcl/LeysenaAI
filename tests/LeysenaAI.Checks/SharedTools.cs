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
    private static async Task SharedToolChecks(App app, string root)
    {
        var data = Path.Combine(root, "sharing");
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        await using var mock = builder.Build();
        var requests = new ConcurrentQueue<(string Service, string Text)>();
        var received = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        mock.MapGet("/main/models", (HttpContext context) =>
        {
            Verify(context.Request.Headers.Authorization == "Bearer main-test", "catalog credential");
            return Results.Json(new { data = new[] { new { id = "deepseek-flash" }, new { id = "deepseek-v4-pro" } } });
        });
        mock.MapGet("/anthropic/models", (HttpContext context) =>
        {
            Verify(context.Request.Headers["x-api-key"] == "claude-test", "native catalog credential");
            return Results.Json(new { data = new[] { new { id = "claude-sonnet-4-6" }, new { id = "claude-haiku-4-5" } } });
        });
        mock.MapPost("/main/chat/completions", async context =>
        {
            var req = context.Request;
            Verify(req.Headers.Authorization == "Bearer main-test" && !req.Headers.ContainsKey("x-api-key"), "primary authorization");
            using var json = await JsonDocument.ParseAsync(req.Body);
            var body = json.RootElement;
            Verify(!body.TryGetProperty("tools", out _) && body.GetProperty("model").GetString() == "deepseek-flash", "plain primary request");
            var messages = body.GetProperty("messages");
            var prompt = messages[messages.GetArrayLength() - 1].GetProperty("content").GetString()!;
            var choose = messages[0].GetProperty("content").GetString()!.Contains("只判断这次请求");
            requests.Enqueue((choose ? "router" : "main", prompt));
            var answer = choose ? prompt.Contains("invalid") ? "make_payment" : prompt.Contains("plain") ? "none" : "both" : "主模型整理完成";
            await context.Response.WriteAsJsonAsync(new { choices = new[] { new { message = new { content = answer }, finish_reason = "stop" } },
                usage = new { prompt_tokens = 100, prompt_cache_hit_tokens = 20, completion_tokens = 10 } });
        });
        mock.MapPost("/openai/responses", async context =>
        {
            using var json = await JsonDocument.ParseAsync(context.Request.Body);
            var body = json.RootElement;
            Verify(context.Request.Headers.Authorization == "Bearer helper-test" &&
                body.GetProperty("tools")[0].GetProperty("type").GetString() == "web_search" &&
                body.GetProperty("input").GetArrayLength() == 1, "OpenAI helper auth and isolated request");
            requests.Enqueue(("openai", body.GetProperty("input").ToString()));
            await context.Response.WriteAsJsonAsync(new { output = new object[] {
                new { type = "web_search_call", status = "completed", id = "ws_helper" },
                new { type = "message", content = new[] { new { type = "output_text", text = "openai-facts" } } } },
                usage = new { input_tokens = 10, output_tokens = 15 } });
        });
        mock.MapPost("/anthropic/messages", async context =>
        {
            var req = context.Request;
            Verify(req.Headers["x-api-key"] == "claude-test" && req.Headers.Authorization.Count == 0 &&
                !req.Headers.ContainsKey("x-goog-api-key"), "Claude key isolation");
            using var json = await JsonDocument.ParseAsync(req.Body);
            var body = json.RootElement;
            var messages = body.GetProperty("messages");
            var text = messages.ToString();
            if (!body.TryGetProperty("tools", out var tools))
            {
                Verify(text.Contains("openai-facts"), "Claude receives actual search result");
                requests.Enqueue(("claude-main", text));
                await context.Response.WriteAsJsonAsync(new { content = new[] { new { type = "text", text = "claude-final" } },
                    stop_reason = "end_turn", usage = new { input_tokens = 20, output_tokens = 30 } });
                return;
            }
            var name = tools[0].GetProperty("type").GetString()!;
            Verify(!text.Contains("PRIVATE-HISTORY") && !text.Contains("main-test") && !text.Contains("gemini-test"), "no helper leakage");
            requests.Enqueue(("claude", text));
            if (text.Contains("cancel-me"))
            {
                received.TrySetResult();
                await Task.Delay(5000, context.RequestAborted);
                return;
            }
            if (name == "code_execution_20250825")
            {
                await context.Response.WriteAsJsonAsync(new { content = new object[] {
                    new { type = "bash_code_execution_tool_result", content = new { type = "bash_code_execution_result", return_code = 0 } },
                    new { type = "text", text = "claude-calculation" } }, stop_reason = "end_turn", usage = new { input_tokens = 10, output_tokens = 12 } });
                return;
            }
            Verify(name == "web_search_20250305", "Claude search definition");
            context.Response.ContentType = "text/event-stream";
            Task Write(string packet) => context.Response.WriteAsync("data: " + packet + "\n\n");
            await Write("""{"type":"message_start","message":{"usage":{"input_tokens":16,"cache_read_input_tokens":4}}}""");
            await Write("""{"type":"content_block_start","content_block":{"type":"server_tool_use","name":"web_search"}}""");
            if (text.Contains("unsupported"))
                await Write("""{"type":"content_block_start","content_block":{"type":"web_search_tool_result","content":{"type":"web_search_tool_result_error","error_code":"unavailable"}}}""");
            else if (!text.Contains("no-evidence"))
            {
                await Write("""{"type":"content_block_start","content_block":{"type":"web_search_tool_result","tool_use_id":"srv_1","content":[{"type":"web_search_result","title":"source","url":"https://example.org/claude"}]}}""");
                await Write("""{"type":"content_block_delta","delta":{"type":"citations_delta","citation":{"type":"web_search_result_location","url":"https://example.org/claude"}}}""");
            }
            await Write("""{"type":"content_block_delta","delta":{"type":"text_delta","text":"claude-evidence"}}""");
            await Write("""{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}""");
            await Write("""{"type":"message_stop"}""");
        });
        mock.MapPost("/google/models/{operation}", async context =>
        {
            var req = context.Request;
            Verify(req.Headers["x-goog-api-key"] == "gemini-test" && req.Headers.Authorization.Count == 0 &&
                !req.Headers.ContainsKey("x-api-key"), "Gemini key isolation");
            using var json = await JsonDocument.ParseAsync(req.Body);
            var body = json.RootElement;
            var text = body.GetProperty("contents").ToString();
            Verify(!text.Contains("PRIVATE-HISTORY") && !text.Contains("main-test"), "Google history isolation");
            if (req.Path.Value!.EndsWith(":generateContent"))
            {
                Verify(req.Path.Value.Contains(ToolRouting.GeminiImage) && body.GetProperty("generationConfig").ToString().Contains("IMAGE"), "Gemini image request");
                requests.Enqueue((text.Contains("inlineData") ? "edit" : "image", ""));
                var bytes = File.ReadAllBytes(Path.Combine("LeysenaAI", "Assets", "LeysenaAI.png"));
                await context.Response.WriteAsJsonAsync(new { candidates = new[] { new { content = new { parts = new object[] {
                    new { thought = true, inlineData = new { mimeType = "image/png", data = "broken" } },
                    new { inlineData = new { mimeType = "image/png", data = bytes } } } } } },
                    usageMetadata = new { promptTokenCount = 10, totalTokenCount = 230 } });
                return;
            }
            Verify(req.Path.Value.EndsWith(":streamGenerateContent") && req.Query["alt"] == "sse", "Gemini route");
            var tool = body.GetProperty("tools")[0];
            if (tool.TryGetProperty("googleSearch", out _))
            {
                requests.Enqueue(("google-search", text));
                await context.Response.WriteAsJsonAsync(new { candidates = new[] { new { finishReason = "STOP",
                    content = new { parts = new[] { new { text = "gemini-search" } } },
                    groundingMetadata = new { webSearchQueries = new[] { "test" },
                        groundingChunks = new[] { new { web = new { uri = "https://example.org/google", title = "Google" } } } } } } });
                return;
            }
            Verify(tool.TryGetProperty("codeExecution", out _), "Gemini analysis definition");
            requests.Enqueue(("gemini", text));
            context.Response.ContentType = "text/event-stream";
            await context.Response.WriteAsync("data: " + """{"candidates":[{"content":{"parts":[{"executableCode":{"code":"print(2)"}}]}}]}""" + "\n\n");
            await context.Response.WriteAsync("data: " + """{"candidates":[{"finishReason":"STOP","content":{"parts":[{"codeExecutionResult":{"outcome":"OUTCOME_OK","output":"2"}},{"text":"gemini-computed"}]}}],"usageMetadata":{"promptTokenCount":11,"totalTokenCount":24}}""" + "\n\n");
        });
        await mock.StartAsync();
        var server = mock.Urls.Single();
        var main = new ModelSettings { Provider = ModelProvider.Compatible, Name = "DeepSeek", BaseUrl = server + "/main",
            Model = "deepseek-flash", ApiKey = "main-test", RequestStreamUsage = true, PresetId = "custom" };
        var claude = new ModelSettings { Provider = ModelProvider.Claude, Name = "Claude", BaseUrl = server + "/anthropic",
            Model = "claude-sonnet-4-6", ApiKey = "claude-test", PresetId = "custom" };
        var gemini = new ModelSettings { Provider = ModelProvider.Gemini, Name = "Gemini", BaseUrl = server + "/google",
            Model = "gemini-3-flash-preview", ApiKey = "gemini-test", PresetId = "custom" };
        var window = Open(data);
        var session = (WorkspaceSession)window.DataContext;
        session.SaveModel(claude, true);
        session.SaveModel(gemini, false);
        session.SaveModel(Official, false);
        session.SetApprovalMode(OperationApprovalMode.FullAccess);
        async Task<ChatMessage> Send(ChatTool tool, string text, ReplyState expected = ReplyState.Complete)
        {
            session.SelectTool(tool);
            Verify(session.Current.DraftTool == tool, "select " + tool + ": " + session.Notice);
            session.Current.Draft = text;
            await session.SendAsync();
            var reply = session.Current.Messages.Last();
            Verify(reply.State == expected, $"{tool} {text}: {reply.Notice} {session.Notice}");
            return reply;
        }

        var native = await Send(ChatTool.Search, "native-search");
        Verify(native.Usage.Single() is { Total: 27, Searches: 1 } && native.Sources.Single().Host == "example.org", "Claude native SSE result");
        Verify((await Send(ChatTool.Analyze, "native-calculation")).Notice.Contains("完成计算"), "Claude native analysis");
        var searchService = new ModelSettings { BaseUrl = server + "/openai", Model = "gpt-test", Provider = ModelProvider.OpenAI,
            ApiKey = "helper-test", PresetId = "custom" };
        session.SaveModel(searchService, false);
        session.SaveToolServices(new ToolPreferences(Search: ToolBinding.For(searchService)));
        var claudeMain = await Send(ChatTool.Search, "find with GPT");
        Verify(claudeMain.Text == "claude-final" && session.Settings.Id == claude.Id &&
            claudeMain.Usage.Select(u => u.Model).SequenceEqual([searchService.Model, claude.Model]), "Claude primary with Responses helper");
        session.SaveToolServices(new ToolPreferences());
        session.NewConversation();
        session.SaveModel(gemini, true);
        Verify((await Send(ChatTool.Search, "native-search")).Sources.Single().Title == "Google", "Gemini native search grounding");
        Verify((await Send(ChatTool.Analyze, "native-gemini")).Usage.Single().Total == 24, "Gemini native code");
        session.NewConversation();
        session.SaveModel(main, true);
        Verify(session.ToolDescription(ChatTool.Search).Contains("配置"), "no implicit fallback on compatible-only connections");
        session.Current.Draft = "保留草稿";
        window.ToolsButton.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Verify(window.AppTools.Items.Count == 4, "application tools remain available to a compatible model");
        window.ToolSettingsButton.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        await Task.Delay(100);
        var settings = window.SharedTools;
        Verify(session.ShowToolSettings && settings.IsVisible, "inline tool settings");
        var rows = settings.Routes.Items.Cast<ToolSettingsPage.ToolRow>().ToArray();
        Verify(rows[0].Choices.All(item => item.Service?.Id != main.Id) && rows[3].Choices.Count == 2, "filter incompatible protocols");
        foreach (var row in rows)
        {
            var service = row.Tool switch { ChatTool.Search => claude, ChatTool.Voice => Official, _ => gemini };
            row.Selected = row.Choices.Single(item => item.Service?.Id == service.Id);
        }
        void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        settings.UpdateLayout();
        var rowElement = (FrameworkElement)settings.Routes.ItemContainerGenerator.ContainerFromIndex(0);
        var picker = Descendants(rowElement).OfType<ComboBox>().Single(c => c.IsEditable);
        picker.IsDropDownOpen = true;
        for (var i = 0; i < 100 && picker.Items.Count == 0; i++) await Task.Delay(10);
        Verify(picker.Items.Count == 2 && picker.Text == claude.Model, "tool dropdown reads correct provider and preserves selection");
        picker.SelectedItem = "claude-haiku-4-5";
        picker.IsDropDownOpen = false;
        Verify(rows[0].Model == "claude-haiku-4-5", "dropdown selection binds model");
        rows[0].Model = claude.Model;
        Click(settings.SaveServices);
        Verify(session.ToolServices.Search == ToolBinding.For(claude) && session.ToolServices.Image?.Model == ToolRouting.GeminiImage, "save shared routes");
        settings.PriceModel.IsDropDownOpen = true;
        for (var i = 0; i < 100 && settings.PriceModel.Items.Count == 0; i++) await Task.Delay(10);
        Verify(settings.PriceModel.Items.Count == 2 && settings.PriceModel.Text == main.Model, "price dropdown preserves current ID");
        settings.PriceModel.IsDropDownOpen = false;
        settings.InputPrice.Text = "2";
        settings.CachePrice.Text = "0.2";
        settings.OutputPrice.Text = "10";
        Click(settings.SavePrice);
        Verify(session.Usage.PriceFor(main) == new TokenRate(2, .2m, 10), "save exact model pricing");
        Verify(session.Usage.PriceFor(main with { Model = "other" }) == null && session.Usage.PriceFor(main with { BaseUrl = server + "/changed" }) == null, "no pricing across endpoint changes");
        app.ApplyAppearance(Appearance.Standard);
        await Task.Delay(130);
        Capture((FrameworkElement)window.Content, Path.Combine(root, "tool-settings.png"));
        app.ApplyAppearance(Appearance.Dark);
        window.Width = 920;
        await Task.Delay(130);
        Capture((FrameworkElement)window.Content, Path.Combine(root, "tool-settings-dark.png"));
        session.OpenConversation(session.Current);
        Verify(session.Current.Draft == "保留草稿" && session.Settings.Id == main.Id, "tool settings preserve draft and primary");
        Click(window.VoiceButton);
        Verify(window.VoicePanel.IsVisible && session.Settings.Id == main.Id, "dedicated voice service without switching primary");
        session.OpenUsage();
        session.OpenConversation(session.Current);

        var prior = await Send(ChatTool.None, "PRIVATE-HISTORY");
        Verify(prior.Usage.Single().Cost == .000264m, "custom price for primary and prompt_cache_hit_tokens");
        session.SetApprovalMode(OperationApprovalMode.Automatic);
        var before = requests.Count;
        session.SelectTool(ChatTool.Search);
        session.Current.Draft = "public question";
        var pending = session.SendAsync();
        for (var i = 0; i < 100 && session.Current.Messages.Last().PendingApproval == null; i++) await Task.Delay(10);
        var approval = session.Current.Messages.Last().PendingApproval;
        Verify(approval != null && approval.Targets.Single().Contains(claude.Model) &&
            approval.Detail.Contains("只接收"), "approval identifies receiving model and scope");
        approval!.Decide(false);
        await pending;
        Verify(requests.Count == before && session.Current.Messages.Last().State == ReplyState.Canceled, "decline before sharing");
        session.SetApprovalMode(OperationApprovalMode.FullAccess);
        var shared = await Send(ChatTool.Search, "public question");
        Verify(shared.Usage.Select(u => u.Model).SequenceEqual([claude.Model, main.Model]) &&
            shared.ModelLabel == main.Model && shared.Sources.Count == 1 && requests.Last().Text.Contains("claude-evidence") &&
            requests.Last().Text.Contains("https://example.org/claude") && session.Settings.Id == main.Id, "cross-provider search and synthesis");
        var auto = await Send(ChatTool.Auto, "search and compute");
        Verify(auto.Usage.Count == 4 && requests.TakeLast(4).Select(x => x.Service).SequenceEqual(["router", "claude", "gemini", "main"]) &&
            !requests.Skip(requests.Count - 2).First().Text.Contains("claude-evidence") &&
            requests.Last().Text.Contains("claude-evidence") && requests.Last().Text.Contains("gemini-computed"), "auto routes, independent inputs and synthesis");
        var plain = await Send(ChatTool.Auto, "plain");
        Verify(plain.Usage.Count == 2 && plain.Notice.Contains("未调用工具"), "auto no tools");
        await Send(ChatTool.Auto, "invalid", ReplyState.Failed);
        Verify(requests.Last().Service == "router", "unrecognized choice cannot execute tools");
        await Send(ChatTool.Search, "unsupported", ReplyState.Failed);
        Verify(requests.Last().Service == "claude", "provider tool error stops synthesis");
        await Send(ChatTool.Search, "no-evidence", ReplyState.Failed);
        Verify(requests.Last().Service == "claude", "tool execution evidence required");
        var canceled = Send(ChatTool.Search, "cancel-me", ReplyState.Canceled);
        await received.Task.WaitAsync(TimeSpan.FromSeconds(5));
        session.Stop();
        await canceled;
        Verify(requests.Last().Service == "claude", "cancellation stops synthesis");
        var image = await Send(ChatTool.Image, "gemini image");
        Verify(image.HasPicture && image.Usage.Single().Total == 230 && requests.Last().Service == "image", "Gemini image");
        await session.AttachAsync([image.PicturePath!]);
        await Send(ChatTool.Image, "edit");
        Verify(requests.Last().Service == "edit" && session.Settings.Id == main.Id, "Gemini image editing");
        session.NewConversation();
        session.SelectTool(ChatTool.Search);
        session.Current.Draft = "每隔30分钟生成库存简报";
        Verify(session.TryScheduleFromChat(), "schedule from shared search");
        var job = session.Automation.Jobs.Single();
        Verify(job.SearchService == ToolBinding.For(claude), "scheduled search snapshots helper");
        session.SetApprovalMode(OperationApprovalMode.Automatic);
        before = requests.Count;
        await session.Automation.TickAsync(job.NextRunAt!.Value.AddSeconds(1));
        Verify(requests.Count == before && session.Automation.Runs.First().State == ReplyState.Skipped,
            "automatic mode does not share scheduled prompts with another connection without approval");
        var saved = session.ToolServices;
        session.SaveToolServices(saved with { Search = ToolBinding.For(gemini) });
        await session.Automation.RunNowAsync(job);
        Verify(session.Automation.Runs.First().State == ReplyState.Complete &&
            requests.TakeLast(2).Select(x => x.Service).SequenceEqual(["claude", "main"]), "scheduled search keeps original helper");
        session.SetApprovalMode(OperationApprovalMode.FullAccess);
        before = requests.Count;
        session.SaveModel(claude with { BaseUrl = server + "/changed" }, false);
        await session.Automation.RunNowAsync(job);
        Verify(requests.Count == before && session.Automation.Runs.First().State == ReplyState.Failed, "stale route blocks before network");
        session.SaveModel(claude, false);
        session.SaveModel(main with { BaseUrl = server + "/other-primary" }, false);
        await session.Automation.RunNowAsync(job);
        Verify(requests.Count == before && session.Automation.Runs.First().State == ReplyState.Failed, "changed primary blocked before sharing");
        session.SaveModel(main, false);
        session.SaveToolServices(saved);
        window.Close();
        var again = Open(data);
        var restored = (WorkspaceSession)again.DataContext;
        Verify(restored.ToolServices == saved && restored.Automation.Jobs.Single().SearchService == saved.Search &&
            restored.Usage.PriceFor(main) != null, "bindings, jobs and rates persist");
        restored.Usage.SavePrice(main, null);
        Verify(restored.Usage.PriceFor(main) == null && restored.History.SelectMany(x => x.Messages).SelectMany(x => x.Usage)
            .Any(call => call.Cost == .000264m), "reset never reprices history");
        foreach (var path in new[] { "model-prices.json", "tool-services.json" })
            Verify(!File.ReadAllText(Path.Combine(data, path)).Contains("-test"), "no secrets in tool preferences");
        again.Close();
        Verify(ProviderPricing.RateFor(claude with { BaseUrl = "https://api.anthropic.com/v1" }, 100, DateTimeOffset.Now) == new TokenRate(3,.3m,15) &&
            ProviderPricing.RateFor(gemini with { BaseUrl = "https://generativelanguage.googleapis.com/v1beta" }, 100, DateTimeOffset.Now) == new TokenRate(.5m,.05m,3) &&
            ProviderPricing.RateFor(claude, 100, DateTimeOffset.Now) == null, "built-in prices restricted to official endpoints");
        Console.WriteLine("Shared tools, native providers, pricing, approval, cancellation and schedule checks passed.");

        static IEnumerable<DependencyObject> Descendants(DependencyObject parent)
        {
            for (var i = 0; i < System.Windows.Media.VisualTreeHelper.GetChildrenCount(parent); i++)
            {
                var child = System.Windows.Media.VisualTreeHelper.GetChild(parent, i);
                yield return child;
                foreach (var nested in Descendants(child)) yield return nested;
            }
        }
    }
}
