using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;
using static LeysenaAI.ModelStream;

namespace LeysenaAI;

// This opt-in belongs to one connection and endpoint, independent of which model is selected.
internal sealed record CustomBalanceSettings(Guid ConnectionId, string Endpoint, string Path, string Field,
    string Currency, decimal Multiplier)
{
    internal static CustomBalanceSettings For(ModelSettings settings, string path, string field, string currency, decimal multiplier) =>
        new(settings.Id, ToolBinding.Fingerprint(settings), path, field, currency, multiplier);
}

internal static class CustomBalanceReader
{
    internal static bool CanConfigure(ModelSettings settings) => !settings.IsOfficialOpenAI &&
        (settings.Provider == ModelProvider.Compatible || settings.Preset is null or { Id: "custom" } ||
         settings.BaseUrl.TrimEnd('/') != settings.Preset.BaseUrl);

    internal static bool Supports(ModelSettings settings) => settings.CustomBalance != null && Validate(settings, out _) == null;

    // Only allow a root-relative route, with no query, credentials, escape sequences or path traversal.
    // Resolve against the selected origin again on every request, including after loading from disk.
    internal static string? Validate(ModelSettings settings, out Uri? endpoint)
    {
        endpoint = null;
        if (settings.CustomBalance is not { } config || !settings.IsConnectionValid || !CanConfigure(settings) ||
            !ModelSettings.TryGetAddress(settings.BaseUrl, out var address) ||
            config.ConnectionId != settings.Id || config.Endpoint != ToolBinding.Fingerprint(settings))
            return "请在模型中心为当前地址和协议重新设置余额查询。";
        if (config.Path is not { Length: >= 2 and <= 256 } path || path[0] != '/' ||
            path.Contains("//") || path.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('/' or '_' or '-' or '.')) ||
            path.Split('/').Any(part => part is "." or ".." || part.Length > 64 || part.StartsWith("sk-", StringComparison.OrdinalIgnoreCase)) ||
            !Uri.TryCreate(address, path, out var target) || target.Scheme != address.Scheme ||
            target.IdnHost != address.IdnHost || target.Port != address.Port || target.UserInfo.Length != 0 ||
            target.AbsolutePath != path || target.Query.Length != 0 || target.Fragment.Length != 0)
            return "接口路径须以 / 开头，如 /api/user/self。请勿填写域名、参数或密钥。";
        if (config.Field is not { Length: >= 1 and <= 128 } field ||
            field.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('_' or '-' or '.')) ||
            field.Split('.') is not { Length: <= 16 } parts || parts.Any(part => part.Length == 0))
            return "请输入用点分隔的 JSON 余额字段，如 data.balance 或 data.0.balance。";
        var key = settings.ResolveKey();
        if (key.Length > 0 && (path.Contains(key, StringComparison.Ordinal) || field.Contains(key, StringComparison.Ordinal)))
            return "请勿在接口路径或余额字段中填写密钥。";
        if (config.Currency is not ("CNY" or "USD" or "credits") || config.Multiplier <= 0)
            return "请选择余额单位，并填写大于 0 的换算乘数。";
        endpoint = target;
        return null;
    }

    internal static async Task<ProviderBalance> ReadDetailsAsync(ModelSettings settings, WorkspaceStore store, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (Validate(settings, out var endpoint) is { } reason) throw new AssistantException(reason);
        var key = settings.ResolveKey();
        if (key.Length == 0 || key.Any(c => c is < '!' or > '~'))
            throw new AssistantException("请先为当前连接填写有效的 API 密钥。");

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(12));
        try
        {
            using var lease = store.Network.Open();
            using var request = new HttpRequestMessage(HttpMethod.Get, endpoint);
            ModelClient.AddAuthentication(request, settings.Provider, key);
            request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            // The workspace model client has automatic redirects and cookies disabled.
            using var response = await lease.Http.Models.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
            if (!response.IsSuccessStatusCode)
                throw new AssistantException(response.StatusCode switch
                {
                    >= HttpStatusCode.MultipleChoices and < HttpStatusCode.BadRequest => "已阻止余额接口跳转，请填写同一服务的最终路径。",
                    HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden => "当前连接的 API 密钥无权查询此余额。",
                    HttpStatusCode.NotFound => "未找到余额接口，请检查路径是否从域名根目录开始。",
                    HttpStatusCode.TooManyRequests => "余额查询过于频繁，请稍后再试。",
                    _ => $"余额查询失败（HTTP {(int)response.StatusCode}）。"
                }, response.StatusCode);
            byte[] bytes;
            try { bytes = await ModelClient.ReadBoundedAsync(response, 128 * 1024, deadline.Token); }
            catch (AssistantException) { throw new AssistantException("余额接口响应过大，请检查接口路径。"); }
            deadline.Token.ThrowIfCancellationRequested();
            using var document = JsonDocument.Parse(bytes, new JsonDocumentOptions { MaxDepth = 16, AllowDuplicateProperties = false });
            return ReadAmount(document.RootElement, settings.CustomBalance!);
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        { throw new AssistantException("查询余额超时，请稍后重试。"); }
        catch (Exception error) when (error is HttpRequestException or IOException or ObjectDisposedException)
        { throw new AssistantException("无法连接余额查询服务，请检查网络和代理。"); }
        catch (Exception error) when (error is JsonException or FormatException or ArgumentException or OverflowException)
        { throw new AssistantException("余额响应格式无效，请核对接口路径、字段和换算乘数。"); }
    }

    private static ProviderBalance ReadAmount(JsonElement root, CustomBalanceSettings config)
    {
        if (Property(root, "error").ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null or JsonValueKind.False) ||
            Property(root, "success").ValueKind == JsonValueKind.False || Property(root, "status").ValueKind == JsonValueKind.False ||
            Property(root, "code") is { ValueKind: JsonValueKind.Number or JsonValueKind.String } code &&
            code.ToString() is not ("0" or "200" or "OK" or "success"))
            throw new AssistantException("余额接口返回错误，请核对查询权限和接口路径。");

        var value = root;
        foreach (var part in config.Field.Split('.'))
            value = value.ValueKind == JsonValueKind.Array && int.TryParse(part, NumberStyles.None,
                CultureInfo.InvariantCulture, out var index) && index < value.GetArrayLength()
                ? value[index] : Property(value, part);

        if (value.ValueKind is not (JsonValueKind.Number or JsonValueKind.String) ||
            value.ToString() is not { Length: > 0 and <= 48 } text ||
            !decimal.TryParse(text, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint | NumberStyles.AllowExponent,
                CultureInfo.InvariantCulture, out var amount))
            throw new AssistantException("未读取到数值余额，请核对 JSON 字段路径。");
        var result = amount * config.Multiplier;
        var display = result.ToString("0.00##########################", CultureInfo.InvariantCulture);
        return new(config.Currency switch { "CNY" => "¥" + display, "USD" => "$" + display, _ => display + " 积分" });
    }
}

internal sealed partial class WorkspaceSession
{
    internal Task<ProviderBalance> PreviewBalanceAsync(ModelSettings settings, CancellationToken token) =>
        CustomBalanceReader.ReadDetailsAsync(settings, _store, token);
}
