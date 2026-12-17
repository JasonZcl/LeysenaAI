using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace LeysenaAI;

internal sealed record ArtifactSnippet(string Name, string Text);

internal static partial class ArtifactCode
{
    private const int MaxBlocks = 12;
    private const int MaxCodeChars = 96_000;
    private const int MaxReportChars = 20_000;

    internal static IReadOnlyList<ArtifactSnippet> Extract(ChatMessage reply)
    {
        if (reply.IsUser || reply.State is not (ReplyState.Complete or ReplyState.Partial)) return [];
        if (reply.IsCodeSuggestion && reply.CodeArtifacts is { Length: > 0 } reports)
        {
            // Treat saved names as untrusted, even though new reports are generated locally.
            return reports.Where(report => report is { Name.Length: > 0 and <= 128, Text.Length: > 0 and <= MaxReportChars }
                    && report.Name == Path.GetFileName(report.Name) && report.Name.EndsWith("-改动.md", StringComparison.Ordinal)
                    && report.Name.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 &&
                    Safe(report.Name) && Safe(report.Text))
                .DistinctBy(report => report.Name, StringComparer.OrdinalIgnoreCase).Take(CodeProject.MaxSelection).ToArray();
        }

        var text = reply.Text;
        if (string.IsNullOrWhiteSpace(text)) return [];
        if (text.Contains("```", StringComparison.Ordinal) || text.Contains("~~~", StringComparison.Ordinal))
        {
            var snippets = ReadFences(text);
            if (snippets.Count != 0) return snippets;
        }
        // Historical project messages only contain the assistant's own report.
        // Do not open or re-read any project files while rebuilding the library.
        return reply.IsCodeSuggestion && text.Length <= MaxCodeChars && Safe(text)
            ? [new(reply.CodeMode == CodeRequestMode.Inspect ? "代码检查.md" : "代码改动说明.md", text)] : [];
    }

    private static List<ArtifactSnippet> ReadFences(string text)
    {
        var snippets = new List<ArtifactSnippet>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var budget = MaxCodeChars;
        var lines = text.ReplaceLineEndings("\n").Split('\n');
        for (var i = 0; i < lines.Length && snippets.Count < MaxBlocks; i++)
        {
            var header = lines[i].TrimStart();
            if (header.Length < 3 || header[0] is not ('`' or '~')) continue;
            var marker = header[0];
            var width = header.Length - header.TrimStart(marker).Length;
            if (width < 3) continue;
            var info = header[width..].Trim();
            if (marker == '`' && info.Contains('`')) continue;
            var language = info.Split([' ', '\t'], 2)[0].Trim('{', '}', '.').ToLowerInvariant();
            var first = ++i;
            while (i < lines.Length)
            {
                var end = lines[i].Trim();
                if (end.Length >= width && end.TrimStart(marker).Length == 0) break;
                i++;
            }
            if (i >= lines.Length) break;
            var body = string.Join("\n", lines, first, i - first).Trim('\n');
            if (body.Length > budget || string.IsNullOrWhiteSpace(body) || body.Trim() is "..." or "…" ||
                !Safe(body) || Extension(language, body) is not { } extension || !seen.Add(body)) continue;
            snippets.Add(new ArtifactSnippet($"代码片段 {snippets.Count + 1}.{extension}", body));
            budget -= body.Length;
        }
        return snippets;
    }

    // Fence metadata never supplies a file name. Give directly executable Windows scripts a text suffix.
    private static string? Extension(string language, string body) => language switch
    {
        "csharp" or "cs" or "c#" => "cs",
        "py" or "python" or "python3" => "py",
        "cpp" or "c++" => "cpp",
        "rust" or "rs" => "rs",
        "golang" or "go" => "go",
        "kotlin" => "kt",
        "ruby" => "rb",
        "typescript" or "ts" => "ts",
        "javascript" or "js" => "js.txt",
        "bash" or "shell" or "sh" or "zsh" => "sh.txt",
        "powershell" or "pwsh" or "ps1" => "ps1.txt",
        "bat" or "cmd" or "batch" => "cmd.txt",
        "yaml" or "yml" => "yaml",
        "c" or "h" or "hpp" or "java" or "jsx" or "tsx" or "vue" or "swift" or "css" or "scss" or
        "sql" or "php" or "html" or "xml" or "xaml" or "json" or "toml" or "diff" or "lua" or "dart" => language,
        "" when body.AsSpan().IndexOfAny("(){};=".AsSpan()) >= 0 => "txt",
        _ => null
    };

    // A report is a snapshot of proposed additions, not a copy of the project's before/after files.
    // The original source lines are used only in memory to filter out repeated context and anchors.
    internal static ArtifactSnippet[] Capture(CodeRunResult result, CodeSnapshot[] inputs)
    {
        var originals = inputs.SelectMany(input => input.Text.ReplaceLineEndings("\n").Split('\n'))
            .Select(line => line.Trim()).ToHashSet(StringComparer.Ordinal);
        var reports = new List<ArtifactSnippet>();
        foreach (var change in result.Proposal.Changes.Take(CodeProject.MaxSelection))
        {
            var path = change.Source.Path;
            var name = Path.GetFileName(path);
            if (name.Length is 0 or > 95 || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || !Safe(name)) name = "源文件";
            var status = result.AppliedFiles.Contains(path) ? "已写回" : "改动预览";
            var report = new StringBuilder($"# {name}\n\n{status} · 共 {change.Replacements.Count} 处修改\n");
            var source = change.Source.Text.Trim().ReplaceLineEndings("\n");
            foreach (var edit in change.Replacements)
            {
                if (report.Length + 100 > MaxReportChars)
                {
                    report.AppendLine("其余改动过长，已省略。");
                    break;
                }
                report.Append($"\n## 第 {edit.Line} 行\n\n");
                if (edit.After.Length == 0)
                {
                    report.AppendLine("删除原片段。");
                    continue;
                }
                var lines = edit.After.Split('\n').Where(line => !originals.Contains(line.Trim()));
                var additions = string.Join('\n', lines);
                if (CodeRequest.ExcludesAutomaticRead(path) || !Safe(edit.After) || string.IsNullOrWhiteSpace(additions) ||
                    source.Length > 0 && additions.Contains(source, StringComparison.Ordinal))
                    report.AppendLine("已省略原文或敏感片段。");
                else if (report.Length + additions.Length + 32 > MaxReportChars)
                {
                    report.AppendLine("其余改动过长，已省略。");
                    break;
                }
                else report.Append("```\n").Append(additions).Append("\n```\n");
            }
            reports.Add(new ArtifactSnippet($"{reports.Count + 1}-{name}-改动.md", report.ToString()));
        }
        return reports.ToArray();
    }

    private static bool Safe(string text) => !text.Contains('\0') && !PrivateContent().IsMatch(text);

    [GeneratedRegex("""\b[a-z]:[\\/]|\\\\[^\s\\]+\\|file://|(?:^|[\s"'=(])/(?:[\w.-]+/)+|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_|AKIA)[\w-]{10,}|\bbearer\s+[\w.=-]{8,}|(?:api[_-]?key|(?:access|refresh)[_-]?token|secret|password|passwd|authorization|private[_-]?key)["']?\s*[:=]\s*["']?[^\s"']+""",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.NonBacktracking)]
    private static partial Regex PrivateContent();
}
