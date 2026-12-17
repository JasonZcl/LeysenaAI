using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace LeysenaAI;

internal sealed record ArtifactInfo
{
    public string Name { get; init; } = "";
    public string Folder { get; init; } = "";
    public bool Removed { get; init; }
    public bool Favorite { get; init; }
    public IReadOnlyList<ArtifactRevision> Revisions { get; init; } = [];
}

internal sealed record ArtifactRevision(DateTimeOffset CreatedAt, string Digest)
{
    // Only the digest and timestamp go in the index. Listing versions never reads their bodies.
    [JsonIgnore] internal string PathOnDisk { get; init; } = "";
    [JsonIgnore] public string Text => ArtifactCatalog.ReadRevision(PathOnDisk, Digest);
}

internal sealed partial class ArtifactCatalog
{
    private sealed record Index(int Schema, IReadOnlyList<string> Folders, Dictionary<string, ArtifactInfo> Items);

    private static readonly ArtifactInfo Empty = new();
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { AllowDuplicateProperties = false };
    private const int MaxIndexBytes = 32 * 1024 * 1024;
    private readonly string _directory;
    private readonly string _indexPath;
    private readonly Lock _gate = new();
    private volatile Index _index = new(1, [], new());

    internal ArtifactCatalog(string root)
    {
        _directory = Path.Combine(Path.GetFullPath(root), "ArtifactCatalog");
        _indexPath = Path.Combine(_directory, "index.json");
        try
        {
            using var stream = File.OpenRead(_indexPath);
            if (stream.Length > MaxIndexBytes) throw new InvalidDataException();
            var index = JsonSerializer.Deserialize<Index>(stream, Json);
            if (index is not { Schema: 1, Folders: not null, Items: not null }) throw new InvalidDataException();
            var folders = new HashSet<string>(Names);
            foreach (var folder in index.Folders)
                if (folder != CleanName(folder, true) || !folders.Add(folder)) throw new InvalidDataException();

            foreach (var (key, item) in index.Items)
            {
                if (!IsDigest(key) || item is not { Name: not null, Folder: not null, Revisions: not null } ||
                    item.Name != "" && item.Name != CleanName(item.Name, false) ||
                    item.Folder != "" && !folders.Contains(item.Folder))
                    throw new InvalidDataException();
                var revisions = item.Revisions.Select(revision =>
                {
                    if (revision == null || revision.CreatedAt == default || !IsDigest(revision.Digest))
                        throw new InvalidDataException();
                    return revision with { PathOnDisk = VersionPath(revision.Digest) };
                }).ToArray();
                index.Items[key] = item with { Revisions = Array.AsReadOnly(revisions) };
            }
            _index = index with { Folders = Array.AsReadOnly(index.Folders.ToArray()) };
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException or InvalidDataException or AssistantException)
        {
            Warning = "成果库索引无法读取。已保留原文件，请检查工作区后重新启动。";
        }
    }

    internal string Warning { get; } = "";
    internal IReadOnlyList<string> Folders => _index.Folders;
    internal bool Contains(string id) => _index.Items.ContainsKey(Key(id));
    internal ArtifactInfo Get(string id) => _index.Items.GetValueOrDefault(Key(id), Empty);

    internal void CreateFolder(string name)
    {
        lock (_gate)
        {
            var folder = CleanName(name, true);
            if (Folders.Contains(folder, Names)) throw new AssistantException("已有同名文件夹。");
            Commit(_index with { Folders = Array.AsReadOnly(Folders.Append(folder).ToArray()) });
        }
    }

    internal void RenameFolder(string name, string newName) => ChangeFolder(name, CleanName(newName, true));
    internal void DeleteFolder(string name) => ChangeFolder(name, "");

    private void ChangeFolder(string name, string replacement)
    {
        lock (_gate)
        {
            var folder = ExistingFolder(name);
            if (folder == replacement) return;
            if (!Names.Equals(folder, replacement) && Folders.Contains(replacement, Names))
                throw new AssistantException("已有同名文件夹。");
            var folders = Folders.Select(f => Names.Equals(f, folder) ? replacement : f).Where(f => f != "").ToArray();
            var updated = new Dictionary<string, ArtifactInfo>(_index.Items);
            foreach (var (key, item) in _index.Items)
                if (Names.Equals(item.Folder, folder)) updated[key] = item with { Folder = replacement };
            Commit(new Index(1, Array.AsReadOnly(folders), updated));
        }
    }

