using System.IO;
using LeysenaAI;

internal static partial class Checks
{
    private static async Task ArtifactCatalogChecks(string root)
    {
        var work = Path.Combine(root, "artifact-catalog");
        var directory = Path.Combine(work, "ArtifactCatalog");
        var index = Path.Combine(directory, "index.json");
        var catalog = new ArtifactCatalog(work);
        const string first = "CASE";
        const string other = "case";
        string[] both = [first, other];

        static void Reject(Action operation)
        {
            try { operation(); }
            catch (AssistantException) { return; }
            throw new InvalidOperationException("Invalid artifact mutation was accepted.");
        }

        Verify(!catalog.Contains(first) && catalog.Get(first) is { Name: "", Folder: "", Revisions.Count: 0 },
            "catalog contains only changed entries");
        catalog.CreateFolder("  Notes  ");
        catalog.CreateFolder("周报");
        Reject(() => catalog.CreateFolder("NOTES"));
        Reject(() => catalog.RenameFolder("周报", "notes"));
        Reject(() => catalog.Rename(first, "  "));
        Reject(() => catalog.Rename(first, "CON.txt"));
        Reject(() => catalog.CreateFolder("../work"));
        Reject(() => catalog.Move(both, "missing"));
        Reject(() => catalog.Move([first, ""], "Notes"));
        Reject(() => catalog.RenameMany(new Dictionary<string, string> { [first] = "可用.md", [other] = "a/b" }));
        Verify(!catalog.Contains(first) && !catalog.Contains(other), "bad batch does not partially publish metadata");

        catalog.SetFavorite(first, true);
        catalog.SetFavorite(first, false);
        Verify(catalog.Contains(first) && !catalog.Contains(other) && !catalog.Get(first).Favorite,
            "unstarred replies remain in the collection and identifiers are ordinal");
        catalog.RenameMany(new Dictionary<string, string> { [first] = "周报.md", [other] = "周报.xlsx" });
        catalog.Move(both, "NOTES");
        catalog.SetFavorite(other, true);
        catalog.Remove([other]);
        catalog.RenameFolder("Notes", "notes");
        var restored = new ArtifactCatalog(work);
        Verify(restored.Warning == "" && restored.Folders.SequenceEqual(["notes", "周报"]) &&
            restored.Get(other) is { Removed: true, Favorite: true, Name: "周报.xlsx", Folder: "notes" } &&
            restored.Get(first) is { Removed: false, Name: "周报.md", Folder: "notes" },
            "atomic rename updates visible and recycled items on restart");
        restored.DeleteFolder("notes");
        restored.Restore([other]);
        Verify(restored.Get(other) is { Removed: false, Favorite: true, Folder: "" } && restored.Get(first).Folder == "",
            "deleting a folder preserves all of its contents");
        Reject(() => restored.SaveRevision(first, "   "));
        Reject(() => restored.SaveRevision(first, new string('A', ArtifactCatalog.MaxCharacters + 1)));
        const string body = "保留换行\r\n和表情 🌱";
        restored.SaveRevision(first, body);
        restored.SaveRevision(first, body);
        restored.SaveRevision(first, "第二版");
        restored.SaveRevision(first, restored.Get(first).Revisions[0].Text);
        var versions = new ArtifactCatalog(work).Get(first).Revisions;
        Verify(versions.Count == 3 && versions.Select(v => v.Text).SequenceEqual([body, "第二版", body]) &&
            Directory.GetFiles(Path.Combine(directory, "versions"), "*.txt").Length == 2,
            "restores append a version, reuse identical content, and survive restart");
        await File.WriteAllTextAsync(versions[1].PathOnDisk, "损坏");
        var reloaded = new ArtifactCatalog(work);
        Reject(() => _ = reloaded.Get(first).Revisions[1].Text);
        Verify(reloaded.Get(first).Revisions[2].Text == body, "a damaged body does not hide healthy versions");
        reloaded.SaveRevision(first, "第二版");
        Verify(versions[1].Text == "第二版" && Directory.GetFiles(Path.Combine(directory, "versions"), "*.bak").Length == 1,
            "repair preserves the damaged copy");

        var cacheId = @"..\..\remote/output.pdf";
        byte[] expected = [10, 22, 34];
        await reloaded.CacheAsync(cacheId, expected, default);
        using var stop = new CancellationTokenSource();
        stop.Cancel();
        try
        {
            await reloaded.CacheAsync(cacheId, [87], stop.Token);
            throw new InvalidOperationException("Canceled cache update was published.");
        }
        catch (OperationCanceledException) { }
        Verify(reloaded.IsCached(cacheId) && (await new ArtifactCatalog(work).ReadCacheAsync(cacheId, default)).SequenceEqual(expected) &&
            !File.Exists(Path.Combine(root, "remote", "output.pdf")), "cache IDs are data, never paths, and cancellation preserves bytes");
        var cache = Directory.GetFiles(Path.Combine(directory, "cache"), "*.bin").Single();
        using (var file = File.OpenWrite(cache))
        {
            file.Position = file.Length - 1;
            file.WriteByte(1);
        }
        try
        {
            await reloaded.ReadCacheAsync(cacheId, default);
            throw new InvalidOperationException("A damaged download was accepted.");
        }
        catch (AssistantException) { }
        Verify(!reloaded.IsCached(cacheId), "corrupt downloads can be fetched again");
        await reloaded.CacheAsync(cacheId, expected, default);
        Verify(reloaded.IsCached(cacheId) && (await reloaded.ReadCacheAsync(cacheId, default)).SequenceEqual(expected) &&
            Directory.GetFiles(Path.Combine(directory, "cache"), "*.bak").Length == 1, "cache repair preserves the damaged original");

        using (File.Open(index, FileMode.Open, FileAccess.Read, FileShare.None))
        {
            try { reloaded.Remove(both); throw new InvalidOperationException("Locked catalog overwritten."); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        }
        Verify(!reloaded.Get(first).Removed && !new ArtifactCatalog(work).Get(first).Removed &&
            Directory.GetFiles(directory, "*.tmp", SearchOption.AllDirectories).Length == 0,
            "failed atomic commit leaves the prior metadata in memory and on disk");
        await File.WriteAllTextAsync(index, "{");
        var damaged = new ArtifactCatalog(work);
        Verify(damaged.Warning != "", "unreadable index is reported");
        Reject(() => damaged.SetFavorite(first, true));
        Verify(await File.ReadAllTextAsync(index) == "{", "damaged catalog remains untouched");
        await ArtifactBoundaryChecks(root);
        Console.WriteLine("Verified artifact folders, recycle bin, atomic bulk updates, content-addressed versions and cache integrity.");
    }

    private static async Task ArtifactBoundaryChecks(string root)
    {
        var folder = Path.Combine(root, "artifact-boundary");
        var at = DateTimeOffset.UtcNow;
        var project = new WorkspaceProject { Name = "测试", UseRecentChats = true };
        var chat = new Conversation { Title = "来源", ProjectId = project.Id };
        var other = new Conversation { Title = "关联", ProjectId = project.Id };
        other.Messages.Add(new ChatMessage { Text = "existing-project-chat" });
        chat.Messages.Add(new ChatMessage { Text = "identical", CreatedAt = at });
        var first = ArtifactItem.PrimaryId(chat, chat.Messages[0]);
        chat.Messages.Add(new ChatMessage { Text = "identical", CreatedAt = at });
        var second = ArtifactItem.PrimaryId(chat, chat.Messages[1]);
        Verify(first != second && first == ArtifactItem.Key(FormattableString.Invariant($"reply:{chat.Id:N}:{at.UtcTicks}")),
            "equal timestamps retain the legacy key and distinguish later replies");
        chat.Messages.Add(new ChatMessage { IsUser = true, Text = "ordinary-question" });
        chat.Messages.Add(new ChatMessage { Text = "ordinary-answer" });
        chat.Messages.Add(new ChatMessage { IsUser = true, ArtifactEditId = second, Text = "isolated-instruction",
            Attachments = [new TextAttachment("input.txt", "isolated-material")] });
        chat.Messages.Add(new ChatMessage { Text = "isolated-answer", ArtifactEditId = second });
        var store = new WorkspaceStore(folder);
        store.SaveProjects([project]);
        store.Save(chat);
        store.Save(other);
        using (var initial = new WorkspaceSession(store))
        {
            initial.OpenConversation(initial.History.Single(c => c.Id == chat.Id));
            initial.ToggleReplyBookmark(initial.Current.Messages[1]);
            Verify(!initial.Current.Messages[0].IsBookmarked && initial.BrowseArtifacts().Single().Id == second,
                "only the selected reply is bookmarked");
        }

        var requests = new ArtifactRequests();
        var reopened = new WorkspaceStore(folder, requests);
        using var workspace = new WorkspaceSession(reopened);
        var saved = workspace.BrowseArtifacts().Single();
        var source = saved.Entry.Conversation;
        Verify(saved.Id == second && saved.Favorite && saved.Entry.Reply == source.Messages[1] &&
            source.Messages[1].IsBookmarked && !source.Messages[0].IsBookmarked, "bookmark identity survives reload");
        workspace.Catalog.Remove([second]);
        workspace.NotifyArtifactChanges([saved]);
        Verify(!source.Messages[1].IsBookmarked && workspace.BrowseArtifacts().Single().Info.Removed, "removed bookmark");
        workspace.Catalog.Restore([second]);
        workspace.NotifyArtifactChanges([saved]);
        Verify(source.Messages[1].IsBookmarked && !source.Messages[0].IsBookmarked, "restored bookmark remains distinct");

        workspace.SaveModel(new ModelSettings { Provider = ModelProvider.Compatible, PresetId = "custom",
            BaseUrl = "https://edit.example/v1", Model = "editor", ApiKey = "edit-fixture" }, true);
        foreach (var conversation in new[] { workspace.History.Single(c => c.Id == other.Id), source })
        {
            workspace.OpenConversation(conversation);
            conversation.Draft = "ordinary-followup";
            await workspace.SendAsync();
            Verify(conversation.Messages.Last().State == ReplyState.Complete &&
                requests.Edits.Last().Contains("ordinary-answer") && !requests.Edits.Last().Contains("isolated-"),
                "later project excerpts and chat history omit both sides of artifact edits after restart");
        }

        var image = new ChatMessage { PictureId = Guid.NewGuid() };
        var picture = new ArtifactItem { Entry = new(source, image), OriginalName = "image.png",
            Kind = ArtifactKind.Picture, Id = ArtifactItem.PrimaryId(source, image), Info = new() };
        var path = reopened.ImagePath(image.PictureId.Value);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        using (var large = File.Create(path)) large.SetLength(32L * 1024 * 1024 + 1);
        try { await workspace.ReadOriginalAsync(picture, default); throw new InvalidOperationException("Oversized local image read."); }
        catch (AssistantException) { }
        var png = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
        Verify(await WorkspaceSession.DecodeArtifactImageAsync(png, default) is { IsFrozen: true, PixelWidth: 1 },
            "a valid bounded image can still be previewed");
        using var activity = workspace.Transfers.Start("导出", "批量导出", "准备");
        var result = await ArtifactExport.BatchAsync(workspace, [picture, saved], folder, activity);
        Verify(result.Saved == 1 && result.Error.Length > 0 && activity.Notice.Contains("2/2"),
            "batch progress counts failed attempts and continues to the next file");
        activity.Finish(ReplyState.Partial, "部分完成");

        string DownloadName(string name)
        {
            var file = new SandboxFile(Guid.NewGuid(), "https://example.invalid", "c", "f", name);
            var item = new ArtifactItem { Entry = saved.Entry, OriginalName = name, Kind = ArtifactItem.Format(name),
                Id = ArtifactItem.DownloadId(file), Info = new(), Remote = file };
            return ArtifactExport.DefaultName(item, item.Extension);
        }
        Verify(DownloadName("C\u202eON.ZIP") == "_CON.zip" && DownloadName("demo.PY") == "demo.py.txt" &&
            DownloadName("report.exe").EndsWith(".bin") && DownloadName("archive.7z") == "archive.7z",
            "download names cannot conceal device names or execute scripts and legitimate archives keep their format");
    }
}
