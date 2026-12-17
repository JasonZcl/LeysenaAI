using System.Collections.Specialized;
using System.Globalization;
using System.IO;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;

namespace LeysenaAI;

internal enum ArtifactKind { Document, Word, Sheet, Presentation, Pdf, Picture, Code, Bookmark, File }

internal sealed class ArtifactItem : ObservableModel
{
    public required string Id { get; init; }
    public required TaskEntry Entry { get; init; }
    public required ArtifactKind Kind { get; init; }
    public required ArtifactInfo Info { get; init; }
    public required string OriginalName { get; init; }
    public string Name
    {
        get
        {
            if (Info.Name.Length > 0) return Info.Name;
            // A workflow reuses names like 工作文档.md for every chat. Display
            // the document heading while keeping the original filename searchable.
            if (Kind == ArtifactKind.Document && Remote == null && Entry.Reply.Workflow is { } workflow &&
                OriginalName == OfficeWorkflows.Get(workflow).FileName && OriginalText is { } text &&
                text.AsSpan().TrimStart().StartsWith("# ", StringComparison.Ordinal))
                return ShortTitle(text, Path.GetFileNameWithoutExtension(OriginalName)) + ".md";
            return OriginalName;
        }
    }
    public string Extension => Path.GetExtension(OriginalName).ToLowerInvariant();
    public bool LegacyDocument => Kind == ArtifactKind.Document && OriginalText != null && Extension is ".md" or ".markdown";
    public string DisplayName => LegacyDocument || Kind == ArtifactKind.Bookmark ? Path.GetFileNameWithoutExtension(Name) : Name;

    internal string DocumentPreviewFormat()
    {
        // Only the matching request can identify the intended format of an old
        // workflow. Don't infer it from the topic, a filename or a different turn.
        var messages = Entry.Conversation.Messages;
        var at = messages.IndexOf(Entry.Reply);
        if (at > 0 && messages[at - 1] is { IsUser: true } request)
        {
            var kind = OfficeWorkflows.Resolve(null, request.Text, ChatTool.None);
            if (kind.HasValue) return Path.GetExtension(OfficeWorkflows.Get(kind.Value).FileName);
            if (request.Text.Contains("Markdown", StringComparison.OrdinalIgnoreCase) ||
                request.Text.Contains(".md", StringComparison.OrdinalIgnoreCase)) return Extension;
        }
        return ".docx";
    }
    public string Project { get; init; } = "";
    public string Chat => Entry.Conversation.Title;
    public string Model => Entry.Reply.Usage.LastOrDefault()?.Model ?? Entry.Reply.DisplayModel;
    public DateTimeOffset CreatedAt => Entry.Reply.CreatedAt;
    public DateTimeOffset UpdatedAt => Info.Revisions.LastOrDefault()?.CreatedAt ?? CreatedAt;
    public string? OriginalText { get; init; }
    public SandboxFile? Remote { get; init; }
    public bool Favorite => Info.Favorite && !Info.Removed;
    public int VersionCount => Info.Revisions.Count + 1;
    public string Folder => Info.Folder;
    public bool Picture => Kind == ArtifactKind.Picture;
    public bool LocalOfficeFile => Remote == null && Entry.Reply.Artifact?.Format?.Kind == Kind;
    public bool LocalPresentation => LocalOfficeFile && Kind == ArtifactKind.Presentation;
    public string TypeName => Kind switch
    {
        ArtifactKind.Document => "文档", ArtifactKind.Word => "Word", ArtifactKind.Sheet => "表格",
        ArtifactKind.Presentation => "演示文稿", ArtifactKind.Pdf => "PDF", ArtifactKind.Code => "代码",
        ArtifactKind.Picture => "图片", ArtifactKind.Bookmark => "回复", _ => "文件"
    };
    public string Icon => Kind switch
    {
        ArtifactKind.Word => "W", ArtifactKind.Sheet => "X", ArtifactKind.Presentation => "P",
        ArtifactKind.Pdf => "PDF", ArtifactKind.Code => "</>", ArtifactKind.Bookmark => "摘",
        ArtifactKind.Picture => "图", ArtifactKind.Document when !LegacyDocument && Extension == ".md" => "M↓", _ => "文"
    };
    public string Summary => $"{TypeName}  ·  {UpdatedAt.LocalDateTime:M月d日 HH:mm}" +
        (VersionCount > 1 ? $"  ·  V{VersionCount}" : "");
    public string Description => string.Join("  ·  ", new[] { Project, Chat, Model, CreatedAt.LocalDateTime.ToString("yyyy-MM-dd HH:mm") }
        .Where(value => !string.IsNullOrWhiteSpace(value)));
    private bool _selected;
    public bool Selected { get => _selected; set => Set(ref _selected, value); }

