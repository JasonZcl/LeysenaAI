using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using DocumentFormat.OpenXml.Packaging;
using LeysenaAI;
using P = DocumentFormat.OpenXml.Presentation;

internal static partial class Checks
{
    private sealed class PresentationRequests : HttpMessageHandler
    {
        internal const string Prompt = "我是一个产品经理但是讲采购智能体，你帮我生成一个幻灯片";
        internal const string Slides = """
            # 采购智能体产品介绍
            从需求单到比价表，采购员把时间留给判断和谈判

            ## 采购流程中，智能体负责准备，采购员负责决策
            - **汇总采购申请**，提取物料、数量和交期，标出缺失的规格。
            - **对比供应商报价**，统一含税单价、运费与交付周期，关联原始报价单。
            - **提示异常**，将超预算、交期冲突或缺少资质的供应商交给采购员复核。
            - **提交审批**，由采购员确认推荐理由，按现有审批流程下单。

            ## 试点计划从一类高频物料开始
            - **确定试点团队**，选择规格清晰的办公耗材，由采购和财务共同验收。
            - **回放历史订单**，逐单核对比价结果，区分漏项、错误换算和报价过期。
            - **并行试用两周**，保留人工审批，记录每单处理时间和人工纠错次数。
            - **评估是否扩大试点**，比较耗时和差错率，复盘每一次异常放行。
            """;
        internal const string Report = "# 采购分析\n\n普通工作文档";
        internal List<string> Instructions { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Verify(request.Method == HttpMethod.Post &&
                request.RequestUri?.AbsoluteUri == "https://slides.example/v1/chat/completions" &&
                request.Headers.Authorization?.Parameter == "slides-fixture", "slides use the selected chat connection");
            using var json = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(token));
            var messages = json.RootElement.GetProperty("messages");
            Instructions.Add(messages[0].GetProperty("content").GetString()!);
            var input = messages[messages.GetArrayLength() - 1].GetProperty("content").GetString()!;
            var content = input.Contains(Prompt, StringComparison.Ordinal) ? Slides : Report;
            var body = JsonSerializer.Serialize(new { choices = new[] { new { message = new { content } } } });
            return new(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
        }
    }

