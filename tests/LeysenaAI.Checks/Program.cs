using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using LeysenaAI;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

internal static partial class Checks
{
    private static readonly ModelSettings Official = new()
    {
        Provider = ModelProvider.OpenAI, Model = "gpt-6.2-sol", PresetId = "openai", ApiKey = "fake-key"
    };

    [STAThread]
    public static int Main(string[] args)
    {
        if (args is ["--public-catalogs"]) return PublicCatalogChecks().GetAwaiter().GetResult();
        if (args is ["--local-codex-quota"]) return LocalQuotaCheck().GetAwaiter().GetResult();
        var root = Directory.CreateTempSubdirectory("LeysenaAI-checks-").FullName;
        var startup = Path.Combine(root, "no-default-workspace");
        Environment.SetEnvironmentVariable("LEYSENAAI_DATA_DIR", startup);
        foreach (var preset in ModelPresets.All)
            if (preset.EnvironmentKey is { } variable)
                Environment.SetEnvironmentVariable(variable, null);
        Environment.SetEnvironmentVariable("HUNYUAN_API_KEY", null);
        var app = new App { OpenWorkspaceOnStartup = false, ShutdownMode = ShutdownMode.OnExplicitShutdown };
        app.InitializeComponent();
        Console.WriteLine(root);
        PresentationTraceSources.DataBindingSource.Listeners.Add(new TextWriterTraceListener(Console.Error));
        PresentationTraceSources.DataBindingSource.Switch.Level = SourceLevels.Warning;
        var exit = 1;
        Dispatcher.CurrentDispatcher.InvokeAsync(async () =>
        {
            try
            {
                Verify(!Directory.Exists(startup) && app.Windows.Count == 0, "no production window during test startup");
                if (args is ["--web-quota-view"])
                {
                    await WebsiteQuotaViewCheck(root);
                    exit = 0;
                    return;
                }
                if (args is ["--artifact-previews"])
                {
                    await ArtifactViewerChecks(root);
                    exit = 0;
                    return;
                }
                if (args is ["--schedule-editor"])
                {
                    await ScheduleEditorChecks(root);
                    exit = 0;
                    return;
                }
                PlanQuotaParsingChecks();
                ApiLimitChecks();
                await ProviderBalanceChecks(root);
                await CustomBalanceChecks(root);
                UsageTrendChecks(root);
                await UsageScopeChecks(root);
                await LegacyUsageChecks(root);
                ScheduleRemovalRequestChecks();
                ScheduleStatusChecks(root);
                await ScheduleEditorChecks(root);
                await ModelCatalogChecks();
                await ModelCatalogUiChecks(root);
                await ChatScheduleRemovalChecks(root);
                await ChatQuotaChecks(root);
                await QuotaResetChecks();
                PlanResponseQuotaChecks();
                WebsiteQuotaParserChecks();
                WebsiteQuotaSourceChecks(root);
                await PlanQuotaChecks();
                await ProxyChecks(app, root);
                await ReliabilityChecks(root);
                await TaskPauseChecks(root);
                await TaskCenterChecks(root);
                await ArtifactCatalogChecks(root);
                ArtifactCodeChecks(root);
                ArtifactFormatChecks(root);
                WordFormatChecks();
                SpreadsheetFormatChecks();
                PdfFormatChecks();
                OfficeIntentChecks();
                PresentationIntentChecks();
                await ArtifactViewerChecks(root);
                await ArtifactFlowChecks(root);
                await MeterChecks();
                await BillingChecks(app, root);
                await ChatGptChecks(app, root);
                await WorkspaceChecks(app, root);
                await SharedToolChecks(app, root);
                await ProviderChecks(root);
                Verify(!Directory.Exists(startup), "checks use only explicitly opened fixture workspaces");
                Console.WriteLine("All offline API and workspace checks passed.");
                exit = 0;
            }
            catch (Exception e) { Console.Error.WriteLine(e); }
            finally { app.Shutdown(exit); }
        });
        app.Run();
        return exit;
    }

    private static void Verify(bool value, string name)
    {
        if (!value) throw new InvalidOperationException(name);
    }

