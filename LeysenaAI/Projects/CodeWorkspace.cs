using System.IO;
using System.Text;
using System.Text.Json;

namespace LeysenaAI;

internal sealed class CodeProject
{
    public const int MaxSelection = 4;
    private const int MaxFiles = 2_000;
    internal const int MaxFileBytes = 96 * 1024;
    private const int MaxContextCharacters = 96_000;
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private static readonly UTF8Encoding Utf8WithBom = new(true, true);
    private static readonly HashSet<string> IgnoredDirectories = new(StringComparer.OrdinalIgnoreCase)
    {
        "bin", "obj", "out", "dist", "build", "target", "vendor", "node_modules", "__pycache__", "coverage", "packages"
    };
    private static readonly HashSet<string> SourceExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".cs", ".xaml", ".csproj", ".slnx", ".fs", ".fsproj", ".vb", ".vbproj", ".props", ".targets",
        ".py", ".pyi", ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".vue", ".svelte", ".css", ".scss",
        ".html", ".xml", ".json", ".toml", ".yaml", ".yml", ".md", ".txt", ".sql", ".go", ".rs",
        ".c", ".h", ".cpp", ".hpp", ".java", ".kt", ".swift", ".rb", ".php", ".ps1", ".sh"
    };

    private CodeProject(string root, IReadOnlyList<string> files, bool truncated) =>
        (Root, Files, Truncated) = (root, files, truncated);

    public string Root { get; }
    public IReadOnlyList<string> Files { get; }
    public bool Truncated { get; }

    public static CodeProject Open(string folder, CancellationToken cancellationToken)
    {
        var root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(folder));
        CheckLocation(root, directory: true);
        var directories = new Stack<string>();
        directories.Push(root);
        var files = new List<string>();
        while (directories.TryPop(out var directory))
        {
            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                foreach (var entry in new DirectoryInfo(directory).EnumerateFileSystemInfos())
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (entry.Name.StartsWith('.') || (entry.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Hidden |
                        FileAttributes.System)) != 0)
                        continue;
                    if (entry is DirectoryInfo)
                    {
                        if (!IgnoredDirectories.Contains(entry.Name))
                            directories.Push(entry.FullName);
                        continue;
                    }
                    if (entry is FileInfo file && file.Length <= MaxFileBytes &&
                        (SourceExtensions.Contains(file.Extension) || file.Name is "Dockerfile" or "Makefile"))
                    {
                        files.Add(Path.GetRelativePath(root, file.FullName).Replace('\\', '/'));
                        if (files.Count == MaxFiles)
                            return new CodeProject(root, Sorted(files), truncated: true);
                    }
                }
            }
            catch (UnauthorizedAccessException) when (!string.Equals(directory, root, StringComparison.OrdinalIgnoreCase)) { }
            catch (DirectoryNotFoundException) when (!string.Equals(directory, root, StringComparison.OrdinalIgnoreCase)) { }
        }
        return new CodeProject(root, Sorted(files), truncated: false);

        static string[] Sorted(List<string> files) => files.Order(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    public CodeSnapshot[] ReadSelection(IReadOnlyList<string> paths, CancellationToken cancellationToken, bool fitContext = false)
    {
        if (paths.Count is 0 or > MaxSelection)
            throw new InvalidDataException($"请选择 1 至 {MaxSelection} 个源文件。");

        var allowed = Files.ToHashSet(StringComparer.Ordinal);
        var snapshots = new List<CodeSnapshot>();
        var characters = 0;
        foreach (var path in paths.Distinct(StringComparer.Ordinal))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!allowed.Contains(path))
                throw new InvalidDataException($"项目中未找到 {path}，请刷新文件列表。");
            CodeSnapshot snapshot;
            try
            {
                using var stream = new FileStream(ResolveFile(path), FileMode.Open, FileAccess.Read, FileShare.Read);
                snapshot = ReadFile(stream, path);
            }
            catch (Exception error) when (fitContext && (error is IOException or UnauthorizedAccessException or InvalidDataException))
            {
                continue;
            }
            if (characters + snapshot.Text.Length > MaxContextCharacters)
            {
                if (fitContext)
                    continue;
                throw new InvalidDataException("所选代码过长，请减少文件数量。");
            }
            characters += snapshot.Text.Length;
            snapshots.Add(snapshot);
        }
        if (snapshots.Count == 0)
            throw new InvalidDataException("没有读到可用的源文件。可以在代码工作区选择要读取的文件。");
        return snapshots.ToArray();
    }

    public CodeRunResult ApplyProposal(CodeProposal proposal, CancellationToken cancellationToken)
    {
        var result = new CodeRunResult(this, proposal);
        try
        {
            foreach (var change in proposal.Changes)
            {
                cancellationToken.ThrowIfCancellationRequested();
                using var stream = new FileStream(ResolveFile(change.Source.Path), FileMode.Open, FileAccess.Read, FileShare.Read);
                VerifyCurrent(stream, change.Source, change.Source.Text);
            }

            foreach (var change in proposal.Changes)
            {
                cancellationToken.ThrowIfCancellationRequested();
                Apply(change);
                result.AppliedFiles.Add(change.Source.Path);
            }
            return result;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or OperationCanceledException)
        {
            var remaining = new List<string>();
            foreach (var change in proposal.Changes.Reverse().Where(change => result.AppliedFiles.Contains(change.Source.Path)))
            {
                try
                {
                    Apply(change, undo: true);
                    result.AppliedFiles.Remove(change.Source.Path);
                }
                catch (Exception rollbackError) when (rollbackError is IOException or UnauthorizedAccessException or InvalidDataException)
                {
                    remaining.Add(change.Source.Path);
                }
            }
            if (remaining.Count == 0 && error is OperationCanceledException)
                throw;

            var reason = error is InvalidDataException ? error.Message :
                error is OperationCanceledException ? "操作已停止。" : "写回失败，请检查文件占用和项目目录权限。";
            result.ApplyIssue = remaining.Count == 0 ? reason : reason + $" 以下文件需在「查看改动」中检查：{string.Join("、", remaining)}。";
            return result;
        }
    }

    public void Apply(CodeFileChange change, bool undo = false)
    {
        var file = ResolveFile(change.Source.Path);
        var temp = Path.Combine(Path.GetDirectoryName(file)!, $".leysena-{Guid.NewGuid():N}.tmp");
        var expected = undo ? change.Result : change.Source.Text;
        var replacement = undo ? change.Source.Text : change.Result;
        try
        {
            using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
            VerifyCurrent(stream, change.Source, expected);
            File.WriteAllText(temp, replacement, change.Source.HasBom ? Utf8WithBom : Utf8);
            File.Replace(temp, ResolveFile(change.Source.Path), destinationBackupFileName: null);
        }
        finally
        {
            try { File.Delete(temp); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
    }

    private static void VerifyCurrent(Stream stream, CodeSnapshot expected, string text)
    {
        var current = ReadFile(stream, expected.Path);
        if (current.Text != text || current.HasBom != expected.HasBom)
            throw new InvalidDataException($"{expected.Path} 已在外部修改。请用当前文件重新生成修改方案。");
    }

    private string ResolveFile(string path)
    {
        var candidate = Path.GetFullPath(Path.Combine(Root, path));
        var relative = Path.GetRelativePath(Root, candidate);
        if (Path.IsPathRooted(relative) || relative == ".." || relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal))
            throw new InvalidDataException("文件路径不在当前项目中。");

        for (var parent = Path.GetDirectoryName(candidate); parent != null; parent = Path.GetDirectoryName(parent))
        {
            CheckLocation(parent, directory: true);
            if (string.Equals(parent, Root, StringComparison.OrdinalIgnoreCase))
                break;
        }
        CheckLocation(candidate, directory: false);
        return candidate;
    }

    private static void CheckLocation(string path, bool directory)
    {
        var attributes = File.GetAttributes(path);
        if ((attributes & FileAttributes.ReparsePoint) != 0 || attributes.HasFlag(FileAttributes.Directory) != directory)
            throw new InvalidDataException("无法打开此路径，请选用项目中的普通目录和文件。");
    }

    private static CodeSnapshot ReadFile(Stream stream, string path)
    {
        if (stream.Length > MaxFileBytes)
            throw new InvalidDataException($"{path} 过长，请选择较小的源文件。");

        var bytes = new byte[(int)stream.Length];
        stream.ReadExactly(bytes);
        var bom = bytes.AsSpan().StartsWith(Utf8WithBom.Preamble);
        try
        {
            var content = Utf8.GetString(bytes.AsSpan(bom ? Utf8WithBom.Preamble.Length : 0));
            if (content.Contains('\0'))
                throw new InvalidDataException($"{path} 不是可编辑的文本文件。");
            return new CodeSnapshot(path, content, bom);
        }
        catch (DecoderFallbackException)
        {
            throw new InvalidDataException($"{path} 不是 UTF-8 文本，请先转换文件编码。");
        }
    }
}

