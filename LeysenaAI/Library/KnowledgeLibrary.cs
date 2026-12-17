using System.Collections.ObjectModel;
using System.IO;

namespace LeysenaAI;

public sealed record LibraryDocument(Guid Id, string Name, string Text, DateTimeOffset ImportedAt)
{
    public string Format => Path.GetExtension(Name).ToUpperInvariant().TrimStart('.');
    public TextAttachment ToAttachment() => new(Name, Text);

    internal bool Matches(string term) => term.Length == 0 ||
        Name.Contains(term, StringComparison.OrdinalIgnoreCase) ||
        Text.Contains(term, StringComparison.OrdinalIgnoreCase);
}

internal sealed class KnowledgeLibrary : ObservableModel
{
    private readonly WorkspaceStore _store;
    private string _query = "";
    private string _notice = "";
    private LibraryDocument? _selected;
    private bool _isImporting;

    public KnowledgeLibrary(WorkspaceStore store)
    {
        _store = store;
        var unreadable = new List<string>();
        try
        {
            foreach (var document in store.LoadLibrary(unreadable))
                Documents.Add(document);
            if (unreadable.Count > 0)
                Notice = $"有 {unreadable.Count} 份资料无法读取，原文件已保留。";
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Notice = "无法读取资料库，请检查工作区权限。";
        }
        Selected = Documents.FirstOrDefault();
    }

    public ObservableCollection<LibraryDocument> Documents { get; } = [];
    public IReadOnlyList<LibraryDocument> VisibleDocuments
    {
        get
        {
            var term = Query.Trim();
            return Documents.Where(document => document.Matches(term)).ToArray();
        }
    }
    public string EmptyText => Documents.Count == 0 ? "导入第一份工作资料" : "没有找到匹配的资料";

    public string Query
    {
        get => _query;
        set
        {
            if (Set(ref _query, value))
                RefreshResults();
        }
    }

    public LibraryDocument? Selected
    {
        get => _selected;
        set
        {
            if (Set(ref _selected, value))
                Notify(nameof(HasSelection));
        }
    }

    public bool HasSelection => Selected != null;
    public string Notice { get => _notice; private set => Set(ref _notice, value); }
    public bool IsImporting
    {
        get => _isImporting;
        private set
        {
            if (Set(ref _isImporting, value))
                Notify(nameof(CanImport));
        }
    }
    public bool CanImport => !IsImporting;

    public LibraryDocument? Find(Guid id) => Documents.FirstOrDefault(document => document.Id == id);

    public async Task<IReadOnlyList<LibraryDocument>> ImportAsync(IEnumerable<string> paths)
    {
        if (IsImporting)
            return [];

        var files = paths.ToArray();
        if (files.Length == 0) return [];
        IsImporting = true;
        Notice = "正在导入资料…";
        using var activity = _store.Transfers.Start(files.Length == 1 ? files[0] : $"批量导入 {files.Length} 份资料",
            "资料导入", Notice);
        var issues = new List<string>();
        var added = 0;
        var duplicates = 0;
        LibraryDocument? last = null;
        var imported = new List<LibraryDocument>();
        try
        {
            for (var i = 0; i < files.Length && !activity.Token.IsCancellationRequested; i++)
            {
                var path = files[i];
                activity.Report($"正在导入 {i + 1}/{files.Length} · {Path.GetFileName(path)}");
                try
                {
                    // Parsing is read-only. Once stopped, its result must never reach the library.
                    var attachment = await TextAttachments.ReadAsync(path).WaitAsync(activity.Token);
                    activity.Token.ThrowIfCancellationRequested();
                    last = StoreDocument(attachment.Name, attachment.Text, out var created);
                    imported.Add(last);
                    activity.Report($"已处理 {i + 1}/{files.Length} 份资料", last.Id);
                    if (created)
                        added++;
                    else
                        duplicates++;
                }
                catch (OperationCanceledException) when (activity.Token.IsCancellationRequested) { break; }
                catch (InvalidDataException error) { issues.Add(error.Message); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
                {
                    issues.Add($"无法导入 {Path.GetFileName(path)}，请检查文件和工作区权限。");
                }
            }

            if (last != null)
            {
                Query = "";
                RefreshResults(last);
            }
            var summary = new List<string>();
            if (activity.Token.IsCancellationRequested)
                summary.Add("已停止导入。");
            if (added > 0)
                summary.Add($"已导入 {added} 份资料。");
            if (duplicates > 0)
                summary.Add($"已有 {duplicates} 份相同资料。");
            Notice = string.Join(" ", summary.Concat(issues));
            var state = activity.Token.IsCancellationRequested ? ReplyState.Canceled :
                issues.Count == 0 ? ReplyState.Complete : imported.Count == 0 ? ReplyState.Failed : ReplyState.Partial;
            activity.Finish(state, Notice);
        }
        finally
        {
            IsImporting = false;
        }
        return imported.DistinctBy(document => document.Id).ToArray();
    }

    public LibraryDocument? SaveArtifact(ChatMessage reply, out string message)
    {
        if (reply.Artifact is not { } artifact || string.IsNullOrWhiteSpace(reply.Text))
        {
            message = "此文档还未生成完成。";
            return null;
        }

        try
        {
            var document = StoreDocument(artifact.LibraryName, reply.Text, out var created);
            Query = "";
            RefreshResults(document);
            message = created ? "已存入资料库。" : "资料库已收录这份文档。";
            return document;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            message = "无法保存到资料库，请检查工作区权限。";
            return null;
        }
    }

    public bool Rename(LibraryDocument document, string title)
    {
        var index = Documents.IndexOf(document);
        if (index < 0)
            return false;
        title = title.Trim();
        if (title.Length == 0 || title.Length > 120 || title.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
            title.EndsWith('.'))
        {
            Notice = "请输入 1 至 120 个字符的资料名称，结尾请勿使用句点。";
            return false;
        }

        var name = title + Path.GetExtension(document.Name);
        if (name == document.Name)
            return true;
        try
        {
            var renamed = document with { Name = name };
            _store.SaveLibraryDocument(renamed);
            Documents[index] = renamed;
            if (!renamed.Matches(Query.Trim()))
                Query = "";
            RefreshResults(renamed);
            Notice = "资料名称已更新。";
            return true;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Notice = "无法保存资料名称，请检查工作区权限。";
            return false;
        }
    }

    public void Remove(LibraryDocument document)
    {
        try
        {
            _store.DeleteLibraryDocument(document.Id);
            Documents.Remove(document);
            RefreshResults();
            Notice = "已移除资料。";
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Notice = "无法移除资料，请检查工作区权限。";
        }
    }

    private LibraryDocument StoreDocument(string name, string text, out bool created)
    {
        var existing = Documents.FirstOrDefault(document => document.Name == name && document.Text == text);
        created = existing == null;
        if (existing != null)
            return existing;

        var entry = new LibraryDocument(Guid.NewGuid(), name, text, DateTimeOffset.Now);
        _store.SaveLibraryDocument(entry);
        Documents.Insert(0, entry);
        return entry;
    }

    private void RefreshResults(LibraryDocument? preferred = null)
    {
        preferred ??= Selected;
        var visible = VisibleDocuments;
        Notify(nameof(VisibleDocuments));
        Notify(nameof(EmptyText));
        Selected = preferred != null && visible.Contains(preferred) ? preferred : visible.FirstOrDefault();
    }
}