    private static async Task MeterChecks()
    {
        async Task<ApiUsage> Parse(ModelProvider provider, params string[] events)
        {
            var results = new List<ApiUsage>();
            var exchange = new ModelExchange(Official with { Provider = provider }, "测试", results.Add);
            var payload = string.Join("", events.Select(s => $"data: {s}\n\n"));
            using var stream = new MemoryStream(Encoding.UTF8.GetBytes(payload));
            var text = await ModelStream.ReadAsync(stream, provider, false, _ => { }, default, "", exchange);
            exchange.Finish();
            exchange.Finish();
            Verify(text == "ok" && results.Count == 1, "one result per invocation");
            return results.Single();
        }

        var cost = await Parse(ModelProvider.OpenAI,
            """{"type":"response.output_item.done","item":{"id":"ws_1","type":"web_search_call"}}""",
            """{"type":"response.output_text.delta","delta":"ok"}""",
            """{"type":"response.completed","response":{"service_tier":"priority","usage":{"input_tokens":1000,"output_tokens":200,"input_tokens_details":{"cached_tokens":500}},"output":[{"type":"web_search_call","id":"ws_1"},{"type":"code_interpreter_call","container_id":"cntr_1","status":"completed"}]}}""");
        Verify(cost.Total == 1200 && cost.Searches == 1 && cost.Containers == 1 && cost.Cost == .0461m, "cached and priority rate, deduplicated tool cost");
        using var writes = JsonDocument.Parse("""{"input_tokens_details":{"cache_write_tokens":7000,"cache_write_tokens_details":{"ttl_30m_tokens":3000,"ttl_12h_tokens":4000}}}""");
        Verify(ApiPricing.Estimate("gpt-6.1-terra", null, 12000, 4000, 0, 0, 0, writes.RootElement) == .01495m, "cache write pricing");
        var unreported = await Parse(ModelProvider.Compatible, """{"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}""");
        Verify(!unreported.Reported && unreported.Cost == null, "no invented usage");
        var terminal = await Parse(ModelProvider.OpenAI,
            """{"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}],"usage":{"input_tokens":8,"output_tokens":2}}}""");
        Verify(terminal.Total == 10, "terminal-only response event");
        var compatible = await Parse(ModelProvider.Compatible,
            """{"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}""",
            """{"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":2}}""", "[DONE]");
        Verify(compatible.Total == 10 && compatible.Cost == .000036m, "usage-only final chat chunk");
        var claude = await Parse(ModelProvider.Claude,
            """{"type":"message_start","message":{"usage":{"input_tokens":5,"cache_read_input_tokens":40}}}""",
            """{"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}""",
            """{"type":"message_delta","usage":{"output_tokens":8}}""", """{"type":"message_stop"}""");
        Verify(claude.Total == 53 && claude.Cost == null, "Claude usage");
        var gemini = await Parse(ModelProvider.Gemini,
            """{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"ok"}]}}],"usageMetadata":{"promptTokenCount":12,"totalTokenCount":40}}""");
        Verify(gemini.Total == 40 && gemini.Output == 28 && gemini.Cost == null, "Gemini total including reasoning");
        using var session = JsonDocument.Parse(RealtimeVoice.SessionUpdate());
        Verify(session.RootElement.GetProperty("session").GetProperty("audio").GetProperty("input").GetProperty("format")
            .GetProperty("rate").GetInt32() == 24000, "Realtime PCM format");
        using var audio = JsonDocument.Parse("""{"input_token_details":{"audio_tokens":200},"output_token_details":{"audio_tokens":100}}""");
        Verify(ApiPricing.Estimate(RealtimeVoice.Model, null, 210, 0, 100, 0, 0, audio.RootElement) == .004006m, "voice modality rates");
        Verify(!(Official with { BaseUrl = "https://api.openai.com.example.org/v1" }).IsOfficialOpenAI, "gateway isolation");
        Verify(!WebCitation.TryUri("file:///C:/x", out _), "reject local links");
    }

    private sealed class TestDevices : IVoiceDevices
    {
        public int BufferedBytes => 0;
        public byte[] Playback { get; private set; } = [];
        public void Start(Action<byte[], int> onSamples, Action<Exception> onError) => onSamples([1, 2, 3, 4], 4);
        public void Play(byte[] chunk) => Playback = chunk;
        public void Dispose() { }
    }

