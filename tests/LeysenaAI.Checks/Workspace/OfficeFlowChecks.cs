using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using LeysenaAI;

internal static partial class Checks
{
    private const string OfficeTable = """
        | 物料编号 | 名称 | 数量 | 单价（元） | 折扣率 |
        | --- | --- | ---: | ---: | ---: |
        | 0012 | 文件夹 | 20 | 3.50 | 12.5% |
        | 0013 | 记事本 | 15 | 6.00 | 5% |
        """;

    private const string OfficeReport = """
        # 办公耗材采购计划

        ## 采购范围
        本次采购包含文件夹和记事本。下单前请复核数量、报价和折扣率。

        ## 报价明细
        """ + "\n\n" + OfficeTable + """


        ## 采购前检查

        - 确认库存和领用需求，避免重复采购。
        - 按相同税率核对报价，再提交审批。
        """;

    private sealed class OfficeRequests : HttpMessageHandler
    {
        public int Calls { get; private set; }
        public string Body { get; set; } = "";
        public string Instructions { get; private set; } = "";
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Verify(request.Method == HttpMethod.Post && request.RequestUri?.AbsoluteUri == "https://office.example/v1/chat/completions",
                "office generation uses the chosen provider only");
            using var json = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(token));
            Instructions = json.RootElement.GetProperty("messages")[0].GetProperty("content").GetString()!;
            Calls++;
            return new(HttpStatusCode.OK)
            {
                Content = new StringContent(JsonSerializer.Serialize(new { choices = new[] { new { message = new { content = Body } } } }),
                    Encoding.UTF8, "application/json")
            };
        }
    }

    private static async Task OfficeFlowChecks(string root)
    {
        var folder = Path.Combine(root, "office-workflows");
        var handler = new OfficeRequests();
        var cases = new[]
        {
            (WorkflowKind.Excel, "帮我生成 Excel 采购明细", ".xlsx", "打开 Excel", "# 办公耗材采购明细\n\n" + OfficeTable),
            (WorkflowKind.Word, "帮我把采购清单整理成 Word 文档", ".docx", "打开 Word", OfficeReport),
            (WorkflowKind.Pdf, "请导出一份采购计划 PDF", ".pdf", "打开 PDF", OfficeReport),
            (WorkflowKind.Csv, "请生成 CSV 采购明细", ".csv", "打开 CSV", "物料编号,名称,数量,单价\n0012,文件夹,20,3.50\n0013,记事本,15,6.00")
        };
        var window = new MainWindow(new WorkspaceStore(folder, handler)) { ShowActivated = false, ShowInTaskbar = false,
            WindowStartupLocation = WindowStartupLocation.Manual, Left = -12000, Top = -12000, Width = 1000, Height = 710 };
        try
        {
            window.Show();
            var session = (WorkspaceSession)window.DataContext;
            session.SaveModel(new ModelSettings { Provider = ModelProvider.Compatible, PresetId = "custom",
                BaseUrl = "https://office.example/v1", Model = "writer", ApiKey = "office-fixture" }, true);
            foreach (var (kind, prompt, ext, open, response) in cases)
            {
                session.NewConversation();
                session.UseWorkflow(kind is WorkflowKind.Word or WorkflowKind.Csv ? WorkflowKind.Document : null);
                handler.Body = response;
                await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                window.DraftBox.Text = prompt;
                await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                var send = window.ComposerToolbar.Children.OfType<Button>().Single(b => b.ToolTip as string == session.SendLabel);
                Verify(send.IsEnabled, $"send {ext} from the composer");
                send.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                while (!session.IsIdle) await Task.Delay(10, deadline.Token);
                await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                window.UpdateLayout();
                var reply = session.Current.Messages.Last();
                Verify(reply.State == ReplyState.Complete && reply.Workflow == kind && reply.Artifact?.Format?.Extension == ext &&
                    reply.Steps.Count == 3 && reply.Steps.All(step => step.State == StepState.Complete) &&
                    !reply.Steps.Last().Label.Contains("Markdown") && handler.Instructions.Contains(OfficeWorkflows.Get(kind).Title),
                    $"real {ext} output and matching progress, got {reply.Workflow}/{reply.State} {reply.Notice}");
                var artifact = reply.Artifact!;
                var path = session.OfficePath(artifact);
                Verify(Path.GetExtension(path) == ext && File.Exists(path) && !File.Exists(Path.ChangeExtension(path, ".md")),
                    $"there is a local {ext} and no disguised Markdown file");
                var bytes = await File.ReadAllBytesAsync(path);
                var preview = ArtifactFormats.Preview(artifact.FileName, bytes);
                Verify(preview.Contains("文件夹") && preview.Contains("记事本"), $"{ext} retains the original Chinese data");
                if (ext == ".xlsx")
                    Verify(preview.Contains("物料编号\t名称") && preview.Contains("0012\t文件夹\t20") && preview.Contains("12.5%"),
                        "Excel has typed values, a first-row header and a textual item code");
                var visible = Children(window.MessageList).OfType<Button>().Where(b => b.IsVisible).ToArray();
                Verify(visible.Count(b => b.Content as string == open) == 1 && visible.Count(b => b.Content as string == "导出") == 1,
                    $"one {open} action and one export action");
                if (Environment.GetEnvironmentVariable("LEYSENAAI_TASK_PREVIEW") is { } output)
                    Capture((FrameworkElement)window.Content, Path.Combine(output, $"office-{ext[1..]}.png"));
                visible.Single(b => b.Content as string == "存入资料库").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Verify(session.Library.Documents.Any(d => d.Text == reply.Text && Path.GetExtension(d.Name) is ".md" or ".csv"),
                    $"textual references for {ext} have the right format");
                visible.Single(b => b.Content as string == artifact.PreviewLabel).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                var shelf = window.ArtifactShelf;
                await WaitForPreview(shelf);
                var selected = shelf.Items.SelectedItem as ArtifactItem;
                Verify(session.ShowArtifacts && selected is { LocalOfficeFile: true } && selected.Extension == ext &&
                    selected.Kind == ArtifactItem.Format(artifact.FileName) && ArtifactExport.Extensions(selected, 1)[0] == ext,
                    $"{ext} filing, preview and default export type");
                Verify(shelf.FilePreview.IsVisible && shelf.OpenOriginal.IsVisible && !shelf.Editor.IsVisible &&
                    !shelf.PreviewScroll.IsVisible && shelf.Markdown.ContentText.Length == 0 && (ext switch
                    {
                        ".xlsx" or ".csv" => shelf.FilePreview.Content is SpreadsheetViewer grid &&
                            grid.Cells.Items[0] is SheetRow row && row[0] == "0012" && row[1] == "文件夹",
                        ".docx" => shelf.FilePreview.Content is WordViewer word &&
                            word.Reader.Document.Blocks.OfType<System.Windows.Documents.Table>().Count() == 1,
                        ".pdf" => shelf.FilePreview.Content is PdfViewer pdf && pdf.Sheet.Source?.Height > 500 && pdf.Sheet.ActualWidth > 200,
                        _ => false
                    }), $"the {ext} file is rendered in its own viewer, {shelf.PreviewHint.Text}");
                if (Environment.GetEnvironmentVariable("LEYSENAAI_TASK_PREVIEW") is { } previewDir)
                    Capture((FrameworkElement)window.Content, Path.Combine(previewDir, $"shelf-{ext[1..]}.png"));
                var copy = await ArtifactExport.BytesAsync(session, selected!, 1, ext, default);
                Verify(copy.SequenceEqual(bytes), $"V1 of {ext} returns the saved file byte-for-byte");
                session.Catalog.SaveRevision(selected!.Id, reply.Text.Replace("记事本", "记录本"));
            }
        }
        finally { window.Close(); }
        using var reopened = new WorkspaceSession(new WorkspaceStore(folder, handler));
        var all = reopened.BrowseArtifacts();
        Verify(all.Count == cases.Length && all.All(item => item.VersionCount == 2), "office files and revisions survive restart");
        foreach (var (_, _, ext, _, _) in cases)
        {
            var item = all.Single(x => x.Extension == ext);
            var revision = await ArtifactExport.BytesAsync(reopened, item, 2, ext, default);
            Verify(ArtifactFormats.Preview(item.Name, revision).Contains("记录本") && item.Entry.Reply.Text.Contains("记事本"),
                $"{ext} renders revisions without overwriting the source");
            var path = Path.Combine(folder, "legacy" + ext);
            await WorkspaceStore.ExportAsync(path, ext is ".xlsx" or ".csv" ? OfficeTable : OfficeReport);
            Verify(ArtifactFormats.Preview(path, await File.ReadAllBytesAsync(path)).Contains("文件夹"), $"old chat export to {ext}");
        }
        Verify(handler.Calls == cases.Length, "local conversions, history and previews do not call a model");
        Console.WriteLine("Verified Word, Excel, PDF and CSV generation through WPF, local files, library references, original bytes, revisions, restart and legacy exports.");

        static IEnumerable<DependencyObject> Children(DependencyObject parent)
        {
            for (var i = 0; i < VisualTreeHelper.GetChildrenCount(parent); ++i)
            {
                var child = VisualTreeHelper.GetChild(parent, i);
                yield return child;
                foreach (var nested in Children(child)) yield return nested;
            }
        }
    }
}
