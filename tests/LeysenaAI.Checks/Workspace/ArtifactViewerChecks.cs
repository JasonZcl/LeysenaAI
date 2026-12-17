using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using LeysenaAI;
using UglyToad.PdfPig.Writer;

internal static partial class Checks
{
    private static async Task ArtifactViewerChecks(string root)
    {
        WordViewerChecks();
        SpreadsheetViewerChecks();
        SlideViewerChecks();
        await PresentationFlowChecks(root);
        await OfficeFlowChecks(root);
        await ArtifactPageChecks(root);
        await FilePreviewChecks(root);
    }

    private static async Task FilePreviewChecks(string root)
    {
        var requests = new ArtifactRequests();
        var store = new WorkspaceStore(Path.Combine(root, "file-preview"), requests);
        var chat = new Conversation { Title = "文件预览" };
        var remote = new SandboxFile(Guid.NewGuid(), "https://api.openai.com/v1", "c1", "f1", "扫描件.pdf");
        var original = await store.SaveArtifactAsync("采购.xlsx", "编号,名称\n0009,原文件", default);
        var old = new ChatMessage { Workflow = WorkflowKind.Document, Text = PresentationRequests.Slides,
            Artifact = new WorkArtifact(Guid.NewGuid(), "采购介绍.md") };
        chat.Messages.Add(new ChatMessage { IsUser = true, Text = "帮我生成采购幻灯片" });
        chat.Messages.Add(old);
        chat.Messages.Add(new ChatMessage { Artifact = original, Text = "与原件不同的聊天正文" });
        chat.Messages.Add(new ChatMessage { Text = "扫描件", Downloads = [remote] });
        store.Save(chat);
        using var builder = new PdfDocumentBuilder();
        builder.AddPage(595, 842);
        builder.AddPage(842, 595);
        await store.Catalog.CacheAsync(ArtifactItem.DownloadId(remote), builder.Build(), default);
        store.Catalog.SaveRevision(ArtifactItem.PrimaryId(chat, chat.Messages[2]), "编号,名称\n0010,新版本");
        var window = new MainWindow(store) { ShowActivated = false, ShowInTaskbar = false, Left = -12000, Top = -12000,
            WindowStartupLocation = WindowStartupLocation.Manual, Width = 1100, Height = 760 };
        try
        {
            window.Show();
            var session = (WorkspaceSession)window.DataContext;
            var loaded = session.History.Single(c => c.Id == chat.Id);
            session.OpenArtifacts(new TaskEntry(loaded, loaded.Messages[1]));
            var page = window.ArtifactShelf;
            await WaitForPreview(page);
            Verify(page.FilePreview.Content is SlideViewer && page.ViewFormat.SelectedValue as string == ".pptx" &&
                loaded.Messages[1].Artifact?.FileName == "采购介绍.md", "the old document follows its own request, without converting its stored name");
            page.Query.Text = "采购.xlsx";
            await WaitForPreview(page);
            Verify(Cell() == "新版本" && !page.OpenOriginal.IsVisible, "a revision renders its new cells without opening V1");
            page.Versions.SelectedValue = "1";
            await WaitForPreview(page);
            Verify(Cell() == "原文件" && page.OpenOriginal.IsVisible, "V1 is read from the local file, not the reply");
            page.Query.Text = "扫描件";
            await WaitForPreview(page);
            Verify(page.FilePreview.Content is PdfViewer && !page.Edit.IsVisible && !page.OpenOriginal.IsVisible &&
                requests.Downloads == 0, "a cached PDF without a text layer renders offline");
            var pdf = (PdfViewer)page.FilePreview.Content;
            Verify(pdf.Next.IsEnabled && !pdf.Previous.IsEnabled && pdf.Sheet.Source.Height > pdf.Sheet.Source.Width,
                "viewer starts on the first portrait PDF page");
            var width = pdf.Sheet.Width;
            pdf.Plus.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Verify(pdf.Sheet.Width > width, "PDF zoom changes the displayed width");
            pdf.Next.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(8));
            while (!pdf.Previous.IsEnabled) await Task.Delay(15, deadline.Token);
            Verify(!pdf.Next.IsEnabled && pdf.Sheet.Source.Width > pdf.Sheet.Source.Height, "second landscape PDF page is rendered");
            page.Query.Text = "采购.xlsx";
            await WaitForPreview(page);
            Verify(pdf.Sheet.Source == null && Cell() == "新版本", "switching files releases the PDF bitmap");
            string Cell() => ((SheetRow)((SpreadsheetViewer)page.FilePreview.Content).Cells.Items[0])[1];
        }
        finally { window.Close(); }
        Console.WriteLine("Verified original-file rendering, revisions, legacy format selection and offline PDF scans, zoom and paging.");
    }

    private static async Task WaitForPreview(ArtifactPage page)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        do
        {
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            if (!page.PreviewHint.IsVisible || page.PreviewHint.Text != "正在读取…") break;
            await Task.Delay(10, deadline.Token);
        } while (true);
        Window.GetWindow(page)?.UpdateLayout();
    }
}