    public bool Matches(string keyword) => keyword.Length == 0 ||
        new[] { Name, OriginalName, Project, Chat, Model, Folder, TypeName, OriginalText }
            .Any(value => value?.Contains(keyword, StringComparison.OrdinalIgnoreCase) == true);

    private static readonly ConditionalWeakTable<Conversation, ReplyIndex> ReplyIndices = new();

    // Older messages have no ID. Preserve their original key for the first reply at
    // each instant, and disambiguate simultaneous replies by their saved order.
    private sealed class ReplyIndex
    {
        private readonly Dictionary<long, int> _counts = [];
        private readonly Dictionary<ChatMessage, int> _ordinals = [];
        private int _indexed;

        internal ReplyIndex(Conversation chat) => chat.Messages.CollectionChanged += (_, change) =>
        {
            if (change.Action == NotifyCollectionChangedAction.Add && change.NewStartingIndex >= _indexed) return;
            _counts.Clear();
            _ordinals.Clear();
            _indexed = 0;
        };

        internal int Ordinal(Conversation chat, ChatMessage reply)
        {
            while (_indexed < chat.Messages.Count)
            {
                var message = chat.Messages[_indexed++];
                if (message.IsUser) continue;
                var ticks = message.CreatedAt.UtcTicks;
                var ordinal = _counts.GetValueOrDefault(ticks);
                _ordinals[message] = ordinal;
                _counts[ticks] = ordinal + 1;
            }
            return _ordinals.GetValueOrDefault(reply);
        }
    }

    internal static string Key(string identity) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(identity)));
    internal static string PrimaryId(Conversation conversation, ChatMessage reply)
    {
        if (reply.Artifact is { } doc) return Key($"document:{doc.Id:N}");
        if (reply.PictureId is { } image) return Key($"picture:{image:N}");
        var ordinal = ReplyIndices.GetValue(conversation, static chat => new ReplyIndex(chat)).Ordinal(conversation, reply);
        var identity = $"reply:{conversation.Id:N}:{reply.CreatedAt.UtcTicks.ToString(CultureInfo.InvariantCulture)}";
        return Key(ordinal == 0 ? identity : identity + ":" + ordinal.ToString(CultureInfo.InvariantCulture));
    }

    internal static string DownloadId(SandboxFile file) =>
        Key($"cloud:{file.Connection:N}\n{file.BaseUrl}\n{file.Container}\n{file.FileId}");

    internal static ArtifactKind Format(string name) => Path.GetExtension(name).ToLowerInvariant() switch
    {
        ".docx" or ".doc" => ArtifactKind.Word,
        ".xlsx" or ".xls" or ".csv" or ".tsv" => ArtifactKind.Sheet,
        ".pptx" or ".ppt" => ArtifactKind.Presentation,
        ".pdf" => ArtifactKind.Pdf,
        ".png" or ".jpg" or ".jpeg" or ".bmp" or ".gif" => ArtifactKind.Picture,
        ".md" or ".txt" or ".markdown" => ArtifactKind.Document,
        _ => ArtifactFormats.IsText(name) ? ArtifactKind.Code : ArtifactKind.File
    };

    internal static string FileStem(string value)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var cleaned = new string(value.Take(90).Select(ch => invalid.Contains(ch) || char.IsControl(ch) ? '_' : ch).ToArray())
            .Trim().TrimEnd('.', ' ');
        if (cleaned.Length > 0 && char.IsHighSurrogate(cleaned[^1])) cleaned = cleaned[..^1];
        return cleaned.Length == 0 ? "未命名成果" : cleaned;
    }

    internal static string OfficeName(string text, string fallback)
    {
        var extension = Path.GetExtension(fallback);
        foreach (var line in text.AsSpan().EnumerateLines())
        {
            var trimmed = line.Trim();
            if (!trimmed.StartsWith("# ", StringComparison.Ordinal) &&
                !trimmed.StartsWith("## ", StringComparison.Ordinal)) continue;
            var title = ShortTitle(trimmed.ToString(), Path.GetFileNameWithoutExtension(fallback));
            if (title.EndsWith(extension, StringComparison.OrdinalIgnoreCase)) title = title[..^extension.Length];
            return ArtifactExport.SafeStem(title) + extension;
        }
        return fallback;
    }

    internal static string ShortTitle(string text, string fallback)
    {
        var span = text.AsSpan().TrimStart(" \t\r\n#>*-".AsSpan());
        var end = span.IndexOfAny('\r', '\n');
        if (end >= 0) span = span[..end];
        return span.IsEmpty ? fallback : FileStem(span[..Math.Min(span.Length, 36)].ToString());
    }
}
