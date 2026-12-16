using System.Diagnostics.CodeAnalysis;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows.Media.Imaging;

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

internal sealed partial class ModelClient
{
    public Task<byte[]> CreateImageAsync(ModelSettings settings, ChatMessage request, ModelExchange exchange, CancellationToken token) =>
        WithDeadlineAsync(TimeSpan.FromMinutes(6), token, async ct =>
        {
            var key = settings.ResolveKey();
            var edit = request.Images.Count != 0;
            var gemini = settings.Provider == ModelProvider.Gemini;
            var service = settings.Service();
            var route = service switch
            {
                "gemini" => $"/models/{Uri.EscapeDataString(GeminiModelName(settings.Model))}:generateContent",
                "openrouter" => "/images",
                "qwen" or "siliconflow" or "doubao" or "glm" => "/images/generations",
                _ => edit ? "/images/edits" : "/images/generations"
            };
            using var message = CreateRequest(settings, route, key);
            if (gemini)
            {
                var parts = ContentParts(new InputMessage("user", request.Text, request.Images), ModelProvider.Gemini);
                message.Content = new ByteArrayContent(JsonSerializer.SerializeToUtf8Bytes(new
                {
                    contents = new[] { new { role = "user", parts } },
                    generationConfig = new { responseModalities = new[] { "TEXT", "IMAGE" } }
                }, RequestJson));
                message.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            }
            else if (!edit || service is not ("openai" or "custom"))
            {
                var body = await Task.Run(() => ImageBody(settings, request), ct);
                message.Content = new ByteArrayContent(JsonSerializer.SerializeToUtf8Bytes(body, RequestJson));
                message.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            }
            else
            {
                var form = new MultipartFormDataContent();
                message.Content = form;
                form.Add(new StringContent(settings.Model), "model");
                form.Add(new StringContent(request.Text), "prompt");
                form.Add(new StringContent("png"), "output_format");
                form.Add(new StringContent("medium"), "quality");
                var index = 0;
                foreach (var image in request.Images)
                {
                    var file = new ByteArrayContent(image.Data);
                    file.Headers.ContentType = new MediaTypeHeaderValue(image.MediaType);
                    var ext = image.MediaType == "image/png" ? "png" : "jpg";
                    form.Add(file, "image[]", $"source-{++index}.{ext}");
                }
            }
            using var lease = Network.Open();
            using var response = await lease.Http.Models.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!response.IsSuccessStatusCode) throw await CreateHttpErrorAsync(response, key, ct);
            try
            {
                var data = await ReadBoundedAsync(response, 32 * 1024 * 1024, ct);
                using var json = await Task.Run(() => JsonDocument.Parse(data), ct);
                var root = json.RootElement;
                exchange.Observe(root);
                var encoded = ImageData(root, gemini);
                byte[]? downloaded = null;
                if (encoded.ValueKind != JsonValueKind.String)
                {
                    var items = ModelStream.Property(root, service == "siliconflow" ? "images" : "data");
                    if (items.ValueKind != JsonValueKind.Array || items.GetArrayLength() == 0 ||
                        !WebCitation.TryUri(ModelStream.Text(items[0], "url"), out var url))
                        throw ServiceError(root, key, settings.IsOfficialOpenAI) ??
                            new AssistantException("接口没有返回图片，请检查绘图模型、服务权限和提示词。");
                    downloaded = await WebPageReader.DownloadImageAsync(url, lease.Http, ct);
                }
                return await Task.Run(() =>
                {
                    var bytes = downloaded;
                    if (bytes == null && !encoded.TryGetBytesFromBase64(out bytes) || bytes == null || bytes.Length < 24)
                        throw new AssistantException("服务返回了无效的图片。");
                    var png = bytes.AsSpan(0, 8).SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 });
                    if (!png && !(bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff))
                        throw new AssistantException("仅支持 PNG 或 JPEG 图片。");
                    try
                    {
                        using var stream = new MemoryStream(bytes, writable: false);
                        var bitmap = BitmapFrame.Create(stream, BitmapCreateOptions.DelayCreation, BitmapCacheOption.None);
                        if (bitmap.PixelWidth is <= 0 or > 8192 || bitmap.PixelHeight is <= 0 or > 8192 ||
                            (long)bitmap.PixelWidth * bitmap.PixelHeight > 32_000_000)
                            throw new AssistantException("图片尺寸超出限制，请尝试较小的图片。");
                        if (png) return bytes;
                        using var output = new MemoryStream();
                        var encoder = new PngBitmapEncoder();
                        encoder.Frames.Add(bitmap);
                        encoder.Save(output);
                        return output.ToArray();
                    }
                    catch (Exception e) when (e is NotSupportedException or ArgumentException or FileFormatException)
                    {
                        throw new AssistantException("图片文件无法读取，请重试。");
                    }
                }, ct);
            }
            finally { exchange.Finish(); }
        });

    private static object ImageBody(ModelSettings settings, ChatMessage request)
    {
        var service = settings.Service();
        if (settings.ImageIssue(request.Images.Count) is { } issue) throw new AssistantException(issue);
        var body = new Dictionary<string, object> { ["model"] = settings.Model, ["prompt"] = request.Text };
        var images = request.Images.Select(i => $"data:{i.MediaType};base64,{Convert.ToBase64String(i.Data)}").ToArray();
        switch (service)
        {
            case "glm":
                break;
            case "siliconflow":
                body["image_size"] = ModelAvailability.IdComparer.Equals(settings.Model, "Qwen/Qwen-Image") ? "1328x1328" : "1024x1024";
                for (var i = 0; i < images.Length; i++) body[i == 0 ? "image" : $"image{i + 1}"] = images[i];
                break;
            case "minimax":
                body["response_format"] = "b64_json";
                if (images.Length > 0) body["images"] = images.Select(url => new { image_url = url });
                break;
            case "qwen" or "doubao":
                body["response_format"] = "b64_json";
                if (images.Length > 0) body["image"] = images.Length == 1 ? images[0] : images;
                break;
            case "grok":
                body["response_format"] = "b64_json";
                if (images.Length > 0) body["image"] = new { url = images[0], type = "image_url" };
                break;
            case "openrouter":
                if (images.Length > 0) body["input_references"] = images.Select(url => new { type = "image_url", image_url = new { url } });
                body["response_format"] = "b64_json";
                break;
            default:
                body["n"] = 1;
                body["output_format"] = "png";
                body["quality"] = "medium";
                break;
        }
        return body;
    }

    private static JsonElement ImageData(JsonElement root, bool gemini)
    {
        if (!gemini)
            return ModelStream.Property(root, "data") is { ValueKind: JsonValueKind.Array } items && items.GetArrayLength() > 0
                ? ModelStream.Property(items[0], "b64_json") : default;
        if (ModelStream.Property(root, "candidates") is not { ValueKind: JsonValueKind.Array } candidates) return default;
        foreach (var candidate in candidates.EnumerateArray())
        {
            var content = ModelStream.Property(candidate, "content");
            if (ModelStream.Property(content, "parts") is not { ValueKind: JsonValueKind.Array } parts) continue;
            foreach (var part in parts.EnumerateArray())
            {
                if (ModelStream.Property(part, "thought").ValueKind == JsonValueKind.True) continue;
                var data = ModelStream.Property(ModelStream.Property(part, "inlineData"), "data");
                if (data.ValueKind == JsonValueKind.String) return data;
            }
        }
        return default;
    }

    internal Task<byte[]> DownloadSandboxFileAsync(ModelSettings settings, SandboxFile file, CancellationToken token) =>
        WithDeadlineAsync(TimeSpan.FromSeconds(60), token, async ct =>
        {
            if (!file.Valid || settings.Id != file.Connection || settings.BaseUrl != file.BaseUrl ||
                !(settings.Provider == ModelProvider.OpenAI || settings.IsOfficialOpenAI))
                throw new AssistantException("原模型连接已更改，无法下载此文件。");
            var key = settings.ResolveKey();
            using var message = CreateRequest(settings, $"/containers/{file.Container}/files/{file.FileId}/content", key);
            message.Method = HttpMethod.Get;
            using var lease = Network.Open();
            using var response = await lease.Http.Models.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!response.IsSuccessStatusCode)
                throw await CreateHttpErrorAsync(response, key, ct);
            return await ReadBoundedAsync(response, 32 * 1024 * 1024, ct);
        });

    internal static async Task<byte[]> ReadBoundedAsync(HttpResponseMessage response, int limit, CancellationToken token)
    {
        if (response.Content.Headers.ContentLength > limit) throw new AssistantException($"响应超过 {limit / 1024 / 1024} MB，无法下载。");
        using var buffer = new MemoryStream();
        await using var source = await response.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
        var bytes = new byte[81920];
        while (await source.ReadAsync(bytes, token).ConfigureAwait(false) is var count && count > 0)
        {
            if (buffer.Length + count > limit) throw new AssistantException($"响应超过 {limit / 1024 / 1024} MB，无法下载。");
            buffer.Write(bytes, 0, count);
        }
        return buffer.ToArray();
    }
}