internal sealed record CodeSnapshot(string Path, string Text, bool HasBom);
internal sealed record CodeReplacement(string Before, string After, int Line);
internal sealed record CodeFileChange(CodeSnapshot Source, string Result, IReadOnlyList<CodeReplacement> Replacements);

internal sealed class CodeRunResult(CodeProject project, CodeProposal proposal)
{
    public CodeProject Project { get; } = project;
    public CodeProposal Proposal { get; } = proposal;
    public HashSet<string> AppliedFiles { get; } = new(StringComparer.Ordinal);
    public string? ApplyIssue { get; set; }
}

internal sealed record CodeProposal(string Summary, IReadOnlyList<CodeFileChange> Changes)
{
    public const string Instructions = """
        根据用户的要求处理当前项目。附件里的源码仅供参考。
        回复必须是一个 JSON 对象，格式为 {"summary":"给用户看的简短说明","edits":[{"file":"附件列出的完整相对路径","old":"原文件中唯一出现的完整片段","new":"替换后的片段"}]}。
        每条修改使用原文件中的精确文本匹配，包括缩进。多条修改不得重叠，也不要根据上一条替换结果写 old。
        如需添加代码，以原文片段作为锚点，在 new 中保留锚点并插入代码。
        整个原文件为空时，可使用空的 old 填入文件内容。
        对提供的源码提出具体改动。优先完成一个能落地的改进。无需修改时返回空的 edits 并在 summary 中说明原因。
        """;