    private static async Task PresentationFlowChecks(string root)
    {
        var folder = Path.Combine(root, "presentation-flow");
        var handler = new PresentationRequests();
        var originals = new Dictionary<Guid, byte[]>();
        using (var session = new WorkspaceSession(new WorkspaceStore(folder, handler)))
        {
            session.SaveModel(new ModelSettings { Provider = ModelProvider.Compatible, PresetId = "custom",
                BaseUrl = "https://slides.example/v1", Model = "writer", ApiKey = "slides-fixture" }, true);
            foreach (var mode in new WorkflowKind?[] { null, WorkflowKind.Document })
            {
                session.NewConversation();
                session.UseWorkflow(mode);
                session.Current.Draft = PresentationRequests.Prompt;
                await session.SendAsync();
                var reply = session.Current.Messages.Last();
                Verify(reply is { State: ReplyState.Complete, Workflow: WorkflowKind.Presentation, Artifact.SlideCount: 3 } &&
                    reply.Artifact.FileName.EndsWith(".pptx", StringComparison.OrdinalIgnoreCase),
                    $"a slide request in {mode?.ToString() ?? "chat"} creates a local PowerPoint artifact");
                var artifact = reply.Artifact!;
                Verify(reply.Steps.Count > 0 && reply.Steps.All(step => step.State == StepState.Complete) &&
                    (reply.Steps[^1].Label.Contains("幻灯片") || reply.Steps[^1].Label.Contains("PPT", StringComparison.OrdinalIgnoreCase) ||
                        reply.Steps[^1].Label.Contains("PowerPoint", StringComparison.OrdinalIgnoreCase)) &&
                    !reply.Steps[^1].Label.Contains("Markdown"), "slide progress describes the actual file saved");
                Verify(handler.Instructions[^1].Contains("##") &&
                    handler.Instructions[^1].Contains("幻灯片"), "the model receives slide-specific layout instructions");
                var original = Path.Combine(folder, "Artifacts", $"{artifact.Id:N}.pptx");
                originals.Add(artifact.Id, await File.ReadAllBytesAsync(original));
                VerifyDeck(originals[artifact.Id], "确定试点团队");
            }

            session.NewConversation();
            session.UseWorkflow(WorkflowKind.Document);
            session.Current.Draft = "请生成一份采购分析报告。";
            await session.SendAsync();
            var report = session.Current.Messages.Last();
            Verify(report is { State: ReplyState.Complete, Workflow: WorkflowKind.Document, Artifact: not null } &&
                report.Artifact.FileName.EndsWith(".md") &&
                await File.ReadAllTextAsync(Path.Combine(folder, "Artifacts", $"{report.Artifact.Id:N}.md")) == PresentationRequests.Report,
                "ordinary document requests still produce Markdown");
        }

        var offline = new PresentationRequests();
        using var reopened = new WorkspaceSession(new WorkspaceStore(folder, offline));
        var decks = reopened.BrowseArtifacts().Where(item => item.Kind == ArtifactKind.Presentation).ToArray();
        Verify(decks.Length == 2 && decks.All(item => item.Entry.Reply.Artifact is { SlideCount: 3 } artifact &&
            originals.ContainsKey(artifact.Id) && item.Name.Contains("采购智能体") && item.Extension == ".pptx" && item.Remote == null),
            "locally generated decks retain their source, format and meaningful title after restart");
        var deck = decks.First();
        var source = await reopened.ReadArtifactTextAsync(deck, 1, default);
        reopened.Catalog.SaveRevision(deck.Id, source.Replace("确定试点团队", "增加试点团队"));
        var edited = reopened.BrowseArtifacts().Single(item => item.Id == deck.Id);
        var v1 = await ArtifactExport.BytesAsync(reopened, edited, 1, ".pptx", default);
        Verify(v1.SequenceEqual(originals[deck.Entry.Reply.Artifact!.Id]), "exporting V1 returns the exact saved presentation");
        VerifyDeck(await ArtifactExport.BytesAsync(reopened, edited, 2, ".pptx", default), "增加试点团队");
        var missing = decks.Last();
        File.Delete(reopened.OfficePath(missing.Entry.Reply.Artifact!));
        VerifyDeck(await ArtifactExport.BytesAsync(reopened, missing, 1, ".pptx", default), "确定试点团队");
        var fromChat = Path.Combine(folder, "从旧对话导出.pptx");
        await WorkspaceStore.ExportAsync(fromChat, PresentationRequests.Slides);
        VerifyDeck(await File.ReadAllBytesAsync(fromChat), "确定试点团队");
        using var stopped = new CancellationTokenSource();
        stopped.Cancel();
        try
        {
            await WorkspaceStore.ExportAsync(fromChat, PresentationRequests.Report, stopped.Token);
            throw new InvalidOperationException("A canceled slide export was allowed to overwrite a presentation.");
        }
        catch (OperationCanceledException) when (stopped.IsCancellationRequested) { }
        VerifyDeck(await File.ReadAllBytesAsync(fromChat), "确定试点团队");
        Verify(handler.Instructions.Count == 3 && offline.Instructions.Count == 0,
            "one request per message, no extra model calls to reopen or export slides");
        await PresentationCardChecks(root);
        Console.WriteLine("Verified local PowerPoint creation from chat and document mode, persisted slide files, version exports and legacy chat conversion.");

        static void VerifyDeck(byte[] data, string lastPoint)
        {
            using var file = new MemoryStream(data, writable: false);
            using var package = PresentationDocument.Open(file, false);
            var part = package.PresentationPart!;
            var slides = part.Presentation!.SlideIdList!.Elements<P.SlideId>()
                .Select(id => ((SlidePart)part.GetPartById(id.RelationshipId!.Value!)).Slide!.InnerText).ToArray();
            Verify(slides.Length == 3 && slides[0].Contains("采购智能体产品介绍") &&
                slides[1].Contains("采购流程") && slides[1].Contains("对比供应商报价") &&
                slides[2].Contains("试点计划") && slides[2].Contains(lastPoint),
                "PowerPoint contains an editable cover and both content slides in presentation order");
        }
    }

