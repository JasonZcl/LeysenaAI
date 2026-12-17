using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using LeysenaAI;

internal static partial class Checks
{
    private sealed class ArtifactRequests : HttpMessageHandler
    {
        public int Downloads { get; private set; }
        public List<string> Edits { get; } = [];
        public TaskCompletionSource? Hold { get; set; }
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public const string Csv = "name,total\nfixture,42";

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            if (request.Method == HttpMethod.Get)
            {
                Downloads++;
                Verify(request.RequestUri?.AbsoluteUri == "https://api.openai.com/v1/containers/c1/files/f1/content" &&
                    request.Headers.Authorization?.Parameter == "files-fixture", "download uses only the originating connection");
                return new(HttpStatusCode.OK) { Content = new StringContent(Csv, Encoding.UTF8, "text/csv") };
            }
            Verify(request.Method == HttpMethod.Post && request.RequestUri?.AbsoluteUri == "https://edit.example/v1/chat/completions" &&
                request.Headers.Authorization?.Parameter == "edit-fixture", "revise with the source conversation's connection");
            Edits.Add(await request.Content!.ReadAsStringAsync(token));
            if (Hold != null)
            {
                Started.TrySetResult();
                await Hold.Task.WaitAsync(token);
            }
            var content = Hold is null ? "Updated artifact" : "Outdated response";
            var body = JsonSerializer.Serialize(new { choices = new[] { new { message = new { content } } } });
            return new(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
        }
    }

