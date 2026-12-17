using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Web;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace LeysenaAI;

// Public desktop client. Each attempt has its own loopback listener, state, nonce and PKCE verifier.
internal sealed class ChatGptAuthorization
{
    internal const string Issuer = "https://auth.openai.com";
    internal const string TokenUrl = Issuer + "/api/accounts/oauth/token";
    internal const string DirectScope = "chatgpt.tokens.use.direct";
    private const string NewClient = "dynamic_agent_client";
    private const string CallbackPath = "/auth/callback";
    private readonly string _state = RandomValue();
    private readonly string _nonce = RandomValue();
    private readonly string _verifier = RandomValue();
    private string _redirect = "";

    private static string RandomValue() => Base64UrlEncoder.Encode(RandomNumberGenerator.GetBytes(32));

    internal async Task<(string Client, FormUrlEncodedContent Form)> AuthorizeAsync(
        string hostId, ChatGptAccount? existing, CancellationToken token, Action<Uri>? openBrowser, bool showUsage = false)
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start(5);
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        _redirect = $"http://127.0.0.1:{port}{CallbackPath}";
        var query = new Dictionary<string, string>
        {
            ["client_id"] = existing?.ClientId ?? NewClient, ["ext_agent_host_id"] = hostId,
            ["response_type"] = "code", ["redirect_uri"] = _redirect,
            ["scope"] = "openid profile email offline_access resource.invoke " + DirectScope,
            ["resource"] = ModelSettings.OpenAiBase, ["state"] = _state, ["nonce"] = _nonce,
            ["code_challenge_method"] = "S256",
            ["code_challenge"] = Base64UrlEncoder.Encode(SHA256.HashData(Encoding.ASCII.GetBytes(_verifier)))
        };
        if (existing == null) query["agent_name_hint"] = "LeysenaAI";
        else if (existing.SignedIn && !existing.Granted) query["prompt"] = "consent";
        // Omit optional account hints from the browser command line. Verify the returning subject instead.
        var url = new Uri(Issuer + "/api/accounts/authorize?" + string.Join("&",
            query.Select(x => x.Key + "=" + Uri.EscapeDataString(x.Value))));
        if (openBrowser != null) openBrowser(url);
        else Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true })?.Dispose();

        while (true)
        {
            using var client = await listener.AcceptTcpClientAsync(token);
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
            deadline.CancelAfter(TimeSpan.FromSeconds(3));
            System.Collections.Specialized.NameValueCollection? values = null;
            try
            {
                var stream = client.GetStream();
                values = await ReadCallbackAsync(stream, port, deadline.Token);
                var text = values != null
                    ? "授权结果已送达，请返回 LeysenaAI 查看登录状态。现在可以关闭此页面。"
                    : "该请求与当前登录不匹配，请返回 LeysenaAI。";
                var html = "<!DOCTYPE html><meta charset=utf-8><title>LeysenaAI</title><h2>LeysenaAI</h2><p>" + text + "</p>";
                // Keep the existing system-browser session. The fixed destination receives no
                // authorization code, token, user identifier, query string or callback referrer.
                var forward = showUsage && values != null && values["error"] == null && !string.IsNullOrWhiteSpace(values["code"]);
                var status = values == null ? "400 Bad Request" :
                    forward ? "303 See Other\r\nLocation: " + OpenAiPlatform.Url("plan") : "200 OK";
                var response = $"HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\n" +
                    "Referrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'\r\nConnection: close\r\n\r\n" + html;
                await stream.WriteAsync(Encoding.UTF8.GetBytes(response), deadline.Token);
            }
            catch (IOException) { }
            catch (OperationCanceledException) when (!token.IsCancellationRequested) { }
            if (values == null) continue;
            if (values["error"] != null)
                throw new AssistantException(values["error"] == "access_denied" ? "已取消 ChatGPT 授权，原连接保持不变。" : "ChatGPT 授权未完成，请重新登录。");
            var id = values["client_id"] ?? existing?.ClientId;
            if (string.IsNullOrWhiteSpace(id) || id.Length > 512 || id == NewClient ||
                existing != null && id != existing.ClientId || string.IsNullOrWhiteSpace(values["code"]))
                throw new AssistantException("ChatGPT 授权信息不完整或与所选账号不匹配。");
            return (id, new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "authorization_code", ["client_id"] = id, ["code"] = values["code"]!,
                ["code_verifier"] = _verifier, ["redirect_uri"] = _redirect, ["resource"] = ModelSettings.OpenAiBase
            }));
        }
    }

    private async Task<System.Collections.Specialized.NameValueCollection?> ReadCallbackAsync(NetworkStream stream, int port, CancellationToken token)
    {
        var bytes = new byte[16384];
        var count = 0;
        while (count < bytes.Length)
        {
            var n = await stream.ReadAsync(bytes.AsMemory(count), token);
            if (n == 0) return null;
            count += n;
            if (bytes.AsSpan(0, count).IndexOf("\r\n\r\n"u8) >= 0) break;
        }
        var lines = Encoding.ASCII.GetString(bytes, 0, count).Split("\r\n");
        var request = lines[0].Split(' ');
        if (count == bytes.Length || request.Length != 3 || request[0] != "GET" ||
            !request[1].StartsWith(CallbackPath + "?", StringComparison.Ordinal) ||
            !lines.Contains($"Host: 127.0.0.1:{port}", StringComparer.OrdinalIgnoreCase)) return null;
        var values = HttpUtility.ParseQueryString(request[1][CallbackPath.Length..]);
        return values["state"] == _state ? values : null;
    }

    internal async Task<(string Subject, string Email)> VerifyAsync(string idToken, string client, string jwks, ChatGptAccount? existing)
    {
        var keys = new JsonWebKeySet(jwks).GetSigningKeys();
        var result = await new JsonWebTokenHandler().ValidateTokenAsync(idToken, new TokenValidationParameters
        {
            RequireSignedTokens = true, ValidateIssuerSigningKey = true, IssuerSigningKeys = keys,
            ValidAlgorithms = [SecurityAlgorithms.RsaSha256, SecurityAlgorithms.EcdsaSha256],
            ValidateIssuer = true, ValidIssuer = Issuer, ValidateAudience = true, ValidAudience = client,
            IgnoreTrailingSlashWhenValidatingAudience = false, RequireExpirationTime = true, ValidateLifetime = true,
            ClockSkew = TimeSpan.FromSeconds(30), IncludeTokenOnFailedValidation = false, LogValidationExceptions = false
        });
        if (!result.IsValid || result.SecurityToken is not JsonWebToken jwt ||
            !jwt.TryGetPayloadValue<string>("nonce", out var nonce) || nonce != _nonce ||
            string.IsNullOrWhiteSpace(jwt.Subject) || existing != null && existing.Subject != jwt.Subject ||
            (jwt.TryGetPayloadValue<string>("azp", out var azp) ? azp != client : jwt.Audiences.Count() != 1))
            throw new AssistantException("ChatGPT 身份校验未通过，请使用所选账号重新登录。");
        return (jwt.Subject, jwt.TryGetPayloadValue<string>("email", out var email) ? email : "");
    }
}
