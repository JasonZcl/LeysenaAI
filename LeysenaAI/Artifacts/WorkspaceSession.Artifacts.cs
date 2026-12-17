using System.IO;
using System.Runtime.CompilerServices;
using System.Windows.Media.Imaging;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    private const int MaxArtifactImageBytes = 32 * 1024 * 1024;
    internal ArtifactCatalog Catalog => _store.Catalog;
    internal event Action? ArtworkChanged;
    internal string? RequestedArtifactId { get; private set; }
    private readonly ConditionalWeakTable<ChatMessage, IReadOnlyList<ArtifactSnippet>> _snippets = new();

    private void SyncBookmark(Conversation conversation, ChatMessage reply)
    {
        if (!reply.CanBookmark) return;
        var info = Catalog.Get(ArtifactItem.PrimaryId(conversation, reply));
        reply.IsBookmarked = info.Favorite && !info.Removed;
    }

    internal void ToggleReplyBookmark(ChatMessage reply)
    {
        if (!reply.CanBookmark || !Current.Messages.Contains(reply)) return;
        var id = ArtifactItem.PrimaryId(Current, reply);
        if (Catalog.Get(id).Removed) Catalog.Restore([id]);
        Catalog.SetFavorite(id, !reply.IsBookmarked);
        SyncBookmark(Current, reply);
        NotifyArtifactChanges();
        Notice = reply.IsBookmarked ? "已收藏到成果库。" : "已取消收藏，成果仍可在成果库查看。";
    }

    internal void NotifyArtifactChanges(IEnumerable<ArtifactItem>? items = null)
    {
        if (items != null)
            foreach (var item in items) SyncBookmark(item.Entry.Conversation, item.Entry.Reply);
        ArtworkChanged?.Invoke();
    }

    private void OnArtifactReply(Conversation conversation, ChatMessage reply)
    {
        SyncBookmark(conversation, reply);
        if (reply.Artifact != null || reply.PictureId.HasValue || reply.Downloads.Count > 0 || reply.IsCodeSuggestion ||
            reply.Text.Contains("\x60\x60\x60", StringComparison.Ordinal) || reply.Text.Contains("~~~", StringComparison.Ordinal))
            NotifyArtifactChanges();
    }

    internal void OpenArtifact(string id)
    {
        RequestedArtifactId = id;
        OpenPage(Page.Artifacts);
    }

    internal IReadOnlyList<ArtifactItem> BrowseArtifacts(Conversation? only = null)
    {
        var items = new List<ArtifactItem>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        IEnumerable<Conversation> conversations = only == null ? History : [only];
        foreach (var conversation in conversations)
        {
            var project = FindProject(conversation.ProjectId)?.Name ?? "";
            foreach (var reply in conversation.Messages)
            {
                if (reply.IsUser || reply.State != ReplyState.Complete || reply.IsScheduleConfirmation ||
                    reply.IsScheduleNote && reply.ScheduledRunId == null) continue;
                var entry = new TaskEntry(conversation, reply);
                var id = ArtifactItem.PrimaryId(conversation, reply);
                void Add(string key, string name, ArtifactKind kind, string? text = null, SandboxFile? remote = null)
                {
                    if (!seen.Add(key)) return;
                    items.Add(new ArtifactItem
                    {
                        Id = key, Entry = entry, Project = project, OriginalName = name, Kind = kind, OriginalText = text,
                        Remote = remote, Info = Catalog.Get(key)
                    });
                }

                if (reply.Artifact is { } doc)
                    Add(id, Path.GetFileName(doc.FileName ?? "文档.md"),
                        doc.Format?.Kind ?? ArtifactKind.Document, reply.Text);
                else if (reply.PictureId != null)
                    Add(id, $"{ArtifactItem.FileStem(conversation.Title)}-{reply.CreatedAt:MMdd-HHmmss}.png", ArtifactKind.Picture);
                else if (Catalog.Contains(id))
                    Add(id, ArtifactItem.ShortTitle(reply.Text, "收藏的回复") + ".md", ArtifactKind.Bookmark, reply.Text);

                foreach (var file in reply.Downloads)
                    if (file is { Valid: true })
                        Add(ArtifactItem.DownloadId(file), file.Name, ArtifactItem.Format(file.Name), remote: file);

                if (reply.ArtifactEditId != null || !reply.IsCodeSuggestion && reply.CodeArtifacts == null &&
                    !reply.Text.Contains("\x60\x60\x60", StringComparison.Ordinal) && !reply.Text.Contains("~~~", StringComparison.Ordinal))
                    continue;
                var snippets = _snippets.GetValue(reply, ArtifactCode.Extract);
                for (var i = 0; i < snippets.Count; ++i)
                {
                    var snippet = snippets[i];
                    Add(ArtifactItem.Key($"code:{id}:{i}:{snippet.Text}"), snippet.Name, ArtifactKind.Code, snippet.Text);
                }
            }
        }
        return items.OrderByDescending(item => item.UpdatedAt).ToArray();
    }

    internal async Task<byte[]> ReadOriginalAsync(ArtifactItem item, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (item.Remote is { } file) return await DownloadArtifactAsync(file, token);
        if (item.LocalOfficeFile) return await ReadOfficeAsync(item.Entry.Reply, token);
        if (item.Entry.Reply.PictureId is not { } picture)
            throw new AssistantException("没有可读取的原文件。");
        var path = _store.ImagePath(picture);
        if (!File.Exists(path)) throw new AssistantException("工作区中的原图已丢失。");
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 8192,
            FileOptions.Asynchronous | FileOptions.SequentialScan);
        if (stream.Length is <= 0 or > MaxArtifactImageBytes)
            throw new AssistantException("原图为空或超过 32 MB，无法读取。");
        var bytes = new byte[(int)stream.Length];
        await stream.ReadExactlyAsync(bytes, token);
        return bytes;
    }

    internal string OfficePath(WorkArtifact artifact) => _store.OfficePath(artifact);

    internal async Task<byte[]> ReadOfficeAsync(ChatMessage reply, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (reply.Artifact is not { IsOfficeFile: true } artifact)
            throw new AssistantException("未找到办公文件。");
        var file = new FileInfo(OfficePath(artifact));
        if (!file.Exists)
            return await Task.Run(() => ArtifactFormats.FromText(artifact.FileName, reply.Text), token);
        if (file.Length is <= 0 or > 32 * 1024 * 1024)
            throw new AssistantException("文件为空或超过 32 MB。");
        return await File.ReadAllBytesAsync(file.FullName, token);
    }

    internal async Task<byte[]> DownloadArtifactAsync(SandboxFile file, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!file.Valid) throw new AssistantException("云端文件信息无效。");
        var id = ArtifactItem.DownloadId(file);
        if (Catalog.IsCached(id)) return await Catalog.ReadCacheAsync(id, token);
        var model = ConfiguredModels.FirstOrDefault(m => m.Id == file.Connection);
        if (model?.IsAvailable != true || model.BaseUrl != file.BaseUrl)
            throw new AssistantException("请先恢复生成该文件时使用的模型连接。");
        var bytes = await Client.DownloadSandboxFileAsync(model, file, token);
        try { await Catalog.CacheAsync(id, bytes, token); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or AssistantException)
        {
            Notice = "已读取云端文件，但未能缓存到工作区。请及时导出。";
        }
        return bytes;
    }

    internal async Task<string> ReadArtifactTextAsync(ArtifactItem item, int version, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (version < 1 || version > item.VersionCount) throw new AssistantException("版本已更新，请重新选择。");
        if (version > 1) return await Task.Run(() => item.Info.Revisions[version - 2].Text, token);
        if (item.OriginalText != null) return item.OriginalText;
        var data = await ReadOriginalAsync(item, token);
        return await Task.Run(() => ArtifactFormats.Preview(item.OriginalName, data), token);
    }

    internal static Task<BitmapSource> DecodeArtifactImageAsync(byte[] bytes, CancellationToken token) =>
        Task.Run<BitmapSource>(() =>
        {
            if (bytes.Length is <= 0 or > MaxArtifactImageBytes)
                throw new AssistantException("图片为空或超过 32 MB，无法预览。");
            using var header = new MemoryStream(bytes, writable: false);
            var source = BitmapFrame.Create(header, BitmapCreateOptions.DelayCreation, BitmapCacheOption.None);
            if (source.PixelWidth is <= 0 or > 8192 || source.PixelHeight is <= 0 or > 8192 ||
                (long)source.PixelWidth * source.PixelHeight > 32_000_000)
                throw new AssistantException("图片尺寸过大，请导出原图后查看。");
            token.ThrowIfCancellationRequested();
            using var stream = new MemoryStream(bytes, writable: false);
            var bitmap = BitmapFrame.Create(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
            bitmap.Freeze();
            return bitmap;
        }, token);

    internal ModelSettings ArtifactModel(ArtifactItem item)
    {
        var conversation = item.Entry.Conversation;
        return conversation.ModelId is { } id && id != Guid.Empty ? ResolveModel(id, conversation.ModelSelection) :
            ResolveModel(_profiles.DefaultId, _profiles.DefaultSelection);
    }

    internal async Task ReviseArtifactAsync(ArtifactItem item, string source, string instruction, BitmapSource? picture = null)
    {
        if (!IsIdle || Automation.IsExecuting) throw new AssistantException("请等待当前任务结束后再修改。");
        instruction = instruction.Trim();
        if (instruction.Length == 0) throw new AssistantException("请填写修改要求。");
        var conversation = item.Entry.Conversation;
        bool StillCurrent()
        {
            var info = Catalog.Get(item.Id);
            return !info.Removed && info.Revisions.Count == item.Info.Revisions.Count &&
                History.Contains(conversation) && conversation.Messages.Contains(item.Entry.Reply);
        }
        if (!StillCurrent()) throw new AssistantException("成果已移除或有新版本，请重新选择。");
        var settings = ArtifactModel(item);
        var imageService = picture == null ? null : PlanTools(settings, ChatTool.Image, editImage: true).Steps[0].Service;
        var images = picture == null ? Array.Empty<ImageAttachment>() : [await ClipboardImage.EncodeAsync(picture)];
        if (picture != null && (!StillCurrent() || !IsIdle || Automation.IsExecuting || settings != ArtifactModel(item) ||
            imageService != PlanTools(settings, ChatTool.Image, editImage: true).Steps[0].Service))
            throw new AssistantException("当前任务、成果或模型已变化，请重新确认。");
        var request = new ChatMessage
        {
            IsUser = true, ArtifactEditId = item.Id, Tool = picture != null ? ChatTool.Image : ChatTool.None,
            Text = picture != null ? instruction : $"请按修改要求更新附件《{item.Name}》，只返回完整的新正文，保留原有格式，不附加说明或代码围栏。\n修改要求：{instruction}",
            Attachments = picture != null ? [] : [new TextAttachment(item.Name, source)], Images = images
        };
        if (RequestIssue(request, settings, null) is { } error) throw new AssistantException(error);
        // An image edit goes through the existing tool approval card in the source chat.
        if (picture != null) OpenConversation(conversation);
        var reply = await RunAsync(conversation, request, settings, historyEnd: 0);
        if (reply.State != ReplyState.Complete)
            throw new AssistantException(string.IsNullOrWhiteSpace(reply.Notice) ? "本次修改没有完成。" : reply.Notice);
        if (picture != null) return;
        if (!StillCurrent())
            throw new AssistantException("修改期间成果发生变化，AI 回复已保留在原对话中。");
        if (string.IsNullOrWhiteSpace(reply.Text) || reply.Text == source)
            throw new AssistantException("AI 没有返回新的正文，原版本已保留。");
        Catalog.SaveRevision(item.Id, reply.Text);
        NotifyArtifactChanges();
    }
}