    private static async Task ArtifactFlowChecks(string root)
    {
        var folder = Path.Combine(root, "artifact-flow");
        var handler = new ArtifactRequests();
        var store = new WorkspaceStore(folder, handler);
        var editor = new ModelSettings { Provider = ModelProvider.Compatible, PresetId = "custom", BaseUrl = "https://edit.example/v1",
            Model = "editor", ApiKey = "edit-fixture" };
        var files = new ModelSettings { Provider = ModelProvider.OpenAI, PresetId = "openai", ApiKey = "files-fixture" };
        var projectSource = new LibraryDocument(Guid.NewGuid(), "context.txt", "private-library-content", DateTimeOffset.Now);
        var project = new WorkspaceProject { Name = "产品设计", Instructions = "private-project-instructions",
            SourceIds = [projectSource.Id], UseRecentChats = true };
        store.SaveLibraryDocument(projectSource);
        store.SaveProjects([project]);
        var input = new Conversation { Title = "工作周报", ProjectId = project.Id, ModelId = editor.Id };
        var other = new Conversation { Title = "其他对话", ProjectId = project.Id, ModelId = files.Id };
        var original = await store.SaveArtifactAsync("周报.md", "original-private-text", default);
        var second = await store.SaveArtifactAsync("周报.md", "other-chat-private-text", default);
        var image = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
        var imageId = await store.SaveImageAsync(image, default);
        var remote = new SandboxFile(files.Id, files.BaseUrl, "c1", "f1", "汇总.csv");
        input.Messages.Add(new ChatMessage { IsUser = true, Text = "prior-user-private-message" });
        input.Messages.Add(new ChatMessage { Text = "original-private-text", Workflow = WorkflowKind.Weekly, Artifact = original,
            ModelLabel = "editor" });
        input.Messages.Add(new ChatMessage { Text = "plain-reply-private-text", CreatedAt = DateTimeOffset.UtcNow.AddMinutes(-7) });
        input.Messages.Add(new ChatMessage { Text = "```python\nprint(7)\n```", CreatedAt = DateTimeOffset.UtcNow.AddMinutes(-6) });
        other.Messages.Add(new ChatMessage { Text = "other-chat-private-text", Workflow = WorkflowKind.Weekly, Artifact = second,
            IsScheduleNote = true, ScheduledRunId = Guid.NewGuid() });
        other.Messages.Add(new ChatMessage { PictureId = imageId, ModelLabel = "picture" });
        other.Messages.Add(new ChatMessage { Text = "完成分析", Downloads = [remote, remote,
            remote with { Name = "表格.xlsx", FileId = "f2" }, remote with { Name = "简报.pptx", FileId = "f3" },
            remote with { Name = "文档.docx", FileId = "f4" }, remote with { Name = "报告.pdf", FileId = "f5" },
            remote with { Name = "../invalid.csv", FileId = "f6" }] });
        other.Messages.Add(new ChatMessage { Text = "不应收录", IsScheduleNote = true, Artifact = new(Guid.NewGuid(), "控制消息.md") });
        other.Messages.Add(new ChatMessage { PictureId = Guid.NewGuid(), State = ReplyState.Failed });
        store.Save(input);
        store.Save(other);
        string documentId;
        using (var workspace = new WorkspaceSession(store))
        {
            workspace.SaveModel(editor, true);
            workspace.SaveModel(files, false);
            var source = workspace.History.Single(c => c.Id == input.Id);
            var unrelated = workspace.History.Single(c => c.Id == other.Id);
            var all = workspace.BrowseArtifacts();
            Verify(all.Count == 9 && workspace.BrowseArtifacts(source).Count == 2 &&
                all.Count(i => i.Kind == ArtifactKind.Document) == 2 && all.Count(i => i.Kind == ArtifactKind.Sheet) == 2 &&
                new[] { ArtifactKind.Picture, ArtifactKind.Word, ArtifactKind.Code, ArtifactKind.Pdf, ArtifactKind.Presentation }
                    .All(kind => all.Count(item => item.Kind == kind) == 1) && handler.Downloads == 0,
                "cross-chat artifact discovery, de-duplicated remote references and no eager download");
            var doc = all.Single(i => i.Entry.Reply.Artifact == original);
            documentId = doc.Id;
            ArtifactItem CurrentDoc() => workspace.BrowseArtifacts().Single(i => i.Id == documentId);
            Verify(doc.Matches("EDITOR") && doc.Matches("产品设计") && doc.Matches("工作周报") &&
                doc.CreatedAt == source.Messages[1].CreatedAt, "project, model, conversation and date metadata");
            var png = all.Single(i => i.Picture);
            Verify((await ArtifactExport.BytesAsync(workspace, png, 1, ".png", default)).SequenceEqual(image),
                "the original image remains exportable");
            workspace.OpenConversation(source);
            var normal = source.Messages[2];
            workspace.ToggleReplyBookmark(normal);
            Verify(normal.IsBookmarked && workspace.BrowseArtifacts().Single(i => i.Kind == ArtifactKind.Bookmark)
                is { Favorite: true, OriginalText: "plain-reply-private-text" }, "save a plain reply without modifying it");
            var catalog = workspace.Catalog;
            var both = all.Where(i => i.Kind == ArtifactKind.Document).Select(i => i.Id).ToArray();
            catalog.CreateFolder("汇总");
            catalog.Move(both, "汇总");
            catalog.RenameFolder("汇总", "周报归档");
            Verify(workspace.BrowseArtifacts().Count(i => i.Folder == "周报归档") == 2, "folder moves persist across chats");
            catalog.Remove(both);
            Verify(workspace.BrowseArtifacts().Count(i => i.Info.Removed) == 2 && source.Messages[1].Text == "original-private-text",
                "removing items leaves the original conversation intact");
            catalog.Restore(both);
            catalog.SaveRevision(doc.Id, "selected-revision");
            var v2 = CurrentDoc();
            catalog.SaveRevision(doc.Id, await workspace.ReadArtifactTextAsync(v2, 1, default));
            Verify(CurrentDoc().VersionCount == 3 && await workspace.ReadArtifactTextAsync(CurrentDoc(), 2, default) == "selected-revision" &&
                await workspace.ReadArtifactTextAsync(CurrentDoc(), 3, default) == "original-private-text", "restore appends rather than erasing revisions");

            var cloud = all.Single(i => i.Remote == remote);
            foreach (var invalid in new[] { remote with { Connection = Guid.NewGuid() }, remote with { BaseUrl = "https://untrusted.example/v1" } })
            {
                try { await workspace.DownloadArtifactAsync(invalid, default); throw new InvalidOperationException("connection check bypassed"); }
                catch (AssistantException) { }
            }
            Verify(handler.Downloads == 0 && await workspace.ReadArtifactTextAsync(cloud, 1, default) == ArtifactRequests.Csv &&
                Encoding.UTF8.GetString(await ArtifactExport.BytesAsync(workspace, cloud, 1, ".csv", default)) == ArtifactRequests.Csv &&
                handler.Downloads == 1, "preview and original download reuse the same validated local cache");

            workspace.OpenConversation(unrelated);
            unrelated.Draft = "private-other-draft";
            source.Draft = "private-source-draft";
            source.DraftAttachments.Add(new TextAttachment("local.txt", "private-local-draft-material"));
            await workspace.ReviseArtifactAsync(CurrentDoc(), await workspace.ReadArtifactTextAsync(CurrentDoc(), 2, default), "shorten-selected");
            var body = handler.Edits.Single();
            using var payload = JsonDocument.Parse(body);
            Verify(payload.RootElement.GetProperty("messages").EnumerateArray().Count(m => m.GetProperty("role").GetString() == "user") == 1 &&
                body.Contains("selected-revision") && body.Contains("shorten-selected") && !body.Contains("private") &&
                !body.Contains("print(7)"), "revision sends only the chosen version and instruction, without project, draft or previous chat material");
            Verify(workspace.Current == unrelated && unrelated.Draft == "private-other-draft" && source.Draft == "private-source-draft" &&
                source.DraftAttachments.Single().Text == "private-local-draft-material" && source.Messages[1].Text == "original-private-text" &&
                source.Messages.Last().ArtifactEditId == doc.Id && CurrentDoc().VersionCount == 4 &&
                await workspace.ReadArtifactTextAsync(CurrentDoc(), 4, default) == "Updated artifact",
                "AI edit preserves drafts and original chat content, adds exactly one revision in the source chat");
            workspace.OpenConversation(source);
            var editReply = source.Messages.Last();
            await workspace.RetryAsync(editReply);
            Verify(!editReply.CanRetry && handler.Edits.Count == 1 && source.Messages.Last() == editReply,
                "retry cannot replay an isolated edit as an ordinary chat with project history");
            var export = Directory.CreateDirectory(Path.Combine(folder, "export")).FullName;
            var existing = Path.Combine(export, "周报.md");
            await File.WriteAllTextAsync(existing, "on disk");
            using var activity = workspace.Transfers.Start("文档", "批量导出", "准备");
            var batch = await ArtifactExport.BatchAsync(workspace, workspace.BrowseArtifacts()
                .Where(i => i.Kind == ArtifactKind.Document).ToArray(), export, activity);
            activity.Finish(ReplyState.Complete, "已完成");
            Verify(batch == (2, "") && await File.ReadAllTextAsync(existing) == "on disk" &&
                Directory.GetFiles(export).Select(File.ReadAllText).ToHashSet().SetEquals(["on disk", "Updated artifact", "other-chat-private-text"]),
                "same-name batch downloads preserve existing files and use the latest revision");

            handler.Hold = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var pending = workspace.ReviseArtifactAsync(CurrentDoc(), "Updated artifact", "revise concurrently");
            await handler.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
            catalog.SaveRevision(doc.Id, "manual-newer-draft");
            handler.Hold.SetResult();
            try { await pending; throw new InvalidOperationException("outdated response replaced an edit"); }
            catch (AssistantException) { }
            Verify(CurrentDoc().VersionCount == 5 && CurrentDoc().Info.Revisions.Last().Text == "manual-newer-draft",
                "late AI response cannot overwrite a newer manual edit");
        }

        var cold = new ArtifactRequests();
        using var reopened = new WorkspaceSession(new WorkspaceStore(folder, cold));
        var restored = reopened.BrowseArtifacts();
        var latest = restored.Single(item => item.Id == documentId);
        Verify(latest.Folder == "周报归档" && latest.VersionCount == 5 && latest.Info.Revisions.Last().Text == "manual-newer-draft" &&
            restored.Single(item => item.Kind == ArtifactKind.Bookmark).Entry.Reply.IsBookmarked &&
            latest.Entry.Conversation.Messages.Last().ArtifactEditId == documentId &&
            await reopened.ReadArtifactTextAsync(restored.Single(item => item.Remote == remote), 1, default) == ArtifactRequests.Csv &&
            cold.Downloads == 0, "reopen bookmark, revisions, folders and downloaded artifacts without credentials");
        Console.WriteLine("Verified artifact discovery, bookmarks, revisions, batch exports, cloud caching and isolated AI edits.");
    }
}