    private static async Task VoiceChecks(string address)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token);
        using var socket = new ClientWebSocket();
        await socket.ConnectAsync(new Uri(address.Replace("http://", "ws://") + "/realtime"), deadline.Token);
        using var devices = new TestDevices();
        string caption = "";
        var usage = new List<ApiUsage>();
        try
        {
            await new RealtimeVoice().ConverseAsync(socket, devices, Official with { Model = RealtimeVoice.Model },
                _ => { }, text => caption = text, call => { usage.Add(call); stop.Cancel(); }, stop);
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        Verify(caption == "你好" && devices.Playback.SequenceEqual(new byte[] { 5, 6 }) && usage.Single().Total == 300, "Realtime duplex, transcript and usage");
    }

    private static async Task MockVoice(HttpContext context)
    {
        using var socket = await context.WebSockets.AcceptWebSocketAsync();
        var ct = context.RequestAborted;
        async Task Send(string value) => await socket.SendAsync(Encoding.UTF8.GetBytes(value).AsMemory(), WebSocketMessageType.Text, true, ct);
        async Task<JsonElement> Read()
        {
            var bytes = new byte[4096];
            var frame = await socket.ReceiveAsync(bytes.AsMemory(), ct);
            return JsonSerializer.Deserialize<JsonElement>(bytes.AsSpan(0, frame.Count));
        }
        await Send("""{"type":"session.created"}""");
        Verify((await Read()).GetProperty("type").GetString() == "session.update", "voice handshake");
        await Send("""{"type":"session.updated"}""");
        var packet = await Read();
        Verify(packet.GetProperty("type").GetString() == "input_audio_buffer.append" &&
            packet.GetProperty("audio").GetBytesFromBase64().SequenceEqual(new byte[] { 1, 2, 3, 4 }), "PCM frames");
        await Send("""{"type":"response.created"}""");
        await Send("""{"type":"response.output_audio.delta","delta":"BQY="}""");
        await Send("""{"type":"response.output_audio_transcript.delta","delta":"你好"}""");
        await Send("""{"type":"response.done","response":{"status":"completed","usage":{"input_tokens":200,"output_tokens":100,"input_token_details":{"audio_tokens":200},"output_token_details":{"audio_tokens":100}}}}""");
        try { await Task.Delay(1000, ct); } catch (OperationCanceledException) { }
    }

    private static MainWindow Open(string data)
    {
        var window = new MainWindow(new WorkspaceStore(data))
        {
            ShowActivated = false, ShowInTaskbar = false, WindowStartupLocation = WindowStartupLocation.Manual,
            Left = -12000, Top = -12000, Width = 1080, Height = 770
        };
        window.Show();
        window.UpdateLayout();
        return window;
    }

    private static void Capture(FrameworkElement element, string path)
    {
        element.UpdateLayout();
        var bitmap = new RenderTargetBitmap((int)element.ActualWidth, (int)element.ActualHeight, 96, 96, PixelFormats.Pbgra32);
        bitmap.Render(element);
        var png = new PngBitmapEncoder();
        png.Frames.Add(BitmapFrame.Create(bitmap));
        using var file = File.Create(path);
        png.Save(file);
    }

    private static void CheckSettingsMenu(MainWindow window, string root, Appearance appearance)
    {
        var session = (WorkspaceSession)window.DataContext;
        var settings = window.SettingsButton;
        var footer = (Panel)settings.Parent;
        Verify(footer.Children.OfType<Button>().Where(b => b.IsVisible).SequenceEqual([window.AppearanceButton, settings]),
            "only appearance and settings remain in the sidebar footer");
        settings.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        var menu = settings.ContextMenu;
        menu.UpdateLayout();
        var items = menu.Items.OfType<MenuItem>().ToArray();
        Verify(menu.IsOpen && menu.PlacementTarget == settings && items.All(i => i.IsVisible && i.IsEnabled) &&
            items.Select(i => i.Header).SequenceEqual(["用量与预算", "网络代理", "模型中心"]), "settings destinations");
        Verify(AutomationProperties.GetHelpText(items[0]) == session.Usage.CurrentCost &&
            AutomationProperties.GetHelpText(items[1]) == session.ProxyLabel &&
            AutomationProperties.GetHelpText(items[2]) == $"{session.ConfiguredModels.Count} 个连接", "settings summary");
        Capture(menu, Path.Combine(root, $"settings-{appearance}.png"));
        menu.IsOpen = false;
        if (appearance == Appearance.Standard)
        {
            CheckDialog<ProxySettingsWindow>(items[1]);
            CheckDialog<ModelSettingsWindow>(items[2]);
            items[0].RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
            Verify(session.ShowUsage, "settings opens usage and budget");
        }

        void CheckDialog<T>(MenuItem item) where T : Window
        {
            // ShowDialog runs its own dispatcher loop until the owned window closes.
            var check = window.Dispatcher.InvokeAsync(() =>
            {
                var dialog = window.OwnedWindows.OfType<Window>().FirstOrDefault(w => w.IsVisible);
                dialog?.Close();
                return dialog is T;
            });
            item.RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
            Verify(check.Task.IsCompletedSuccessfully && check.Result, $"settings opens {typeof(T).Name}");
        }
    }

    private static async Task WorkspaceChecks(App app, string root)
    {
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        await using var mock = builder.Build();
        mock.UseWebSockets();
        mock.MapGet("/realtime", MockVoice);
        var deliveryRequests = new ConcurrentQueue<string>();
        mock.MapPost("/v1/chat/completions", async context =>
        {
            using var body = await JsonDocument.ParseAsync(context.Request.Body);
            deliveryRequests.Enqueue(body.RootElement.GetRawText());
            var enabled = body.RootElement.TryGetProperty("stream_options", out var options) && options.GetProperty("include_usage").GetBoolean();
            context.Response.ContentType = "text/event-stream";
            await context.Response.WriteAsync("data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\n");
            if (enabled)
                await context.Response.WriteAsync("data: {\"choices\":[],\"usage\":{\"prompt_tokens\":37,\"completion_tokens\":3}}\n\n");
            await context.Response.WriteAsync("data: [DONE]\n\n");
        });
        var calls = new ConcurrentQueue<string>();
        mock.MapPost("/v1/responses", async context =>
        {
            using var json = await JsonDocument.ParseAsync(context.Request.Body);
            var body = json.RootElement;
            var mode = body.TryGetProperty("tools", out var tools)
                ? tools.GetArrayLength() == 2 ? "auto" : tools[0].GetProperty("type").GetString()! : "plain";
            calls.Enqueue(mode);
            if (mode != "plain")
                Verify(body.GetProperty("tool_choice").GetString() == (mode == "auto" ? "auto" : "required"), "tool choice");
            var items = new List<object>();
            var annotations = new List<object>();
            if (mode is "web_search" or "auto")
            {
                items.Add(new { type = "web_search_call", id = "ws_1", status = "completed" });
                annotations.Add(new { type = "url_citation", title = "OpenAI · 开发者文档", url = "https://developers.openai.com/api/docs/" });
                annotations.Add(new { type = "url_citation", title = "unsafe", url = "file:///C:/x" });
            }
            if (mode is "code_interpreter" or "auto")
            {
                items.Add(new { type = "code_interpreter_call", id = "ci_1", container_id = "cntr_1", status = "completed" });
                annotations.Add(new { type = "container_file_citation", filename = "分析结果.csv", container_id = "cntr_1", file_id = "cfile_1" });
            }
            items.Add(new { type = "message", content = new[] { new { type = "output_text", text = "已完成本轮分析。", annotations } } });
            await context.Response.WriteAsJsonAsync(new { status = "completed", output = items, usage = new { input_tokens = 123, output_tokens = 45 } });
        });
        mock.MapGet("/v1/containers/cntr_1/files/cfile_1/content", () => Results.Text("test,1"));
        mock.MapPost("/v1/images/{action}", async context =>
        {
            var edit = context.Request.HasFormContentType;
            if (edit)
            {
                var form = await context.Request.ReadFormAsync();
                Verify(form.Files["image[]"]?.Length > 0 && form["prompt"] == "修改配色", "image edit form");
            }
            else
            {
                using var body = await JsonDocument.ParseAsync(context.Request.Body);
                Verify(body.RootElement.GetProperty("model").GetString() == ChatTools.ImageModel, "image model");
            }
            calls.Enqueue(edit ? "edit" : "image");
            var logo = await File.ReadAllBytesAsync(Path.Combine(Environment.CurrentDirectory, "LeysenaAI", "Assets", "LeysenaAI.png"));
            await context.Response.WriteAsJsonAsync(new { data = new[] { new { b64_json = logo } },
                usage = new { input_tokens = 20, output_tokens = 200, input_tokens_details = new { image_tokens = 0, text_tokens = 20 } } });
        });
        await mock.StartAsync();
        await VoiceChecks(mock.Urls.Single());
        var profile = Official with { BaseUrl = mock.Urls.Single() + "/v1", PresetId = "custom" };
        var compatible = profile with { Id = Guid.NewGuid(), Provider = ModelProvider.Compatible };
        await ProjectSidebarChecks(root, compatible);
        deliveryRequests.Clear();
        await ScheduleDeliveryChecks(root, compatible, deliveryRequests);
        var window = Open(root);
        var session = (WorkspaceSession)window.DataContext;
        foreach (var enabled in new[] { false, true })
        {
            session.SaveModel(compatible with { RequestStreamUsage = enabled }, true);
            session.Current.Draft = "网关用量测试";
            await session.SendAsync();
            var meter = session.Current.Messages.Last().Usage.Single();
            Verify(meter.Reported == enabled && meter.Total == (enabled ? 40 : 0) && meter.Cost == null, "gateway usage opt-in");
        }
        session.NewConversation();
        session.SaveModel(profile, true);
        window.ToolsButton.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Verify(window.ComposerChoices.Items.Count == 5 && window.ComposerCommandPopup.IsOpen, "tools discoverable");
        await Task.Delay(150);
        Capture(window.ComposerCommandPopup.Child as FrameworkElement ?? throw new Exception("tool popup"), Path.Combine(root, "tools.png"));
        window.ComposerCommandPopup.IsOpen = false;
        async Task<ChatMessage> Send(ChatTool tool, string text)
        {
            session.SelectTool(tool);
            session.Current.Draft = text;
            await session.SendAsync();
            var result = session.Current.Messages.Last();
            Verify(result.State == ReplyState.Complete, text + ": " + result.Notice);
            Verify(session.Current.DraftTool == ChatTool.None, "one-turn tool");
            return result;
        }

        session.SetApprovalMode(OperationApprovalMode.Ask);
        session.SelectTool(ChatTool.Search);
        session.Current.Draft = "搜索近期公告";
        var pending = session.SendAsync();
        for (var i = 0; i < 100 && session.Current.Messages.Last().PendingApproval == null; i++) await Task.Delay(10);
        session.Current.Messages.Last().PendingApproval!.Decide(false);
        await pending;
        Verify(calls.IsEmpty && session.Current.Messages.Last().State == ReplyState.Canceled, "approval before request");
        session.SetApprovalMode(OperationApprovalMode.Automatic);
        var search = await Send(ChatTool.Search, "查阅官方文档");
        Verify(search.Sources.Count == 1 && search.Usage.Single() is { Cost: null, Total: 168, Searches: 1 }, "search citations and nonofficial cost");
        session.SelectTool(ChatTool.Search);
        session.Current.Draft = "不要联网，按本地资料总结";
        await session.SendAsync();
        Verify(calls.Count == 1 && session.HasTool && session.Current.Draft.Length > 0, "no browsing honored without losing draft");
        var auto = await Send(ChatTool.Auto, "检索并整理统计结果");
        Verify(auto.Sources.Count == 1 && auto.Downloads.Count == 1, "auto can use both tools");
        var file = auto.Downloads.Single();
        Verify(Encoding.UTF8.GetString(await session.Client.DownloadSandboxFileAsync(profile, file, default)) == "test,1", "sandbox download");
        var plain = await Send(ChatTool.None, "继续");
        Verify(plain.Downloads.Count == 0 && plain.Sources.Count == 0 && calls.Last() == "plain", "tools are opt-in");
        await Send(ChatTool.Analyze, "计算平均值");
        window.UpdateLayout();
        window.ConversationScroll.ScrollToEnd();
        await Task.Delay(150);
        Capture((FrameworkElement)window.Content, Path.Combine(root, "chat.png"));
        session.NewConversation();
        var generated = await Send(ChatTool.Image, "创作图标");
        Verify(generated.HasPicture && File.Exists(generated.PicturePath), "auto-save generated image");
        var loaded = await ClipboardImage.FromFileAsync(generated.PicturePath!);
        Verify(loaded.IsValid, "PNG re-import");
        await session.AttachAsync([generated.PicturePath!]);
        Verify(session.HasImages, "load generated file");
        await Send(ChatTool.Image, "修改配色");
        Verify(calls.Last() == "edit", "edit endpoint");
        var pictureId = session.Current.Id;
        session.NewConversation();
        session.SelectTool(ChatTool.Search);
        session.Current.Draft = "每隔30分钟生成库存简报";
        Verify(session.TryScheduleFromChat(), "schedule from search");
        var job = session.Automation.Jobs.Single();
        Verify(job.WebSearch, "schedule preserves search mode");
        session.SetApprovalMode(OperationApprovalMode.Ask);
        var before = calls.Count;
        await session.Automation.TickAsync(job.NextRunAt!.Value.AddSeconds(1));
        Verify(calls.Count == before && session.Automation.Runs.First().State == ReplyState.Skipped, "no unattended approval");
        await session.Automation.RunNowAsync(job);
        Verify(calls.Count == before + 1 && calls.Last() == "web_search" && session.Automation.Runs.First().State == ReplyState.Complete, "manual search run");
        session.Usage.BudgetText = "10";
        session.Usage.SaveBudget();
        session.Usage.Record(new ApiUsage(DateTimeOffset.Now, "OpenAI", "gpt-6.2-sol", "聊天", 1200000, 560000, 0, true, true, 8.5m));
        Verify(session.Usage.HasAlert && session.Usage.BudgetPercent == 85, "80% alert");
        session.Usage.Record(new ApiUsage(DateTimeOffset.Now, "OpenAI", "gpt-6-luna", "聊天", 2000000, 1200000, 0, true, true, 2m));
        Verify(session.Usage.BudgetPercent == 100 && session.Usage.BudgetLabel.Contains("已超出 $0.50"), "100% alert and budget overage");
        app.ApplyAppearance(Appearance.Standard);
        CheckSettingsMenu(window, root, Appearance.Standard);
        await Task.Delay(200);
        Capture((FrameworkElement)window.Content, Path.Combine(root, "usage.png"));
        window.AppearanceButton.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        var appearanceMenu = window.AppearanceButton.ContextMenu;
        Verify(appearanceMenu.IsOpen, "appearance opens directly from the sidebar");
        appearanceMenu.Items.OfType<MenuItem>().Single(i => i.Tag is Appearance.Dark)
            .RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
        Verify(!appearanceMenu.IsOpen && session.Appearance == Appearance.Dark && window.AppearanceLabel.Text == "深色",
            "changing appearance updates the sidebar label");
        await Task.Delay(100);
        CheckSettingsMenu(window, root, Appearance.Dark);
        Capture((FrameworkElement)window.Content, Path.Combine(root, "usage-dark.png"));
        session.Usage.MoveMonth(-1);
        Verify(session.Usage.Empty && session.Usage.CanAdvance, "previous month");
        session.Usage.MoveMonth(1);
        Verify(session.Usage.CurrentCost == "$10.50", "restore current month");
        window.Close();
        var second = Open(root);
        session = (WorkspaceSession)second.DataContext;
        Verify(session.Usage.HasAlert && session.Usage.CurrentCost == "$10.50", "budget and ledger persistence");
        var images = session.History.Single(c => c.Id == pictureId);
        Verify(images.Messages.Count(m => m.HasPicture) == 2 && images.Messages.Last().Usage.Single().Output == 200, "reopen images and usage");
        session.OpenConversation(images);
        second.Width = 980;
        second.Height = 680;
        second.ConversationScroll.ScrollToEnd();
        await Task.Delay(150);
        Capture((FrameworkElement)second.Content, Path.Combine(root, "image.png"));
        session.NewConversation();
        session.SaveModel(Official, true);
        var settings = new ModelSettingsWindow(session) { ShowActivated = false, ShowInTaskbar = false,
            WindowStartupLocation = WindowStartupLocation.Manual, Left = -12000, Top = -12000 };
        settings.Show();
        settings.UpdateLayout();
        Verify(settings.OpenAiLinks.IsVisible, "official links on official endpoint");
        Capture((FrameworkElement)settings.Content, Path.Combine(root, "model.png"));
        settings.AddressBox.Text = profile.BaseUrl;
        Verify(!settings.OpenAiLinks.IsVisible && settings.CreditHint.Text.Contains("第三方"), "gateway warning");
        settings.Close();
        second.VoiceButton.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Verify(second.VoicePanel.IsVisible && session.IsIdle && second.VoiceStatus.Text.Contains("未开启"), "mic off until started");
        Capture((FrameworkElement)second.Content, Path.Combine(root, "voice.png"));
        session.OpenUsage();
        Verify(!second.VoicePanel.IsVisible, "voice closes on navigation");
        second.Close();
        Verify(!File.ReadAllText(Directory.GetFiles(root, "usage-*.jsonl").Single()).Contains("fake-key"), "no secrets in usage");
    }
}