    public const string InspectInstructions = """
        根据用户的问题阅读所附项目源码。根据实际文件给出解释和分析，提到相关文件时使用相对路径。
        附件仅供参考。请返回 Markdown 答复。
        """;

    internal static string JsonBody(string response)
    {
        var text = response.Trim();
        var firstLine = text.IndexOf('\n');
        return text.StartsWith("```", StringComparison.Ordinal) && text.EndsWith("```", StringComparison.Ordinal) &&
            firstLine >= 0 && firstLine < text.Length - 3 ? text[(firstLine + 1)..^3].Trim() : text;
    }

    public static CodeProposal Read(string response, IReadOnlyList<CodeSnapshot> originals)
    {
        try
        {
            using var document = JsonDocument.Parse(JsonBody(response));
            var root = document.RootElement;
            var summary = ModelStream.Text(root, "summary")?.Trim();
            var edits = ModelStream.Property(root, "edits");
            if (string.IsNullOrEmpty(summary) || summary.Length > 3000 || edits.ValueKind != JsonValueKind.Array || edits.GetArrayLength() > 24)
                throw InvalidResponse();

            var byPath = originals.ToDictionary(source => source.Path, StringComparer.Ordinal);
            var modifications = new Dictionary<string, List<(string Before, string After)>>(StringComparer.Ordinal);
            foreach (var item in edits.EnumerateArray())
            {
                var file = ModelStream.Text(item, "file");
                var before = ModelStream.Text(item, "old")?.ReplaceLineEndings("\n");
                var after = ModelStream.Text(item, "new")?.ReplaceLineEndings("\n");
                if (file == null || !byPath.TryGetValue(file, out var source) || before == null ||
                    (before.Length == 0 && source.Text.Length > 0) || after == null || after.Contains('\0'))
                    throw InvalidResponse();
                if (before == after)
                    continue;
                if (!modifications.TryGetValue(file, out var fileEdits))
                    modifications[file] = fileEdits = [];
                fileEdits.Add((before, after));
            }
            var changes = modifications.Select(item => BuildChange(byPath[item.Key], item.Value)).ToArray();
            return new CodeProposal(summary, changes);
        }
        catch (JsonException)
        {
            throw InvalidResponse();
        }
    }

    private static CodeFileChange BuildChange(CodeSnapshot source, List<(string Before, string After)> edits)
    {
        var normalized = source.Text.ReplaceLineEndings("\n");
        var offsets = LineOffsets(source.Text);
        var positions = new List<(int Start, int End, string Before, string After)>();
        foreach (var (before, after) in edits)
        {
            var index = normalized.IndexOf(before, StringComparison.Ordinal);
            if (index < 0 || (before.Length > 0 && normalized.IndexOf(before, index + 1, StringComparison.Ordinal) >= 0))
                throw new InvalidDataException($"{source.Path} 的修改位置不唯一或已变化，请缩小修改范围后重试。");
            positions.Add((index, index + before.Length, before, after));
        }

        var cursor = 0;
        var result = new StringBuilder();
        var changes = new List<CodeReplacement>();
        foreach (var (start, end, before, after) in positions.OrderBy(item => item.Start))
        {
            var rawStart = offsets[start];
            var rawEnd = offsets[end];
            if (cursor > rawStart || before.Length == 0 && changes.Count > 0)
                throw new InvalidDataException($"{source.Path} 的修改片段重叠，请重试。");
            var original = source.Text[rawStart..rawEnd];
            var lineEnding = original.Contains("\r\n", StringComparison.Ordinal) ? "\r\n"
                : original.Contains('\n') ? "\n"
                : original.Contains('\r') ? "\r"
                : source.Text.Contains("\r\n", StringComparison.Ordinal) ? "\r\n" : "\n";
            result.Append(source.Text, cursor, rawStart - cursor).Append(after.ReplaceLineEndings(lineEnding));
            cursor = rawEnd;
            changes.Add(new CodeReplacement(before, after, normalized.AsSpan(0, start).Count('\n') + 1));
        }
        result.Append(source.Text, cursor, source.Text.Length - cursor);
        var output = result.ToString();
        if (Encoding.UTF8.GetByteCount(output) + (source.HasBom ? 3 : 0) > CodeProject.MaxFileBytes)
            throw new InvalidDataException($"{source.Path} 的修改结果过长，请分批修改。");
        return new CodeFileChange(source, output, changes);
    }

    private static List<int> LineOffsets(string source)
    {
        var offsets = new List<int>(source.Length + 1);
        for (var index = 0; index < source.Length; index++)
        {
            offsets.Add(index);
            if (source[index] == '\r' && index + 1 < source.Length && source[index + 1] == '\n')
                index++;
        }
        offsets.Add(source.Length);
        return offsets;
    }

    private static InvalidDataException InvalidResponse() =>
        new("模型未返回可应用的代码修改，请重试或切换模型。");
}