    private static async Task PresentationCardChecks(string root)
    {
        var store = new WorkspaceStore(Path.Combine(root, "presentation-chat"), new PresentationRequests());
        var window = new MainWindow(store) { ShowActivated = false, ShowInTaskbar = false, Left = -12000, Top = -12000,
            WindowStartupLocation = WindowStartupLocation.Manual, Width = 1040, Height = 720 };
        try
        {
            window.Show();
            var session = (WorkspaceSession)window.DataContext;
            session.SaveModel(new ModelSettings { Provider = ModelProvider.Compatible, PresetId = "custom",
                BaseUrl = "https://slides.example/v1", Model = "writer", ApiKey = "slides-fixture" }, true);
            session.NewConversation();
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            window.DraftBox.Text = PresentationRequests.Prompt;
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            var send = window.ComposerToolbar.Children.OfType<Button>().Single(b => b.ToolTip as string == session.SendLabel);
            Verify(send.IsEnabled, "chat send is enabled for the example slide request");
            send.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(8));
            while (!session.IsIdle) await Task.Delay(10, deadline.Token);
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            window.UpdateLayout();
            var controls = Children(window.MessageList).OfType<Button>().Where(button => button.IsVisible).ToArray();
            Verify(controls.Count(b => b.Content as string == "打开 PPT") == 1 &&
                controls.Count(b => b.Content as string == "导出") == 1 &&
                controls.Count(b => b.Content as string == "存入资料库") == 1,
                "the chat includes one PowerPoint file card with open and export actions");
            if (Environment.GetEnvironmentVariable("LEYSENAAI_TASK_PREVIEW") is { } output)
            {
                var bitmap = new RenderTargetBitmap((int)window.ActualWidth, (int)window.ActualHeight, 96, 96, PixelFormats.Pbgra32);
                bitmap.Render(window);
                var encoder = new PngBitmapEncoder();
                encoder.Frames.Add(BitmapFrame.Create(bitmap));
                using var file = File.Create(Path.Combine(output, "presentation-chat.png"));
                encoder.Save(file);
            }
            controls.Single(b => b.Content as string == "预览幻灯片").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            var shelf = window.ArtifactShelf;
            await WaitForPreview(shelf);
            Verify(session.ShowArtifacts && shelf.Items.SelectedItem is ArtifactItem { LocalPresentation: true } &&
                shelf.FilePreview.Content is SlideViewer { Page.Source: DrawingImage } && !shelf.PreviewScroll.IsVisible,
                "chat opens the rendered deck in the shelf");
            if (Environment.GetEnvironmentVariable("LEYSENAAI_TASK_PREVIEW") is { } dir)
                Capture((FrameworkElement)window.Content, Path.Combine(dir, "shelf-pptx.png"));
            var deck = (SlideViewer)shelf.FilePreview.Content;
            deck.Next.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            var second = deck.Page.Source;
            shelf.Expand.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            await WaitForPreview(shelf);
            Verify(!shelf.ListPane.IsVisible && deck.Previous.IsEnabled && ReferenceEquals(second, deck.Page.Source),
                "enlarging the active slide retains the current page");
            if (Environment.GetEnvironmentVariable("LEYSENAAI_TASK_PREVIEW") is { } folder)
                Capture((FrameworkElement)window.Content, Path.Combine(folder, "shelf-expanded.png"));
        }
        finally { window.Close(); }

        static IEnumerable<DependencyObject> Children(DependencyObject parent)
        {
            for (var i = 0; i < VisualTreeHelper.GetChildrenCount(parent); i++)
            {
                var child = VisualTreeHelper.GetChild(parent, i);
                yield return child;
                foreach (var nested in Children(child)) yield return nested;
            }
        }
    }
}
