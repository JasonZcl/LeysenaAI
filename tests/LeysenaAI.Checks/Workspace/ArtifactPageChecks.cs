using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using LeysenaAI;

internal static partial class Checks
{
    private static async Task ArtifactPageChecks(string root)
    {
        var requests = new ArtifactRequests();
        var store = new WorkspaceStore(Path.Combine(root, "asset-page"), requests);
        var editor = new ModelSettings { Provider = ModelProvider.Compatible, PresetId = "custom",
            BaseUrl = "https://edit.example/v1", Model = "editor", ApiKey = "edit-fixture" };
        var project = new WorkspaceProject { Name = "产品设计" };
        store.SaveProjects([project]);
        var chat = new Conversation { ProjectId = project.Id, Title = "产品迭代讨论", ModelId = editor.Id };
        var other = new Conversation { Title = "数据分析" };
        var stamp = DateTimeOffset.Now.AddMinutes(-15);
        var report = new ChatMessage { Artifact = new WorkArtifact(Guid.NewGuid(), "工作周报.md"),
            Workflow = WorkflowKind.Weekly, ModelLabel = "gpt-6.2-sol", CreatedAt = stamp,
            Text = "# 产品设计周报\n\n本周完成了新版导航和资料库的可用性测试。\n\n## 本周进展\n\n- 统一了搜索和筛选入口\n- 完成深色模式下的对比度检查\n- 增加历史版本恢复功能\n\n## 下周计划\n\n邀请第一批用户试用新版本，收集反馈后完善导出流程。" };
        var answer = new ChatMessage { Text = "访谈中值得跟进的三个问题\n\n1. 用户如何整理文件？", CreatedAt = stamp.AddMinutes(-5),
            ModelLabel = "gpt-6.2-sol" };
        chat.Messages.Add(new ChatMessage { IsUser = true, Text = "本周的产品设计进展" });
        chat.Messages.Add(report);
        chat.Messages.Add(answer);
        chat.Messages.Add(new ChatMessage { Text = "现场说明\n```python\nprint('report')\n```", ModelLabel = "editor",
            CreatedAt = stamp.AddMinutes(-4) });
        other.Messages.Add(new ChatMessage { CreatedAt = stamp.AddMinutes(-1), Text = "分析完成", ModelLabel = "data",
            Downloads = new[] { "渠道转化数据.xlsx", "产品介绍.pptx", "用户访谈纪要.docx", "行业研究简报.pdf" }
                .Select((name, index) => new SandboxFile(Guid.NewGuid(), "https://api.openai.com/v1", "c1", $"f{index}", name)).ToArray() });
        store.Save(chat);
        store.Save(other);
        var window = new MainWindow(store) { ShowActivated = false, ShowInTaskbar = false, Left = -12000, Top = -12000,
            WindowStartupLocation = WindowStartupLocation.Manual, Width = 1280, Height = 820 };
        var app = (App)Application.Current;
        try
        {
            window.Show();
            var session = (WorkspaceSession)window.DataContext;
            session.SaveModel(editor, true);
            var page = window.ArtifactShelf;
            var source = session.History.Single(c => c.Id == chat.Id);
            var original = source.Messages[1];
            session.OpenConversation(source);
            session.ToggleReplyBookmark(source.Messages[2]);
            session.OpenArtifacts(new TaskEntry(source, original));
            await Layout();
            Verify(page.Items.Items.Count == 7 && page.Title.Text == "产品设计周报" && WordText().Contains("本周进展") &&
                page.Versions.Items.Count == 1 && window.ChatAssetsPanel.Visibility == Visibility.Collapsed,
                "all asset categories and exact source document show without attempting a cloud download");
            await Preview("standard");
            page.ViewFormat.SelectedValue = ".pptx";
            await Layout();
            Verify(page.FilePreview.Content is SlideViewer && !page.Editor.IsVisible && original.Text == report.Text,
                "legacy markdown can be previewed as slides without replacing it");
            page.ViewFormat.SelectedValue = ".xlsx";
            page.ViewFormat.SelectedValue = ".md";
            await Layout();
            Verify(page.FilePreview.Content == null && page.Markdown.ContentText == report.Text, "latest preview choice wins");
            page.ViewFormat.SelectedValue = ".docx";
            await Layout();
            Click(page.Favorite);
            page.FolderFilter.SelectedValue = "star";
            Verify(page.Items.Items.Count == 2, "bookmarks and favorite documents share the favorite filter");
            Click(page.Reset);
            page.ProjectFilter.SelectedValue = project.Id.ToString();
            Verify(page.Items.Items.Count == 3, "project scope matches only the project conversation");
            page.ChatFilter.SelectedValue = chat.Id.ToString();
            page.ModelFilter.SelectedValue = "editor";
            page.DateFilter.SelectedValue = "7";
            Verify(page.Items.Items is [ArtifactItem { Kind: ArtifactKind.Code }], "combined project/chat/model/date filters");
            Click(page.Reset);
            page.Query.Text = "行业研究";
            Verify(page.Items.Items.Count == 1 && page.Fetch.Visibility == Visibility.Visible, "uncached cloud preview requires explicit read");
            Click(page.Reset);
            page.KindFilter.SelectedValue = "Document";
            await Layout();
            Click(page.Edit);
            page.Editor.Text = "修改后的正文";
            Click(page.Save);
            await Layout();
            Verify(page.Versions.Items.Count == 2 && WordText().Contains("修改后的正文") && original.Text == report.Text,
                "editing creates a separate version and leaves original reply intact");
            Click(page.Revise);
            await Layout();
            Verify(page.ActionInput.ActualWidth > 240, "AI instruction field uses available width");
            Verify(page.ActionHint.Text.Contains("V2"), "AI action indicates the selected version");
            page.Versions.SelectedValue = "1";
            await Layout();
            Verify(!page.ActionBar.IsVisible && requests.Edits.Count == 0, "switching versions dismisses the old AI action");
            Click(page.RestoreVersion);
            await Layout();
            Verify(page.Versions.Items.Count == 3 && WordText().Contains("本周进展"),
                "recovering the first version keeps both earlier versions");
            Click(page.Edit);
            page.Editor.Text = "未保存的草稿";
            session.OpenHome();
            session.OpenArtifacts(new TaskEntry(source, original));
            await Layout();
            Verify(!page.Editor.IsReadOnly && page.Editor.Text == "未保存的草稿", "navigation preserves a local editing draft");
            Click(page.CancelEdit);
            await Layout();
            Click(page.Reset);
            app.ApplyAppearance(Appearance.Dark);
            window.Width = 980;
            window.Height = 650;
            await Layout();
            await Preview("dark");
            Verify(page.Items.ActualWidth >= 200 && page.Export.IsVisible && page.SourceLabel.ActualWidth > 100,
                "minimum-width dark workspace shows the asset list, preview, and export");
            var create = (MenuItem)page.Folders.ContextMenu.Items[0];
            create.RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
            page.ActionInput.Text = "迭代资料";
            Click(page.ApplyAction);
            Click(page.BatchToggle);
            page.SelectAll.IsChecked = true;
            Click(page.SelectAll);
            await Layout();
            Click(page.BatchMove);
            page.Destination.SelectedValue = "迭代资料";
            Click(page.ApplyAction);
            Verify(page.Items.Items.Count == 7 && page.Items.Items.OfType<ArtifactItem>().All(item => item.Folder == "迭代资料"),
                "batch move files without losing their selection scope");
            Click(page.BatchToggle);
            page.SelectAll.IsChecked = true;
            Click(page.SelectAll);
            Click(page.BatchRename);
            page.ActionInput.Text = "设计";
            Click(page.ApplyAction);
            Verify(page.Items.Items.OfType<ArtifactItem>().All(item => item.Name.StartsWith("设计 ") && item.Name.EndsWith(item.Extension)),
                "batch rename preserves each format");
            Click(page.BatchToggle);
            page.SelectAll.IsChecked = true;
            Click(page.SelectAll);
            Click(page.BatchRemove);
            Click(page.ApplyAction);
            Verify(page.Items.Items.Count == 0 && !source.Messages[2].IsBookmarked, "recycle clears the chat bookmark without modifying original text");
            page.FolderFilter.SelectedValue = "trash";
            Verify(page.Items.Items.Count == 7, "recycle keeps all assets");
            Click(page.BatchToggle);
            page.SelectAll.IsChecked = true;
            Click(page.SelectAll);
            Click(page.BatchRestore);
            Click(page.Reset);
            Verify(page.Items.Items.Count == 7 && source.Messages[2].IsBookmarked && original.Text == report.Text,
                "restoring from recycle keeps favorites and source");
            page.KindFilter.SelectedValue = "Document";
            await Layout();
            page.Versions.SelectedValue = "2";
            await Layout();
            Click(page.Revise);
            page.ActionInput.Text = "优化标题";
            Click(page.ApplyAction);
            for (int i = 0; i < 300 && !page.ApplyAction.IsEnabled; ++i) await Task.Delay(10);
            await Layout();
            Verify(requests.Edits.Count == 1 && page.Versions.Items.Count == 4 && WordText().Contains("Updated artifact") &&
                page.KindFilter.SelectedValue as string == "Document" && !page.ActionBar.IsVisible && page.Revise.IsEnabled,
                "AI revision from a previous version refreshes the preview and preserves filters");
            string WordText()
            {
                if (page.FilePreview.Content is not WordViewer word)
                    throw new InvalidOperationException("Missing Word preview: " + page.PreviewHint.Text);
                var doc = word.Reader.Document;
                return new System.Windows.Documents.TextRange(doc.ContentStart, doc.ContentEnd).Text;
            }
            Task Layout() => WaitForPreview(page);
            async Task Preview(string name)
            {
                if (Environment.GetEnvironmentVariable("LEYSENAAI_TASK_PREVIEW") is not { } output) return;
                await Layout();
                var bitmap = new RenderTargetBitmap((int)window.ActualWidth, (int)window.ActualHeight, 96, 96, PixelFormats.Pbgra32);
                bitmap.Render(window);
                var encoder = new PngBitmapEncoder();
                encoder.Frames.Add(BitmapFrame.Create(bitmap));
                using var file = File.Create(Path.Combine(output, $"assets-{name}.png"));
                encoder.Save(file);
            }
            static void Click(System.Windows.Controls.Primitives.ButtonBase button) =>
                button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        }
        finally { window.Close(); app.ApplyAppearance(Appearance.Standard); }
        Console.WriteLine("Verified artifact shelf rendering, search, favorites, edit history, drafts, batch management and recycle.");
    }
}