    internal void Rename(string id, string name) => Change([id], (_, item) => item with { Name = CleanName(name, false) });
    internal void RenameMany(IReadOnlyDictionary<string, string> names) =>
        Change(names.Keys.ToArray(), (id, item) => item with { Name = CleanName(names[id], false) });
    internal void Remove(IReadOnlyCollection<string> ids) => Change(ids, (_, item) => item with { Removed = true });
    internal void Restore(IReadOnlyCollection<string> ids) => Change(ids, (_, item) => item with { Removed = false });
    internal void SetFavorite(string id, bool value) => Change([id], (_, item) => item with { Favorite = value });

    internal void Move(IReadOnlyCollection<string> ids, string folder)
    {
        lock (_gate)
        {
            var target = folder == "" ? "" : ExistingFolder(folder);
            Change(ids, (_, item) => item with { Folder = target });
        }
    }

    internal void SaveRevision(string id, string text)
    {
        if (string.IsNullOrWhiteSpace(text) || text.Contains('\0') || text.Length > MaxCharacters)
            throw new AssistantException($"请输入有效的成果正文，最多 {MaxCharacters:N0} 个字符。");
        var bytes = Encode(text);
        var digest = Convert.ToHexString(SHA256.HashData(bytes));
        Change([id], (_, item) =>
        {
            // Publish the body first. A failed index write can never point to half a version.
            var path = VersionPath(digest);
            WriteBody(path, bytes, digest, default);
            if (item.Revisions.LastOrDefault()?.Digest == digest) return item;
            var revision = new ArtifactRevision(DateTimeOffset.Now, digest) { PathOnDisk = path };
            return item with { Revisions = Array.AsReadOnly(item.Revisions.Append(revision).ToArray()) };
        });
    }

    private void Change(IReadOnlyCollection<string> ids, Func<string, ArtifactInfo, ArtifactInfo> edit)
    {
        lock (_gate)
        {
            RequireWritable();
            if (ids.Count == 0) return;
            var updated = new Dictionary<string, ArtifactInfo>(_index.Items);
            foreach (var id in ids.Distinct(StringComparer.Ordinal))
            {
                var key = Key(id);
                updated[key] = edit(id, _index.Items.GetValueOrDefault(key, Empty));
            }
            Commit(_index with { Items = updated });
        }
    }

    private void RequireWritable()
    {
        if (Warning.Length != 0) throw new AssistantException(Warning);
    }

    private void Commit(Index updated)
    {
        RequireWritable();
        WriteAtomic(_indexPath, stream =>
        {
            JsonSerializer.Serialize(stream, updated, Json);
            if (stream.Length > MaxIndexBytes) throw new AssistantException("成果库索引过大，本次修改未保存。");
        }, default);
        _index = updated;
    }

    private string ExistingFolder(string name)
    {
        var requested = CleanName(name, true);
        return Folders.FirstOrDefault(f => Names.Equals(f, requested)) ?? throw new AssistantException("找不到该文件夹，请重新选择。");
    }

    private static string CleanName(string value, bool folder)
    {
        if (string.IsNullOrWhiteSpace(value)) throw new AssistantException("请输入名称。");
        var name = value.Trim();
        var limit = folder ? 80 : 180;
        if (name.Length > limit || name.EndsWith('.') || name.Any(char.IsControl) ||
            name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || Path.GetFileName(name) != name)
            throw new AssistantException($"名称最多 {limit} 个字符，不能包含路径、非法字符或以句点结尾。");
        var stem = name.Split('.', 2)[0].TrimEnd().ToUpperInvariant();
        if (stem is "CON" or "NUL" or "PRN" or "AUX" ||
            stem.Length == 4 && stem[..3] is "COM" or "LPT" && stem[3] is >= '1' and <= '9')
            throw new AssistantException("请使用其他名称，此名称由 Windows 保留。");
        try { return name.Normalize(NormalizationForm.FormC); }
        catch (ArgumentException) { throw new AssistantException("名称中包含无法识别的字符。"); }
    }
}
