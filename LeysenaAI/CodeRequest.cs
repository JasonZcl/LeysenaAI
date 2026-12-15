using System.Text.Json;
using System.Text.RegularExpressions;

namespace LeysenaAI;

internal enum CodeRequestMode { Chat, Inspect, Preview, Apply }

internal static partial class CodeRequest
{
    public const string FileSelectionInstructions = """
        为用户的编程需求选择需要读取的项目源文件。仅从用户消息给出的相对路径中选择。
        需要时选择与实现相关的文件和一个了解项目结构的文件。最多选 4 个，按相关性排列。
        回复一个 JSON 对象，格式为 {"files":["相对路径","相对路径"]}。
        """;

    public static CodeRequestMode Detect(string prompt, bool panelOpen, bool hasProjectFolder, CodeRequestMode previousMode)
    {
        if (!panelOpen && !hasProjectFolder)
            return CodeRequestMode.Chat;

        var subject = CodeSubject().IsMatch(prompt);
        var edit = EditAction().IsMatch(prompt);
        var followsCode = previousMode != CodeRequestMode.Chat;
        var followUp = followsCode && ContinueEditing().IsMatch(prompt.Trim());
        var preview = PreviewOnly().IsMatch(prompt);
        var inspect = InspectOnly().IsMatch(prompt);

        if (!panelOpen && !subject && !followUp && !preview && !(edit && ProjectChange().IsMatch(prompt)))
            return CodeRequestMode.Chat;
        if (preview)
            return CodeRequestMode.Preview;
        if (inspect)
            return CodeRequestMode.Inspect;
        if (followUp && !edit)
            return hasProjectFolder || previousMode != CodeRequestMode.Apply ? previousMode : CodeRequestMode.Preview;
        if (edit)
            return hasProjectFolder ? CodeRequestMode.Apply : CodeRequestMode.Preview;
        return panelOpen ? CodeRequestMode.Preview : CodeRequestMode.Inspect;
    }

    public static string[] ReadFileChoices(string response, IReadOnlyList<string> candidates)
    {
        try
        {
            using var document = JsonDocument.Parse(CodeProposal.JsonBody(response));
            var files = ModelStream.Property(document.RootElement, "files");
            if (files.ValueKind != JsonValueKind.Array)
                return [];
            var allowed = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var path in candidates)
                allowed.TryAdd(path, path);
            return files.EnumerateArray()
                .Where(item => item.ValueKind == JsonValueKind.String)
                .Select(item => allowed.GetValueOrDefault(item.GetString()!.Replace('\\', '/')))
                .OfType<string>()
                .Distinct(StringComparer.Ordinal)
                .Take(CodeProject.MaxSelection).ToArray();
        }
        catch (JsonException)
        {
            return [];
        }
    }

    public static bool ExcludesAutomaticRead(string path) => SensitivePath().IsMatch(path);

    // Check path components and environment suffixes, without matching names like TokenParser.cs.
    [GeneratedRegex(@"(?:^|[\\/\s._-])(?:secrets?|credentials?|tokens?|api[-_]?keys?|private[-_]?keys?|service[-_]?account|appsettings|local\.settings)(?:$|[\\/\s._-])",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex SensitivePath();

    [GeneratedRegex(@"代码|源码|源文件|代码库|仓库|项目功能|项目结构|工作区|编译|重构|函数|组件|接口|单元测试|\b(?:source|code|repo|codebase|refactor)\b|[\w\-]+\.(?:cs|xaml|py|tsx?|jsx?|vue|rs|go|java|md)\b", RegexOptions.IgnoreCase)]
    private static partial Regex CodeSubject();

    [GeneratedRegex(@"修改|更改|改(?:动|成|一下|为|进|好|了)|直接(?:改|执行)|按(?:这个|上面)(?:方案)?(?:改|做|执行)|开始执行|完善|修复|实现|重构|更新|补齐|补充|添加|新增|优化|调整|写回|应用|\b(?:fix|edit|implement|refactor|add|improve|update|change|apply|modify)\b", RegexOptions.IgnoreCase)]
    private static partial Regex EditAction();

    [GeneratedRegex(@"项目功能|这个项目[。！!\s]*$|模块|界面|页面|这个问题|这处|报错|单元测试|\b(?:feature|module|bug|tests?)\b", RegexOptions.IgnoreCase)]
    private static partial Regex ProjectChange();

    [GeneratedRegex(@"^(?:继续(?:做|完善|改|修改|优化|执行|实现|处理)?|接着(?:做|改|完善)|按(?:这个|上面)(?:方案)?(?:改|做|执行)|直接(?:改|写回|应用|执行)|开始(?:修改|执行)|continue|proceed|go ahead)[。！!\s]*$", RegexOptions.IgnoreCase)]
    private static partial Regex ContinueEditing();

    [GeneratedRegex(@"先(?:给|看).{0,8}(?:方案|差异|diff)|(?:仅|只)(?:出|生成|预览)(?:一个)?(?:方案|差异|改动)|暂不(?:写回|应用)|预览改动|\bpreview only\b|\bshow (?:the )?diff first\b", RegexOptions.IgnoreCase)]
    private static partial Regex PreviewOnly();

    [GeneratedRegex(@"(?:先|只|仅|仅仅)(?:阅读|看看|看一下|分析|解释|检查)|(?:不要|别|不用|不必)(?:直接)?(?:修改|更改|改|写入|写回|应用|动代码)|不能修改|无需修改|不修改|只读|(?:怎么|如何|怎样).{0,12}(?:改|优化|修复|实现|重构)|\b(?:read.only|(?:do not|don't) (?:edit|modify|change|write)|without changing|explain|how (?:can|do|would))\b", RegexOptions.IgnoreCase)]
    private static partial Regex InspectOnly();
}
