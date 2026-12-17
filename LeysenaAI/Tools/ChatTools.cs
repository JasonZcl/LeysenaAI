using System.Diagnostics.CodeAnalysis;
using System.IO;
using System.Text.Json.Serialization;

namespace LeysenaAI;

public enum ChatTool { None, Search, Analyze, Auto, Image, Voice }

internal static class ChatTools
{
    internal const string ImageModel = "gpt-image-2.6-flare";
    public static string Label(this ChatTool tool) => tool switch
    {
        ChatTool.Search => "联网搜索",
        ChatTool.Analyze => "数据分析",
        ChatTool.Auto => "智能工具",
        ChatTool.Image => "绘图与编辑",
        ChatTool.Voice => "实时语音",
        _ => ""
    };
}

public sealed record WebCitation(string Title, string Url)
{
    public static bool TryUri(string? url, [NotNullWhen(true)] out Uri? uri) =>
        Uri.TryCreate(url, UriKind.Absolute, out uri) && uri.Scheme is "http" or "https" &&
        uri.UserInfo.Length == 0 && !string.IsNullOrEmpty(uri.Host);
    [JsonIgnore] public string Host => TryUri(Url, out var uri) ? uri.IdnHost : "";
}

public sealed record SandboxFile(Guid Connection, string BaseUrl, string Container, string FileId, string Name)
{
    private static bool SafeId(string? id) => id is { Length: > 0 and <= 200 } &&
        id.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-');
    [JsonIgnore] public bool Valid => SafeId(Container) && SafeId(FileId) && Name is { Length: > 0 and <= 240 } &&
        Path.GetFileName(Name) == Name && Name.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 && Name is not "." and not "..";
}
