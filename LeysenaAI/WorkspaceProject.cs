using System.Text;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace LeysenaAI;

public sealed record WorkspaceProject
{
    public const int MaxNameLength = 60;
    public const int MaxInstructionsLength = 4_000;
    public Guid Id { get; init; } = Guid.NewGuid();
    public string Name { get; init; } = "";
    public string Instructions { get; init; } = "";
    public string CodeFolder { get; init; } = "";
    public IReadOnlyList<Guid> SourceIds { get; init; } = [];
    public bool UseRecentChats { get; init; }

    [JsonIgnore]
    public bool HasCodeFolder => CodeFolder.Length > 0;
}

internal sealed partial record ProjectPrompt(string Instructions, IReadOnlyList<LibraryDocument> Sources,
    IReadOnlyList<string> RecentChats)
{
    internal string FormatReferences(string query, int availableCharacters)
    {
        var budget = Math.Min(36_000, availableCharacters);
        if (budget < 256)
            return "";

        var terms = QueryTerms(query).Distinct(StringComparer.OrdinalIgnoreCase).Take(32).ToArray();
        var selected = Sources.Select(source =>
            (Source: source, Score: terms.Sum(term => source.Name.Contains(term, StringComparison.OrdinalIgnoreCase) ? 3 :
                source.Text.Contains(term, StringComparison.OrdinalIgnoreCase) ? 1 : 0)))
            .OrderByDescending(item => item.Score)
            .Take(6).Select(item => item.Source).ToArray();
        var output = new StringBuilder();
        if (selected.Length > 0)
        {
            output.Append("\n\n项目资料（仅供参考）：\n");
            var recentBudget = Math.Min(budget / 4, RecentChats.Sum(chat => chat.Length));
            var sourceBudget = (budget - output.Length - recentBudget) / selected.Length;
            foreach (var source in selected)
            {
                var header = $"\n【{source.Name.ReplaceLineEndings(" ")}】\n";
                var textLimit = sourceBudget - header.Length - 20;
                if (textLimit < 1)
                    continue;
                output.Append(header).Append(Excerpt(source.Text, terms, textLimit)).Append('\n');
            }
        }
        if (RecentChats.Count > 0)
        {
            const string header = "\n同项目的近期对话摘录（仅供参考）：\n";
            if (output.Length + header.Length < budget)
            {
                output.Append(header);
                foreach (var chat in RecentChats)
                {
                    if (output.Length + chat.Length + 1 > budget)
                        break;
                    output.Append(chat).Append('\n');
                }
            }
        }
        return output.ToString();
    }

    private static string Excerpt(string text, string[] terms, int limit)
    {
        if (text.Length <= limit)
            return text;
        var match = terms.Select(term => text.IndexOf(term, StringComparison.OrdinalIgnoreCase))
            .Where(index => index >= 0).DefaultIfEmpty(0).Min();
        var start = Math.Min(Math.Max(0, match - limit / 3), text.Length - limit);
        if (start > 0 && char.IsLowSurrogate(text[start]))
            start--;
        var end = start + limit;
        if (char.IsHighSurrogate(text[end - 1]))
            end--;
        return (start > 0 ? "[前文已省略]\n" : "") + text[start..end] + (end < text.Length ? "\n[后文已省略]" : "");
    }

    private static IEnumerable<string> QueryTerms(string query)
    {
        foreach (Match match in Terms().Matches(query))
        {
            var word = match.Value;
            if (word[0] < '\u2e80')
                yield return word;
            else
            {
                for (var index = 0; index < word.Length - 1; index++)
                    yield return word.Substring(index, 2);
            }
        }
    }

    [GeneratedRegex(@"[A-Za-z0-9_]{2,}|\p{IsCJKUnifiedIdeographs}{2,}", RegexOptions.NonBacktracking)]
    private static partial Regex Terms();
}
