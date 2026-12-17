using System.ComponentModel;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using static LeysenaAI.ModelStream;

namespace LeysenaAI;

internal sealed record ChatGptAccount(Guid Id, string ClientId, string Subject, string Email,
    string Access, string Refresh, string Identity, string Scopes, DateTimeOffset Expires, DateTimeOffset RefreshAfter)
{
    [JsonIgnore] internal Guid SessionId { get; } = Guid.NewGuid();
    [JsonIgnore] internal bool SignedIn => !string.IsNullOrEmpty(Access);
    [JsonIgnore] internal bool Granted => SignedIn && Scopes.Split(' ').Contains(ChatGptAuthorization.DirectScope);
    [JsonIgnore] public string Label => (Email.Length > 0 ? Email : "ChatGPT") + " · " + Id.ToString("N")[..6] +
        (!SignedIn ? " · 已退出" : !Granted ? " · 未授权会员" : "");
    internal ChatGptAccount SignedOut() => this with
    {
        Access = "", Refresh = "", Identity = "", Scopes = "", Expires = default, RefreshAfter = default
    };
    public override string ToString() => "ChatGPT account";
}

internal sealed record ChatGptVault(string HostId, ChatGptAccount[] Accounts);
internal sealed record ChatGptModel(string Id, string Name);

internal sealed partial class WorkspaceStore
{
    private string ChatGptPath => Path.Combine(_root, "chatgpt-session.bin");
    private static readonly byte[] ChatGptEntropy = "LeysenaAI/chatgpt-session/v1"u8.ToArray();

    internal ChatGptVault? LoadChatGpt()
    {
        if (!File.Exists(ChatGptPath)) return null;
        var clear = ProtectedData.Unprotect(File.ReadAllBytes(ChatGptPath), ChatGptEntropy, DataProtectionScope.CurrentUser);
        try
        {
            var vault = JsonSerializer.Deserialize<ChatGptVault>(clear, JsonOptions);
            if (vault is not { HostId.Length: > 0, Accounts: not null } || !vault.HostId.StartsWith("urn:uuid:", StringComparison.Ordinal) ||
                !Guid.TryParse(vault.HostId[9..], out _) || vault.Accounts.Any(a => a == null || a.Id == Guid.Empty ||
                    string.IsNullOrWhiteSpace(a.ClientId) || string.IsNullOrWhiteSpace(a.Subject) ||
                    a.Email == null || a.Scopes == null || a.Refresh == null || a.Access == null))
                throw new InvalidDataException();
            return vault;
        }
        finally { CryptographicOperations.ZeroMemory(clear); }
    }

    internal void SaveChatGpt(ChatGptVault vault)
    {
        var clear = JsonSerializer.SerializeToUtf8Bytes(vault, JsonOptions);
        try
        {
            var encrypted = ProtectedData.Protect(clear, ChatGptEntropy, DataProtectionScope.CurrentUser);
            var temp = ChatGptPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllBytes(temp, encrypted);
                File.Move(temp, ChatGptPath, true);
            }
            finally { TryRemoveTemporaryFile(temp); }
        }
        finally { CryptographicOperations.ZeroMemory(clear); }
    }
}

internal sealed class ChatGptAccounts
{
    private readonly WorkspaceStore _store;
    private readonly SemaphoreSlim _write = new(1, 1);
    private ChatGptVault? _vault;
    private readonly bool _unreadable;
    private readonly Dictionary<Guid, (PlanQuotaSnapshot Snapshot, bool Website)> _readings = [];
    private readonly Dictionary<Guid, DateTimeOffset> _nextCatalogCheck = [];
    private readonly HashSet<Guid> _catalogHasQuota = [];
    internal IReadOnlyList<ChatGptAccount> All => _vault?.Accounts ?? [];
    internal ChatGptAccount? Find(Guid id) => All.FirstOrDefault(a => a.Id == id);
    private const string LoginAgain = "请在「模型中心」重新登录 ChatGPT，并允许使用会员额度。";
    private const string StorageError = "无法读取或保存 ChatGPT 授权，请检查当前 Windows 用户和工作区权限。";

    internal ChatGptAccounts(WorkspaceStore store)
    {
        _store = store;
        try { _vault = store.LoadChatGpt(); }
        catch (Exception e) when (WorkspaceStore.IsReadError(e) || e is CryptographicException) { _unreadable = true; }
    }

    private void Save(ChatGptVault next)
    {
        if (_unreadable) throw new AssistantException(StorageError);
        _store.SaveChatGpt(next);
        _vault = next;
    }

    private void Replace(ChatGptAccount account)
    {
        var previous = Find(account.Id);
        var existing = All.Where(a => a.Id != account.Id).Append(account).ToArray();
        Save(_vault! with { Accounts = existing });
        if (!account.Granted || previous?.SessionId != account.SessionId)
        {
            _readings.Remove(account.Id);
            _nextCatalogCheck.Remove(account.Id);
            _catalogHasQuota.Remove(account.Id);
        }
    }

    internal (PlanQuotaSnapshot Snapshot, bool Website)? Reading(Guid id) =>
        Find(id)?.Granted == true && _readings.TryGetValue(id, out var reading) ? reading : null;

    internal void ObserveQuota(Guid id, string access, HttpResponseMessage response, bool catalog = false)
    {
        if (Find(id) is not { Granted: true } account || account.Access != access) return;
        var now = DateTimeOffset.UtcNow;
        var reading = PlanResponseQuota.Parse(response, now);
        // A successful catalog without plan metadata cannot be used as a polling endpoint.
        if (catalog && response.IsSuccessStatusCode)
        {
            _nextCatalogCheck[id] = reading == null ? DateTimeOffset.MaxValue : now.AddMinutes(5);
            if (reading == null) _catalogHasQuota.Remove(id);
            else _catalogHasQuota.Add(id);
        }
        if (reading != null)
            _readings[id] = (reading with { Email = account.Email }, false);
    }

    internal void RememberWebsite(ChatGptAccount account, PlanQuotaSnapshot reading)
    {
        if (Find(account.Id) is not { Granted: true } current || current.SessionId != account.SessionId ||
            reading.Email.Length == 0 || !reading.Email.Equals(current.Email, StringComparison.OrdinalIgnoreCase)) return;
        if (Reading(account.Id) is { Website: false } direct && reading.FetchedAt - direct.Snapshot.FetchedAt < TimeSpan.FromMinutes(1))
            return;
        _readings[account.Id] = (reading, true);
    }

    internal void ClearWebsite(Guid id)
    {
        if (Reading(id) is { Website: true }) _readings.Remove(id);
    }

    internal bool NeedsQuotaCheck(Guid id) => Find(id)?.Granted == true &&
        DateTimeOffset.UtcNow >= _nextCatalogCheck.GetValueOrDefault(id);

    internal bool CatalogHasQuota(Guid id) => _catalogHasQuota.Contains(id);

    internal async Task CheckQuotaAsync(Guid id, CancellationToken token, bool manual = false)
    {
        if (!NeedsQuotaCheck(id) && !(manual && CatalogHasQuota(id))) return;
        _nextCatalogCheck[id] = DateTimeOffset.UtcNow.AddMinutes(5);
        try { await ModelsAsync(id, token); }
        catch (Exception error) when (error is AssistantException or OperationCanceledException) { }
    }

    private async Task<T> ProtectedAsync<T>(Func<HttpClient, CancellationToken, Task<T>> operation, CancellationToken token,
        int seconds = 25)
    {
        if (_unreadable) throw new AssistantException(StorageError);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(seconds));
        using var lease = _store.Network.Open();
        try { return await operation(lease.Http.Models, deadline.Token); }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        { throw new AssistantException("ChatGPT 连接超时，请检查网络代理或重新登录。"); }
        catch (Win32Exception) { throw new AssistantException("无法打开系统浏览器，请检查默认浏览器设置。"); }
        catch (Exception e) when (e is HttpRequestException or System.Net.Sockets.SocketException)
        { throw new AssistantException("无法连接 ChatGPT，请检查浏览器、网络代理及本机回调端口。"); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or CryptographicException)
        { throw new AssistantException(StorageError); }
        catch (Exception e) when (e is JsonException or ArgumentException or FormatException or InvalidOperationException
            or Microsoft.IdentityModel.Tokens.SecurityTokenException)
        { throw new AssistantException("ChatGPT 授权响应无效，未接受新的凭据。"); }
    }

    // The browser wait takes no lock. An existing session remains usable if consent is declined.
    internal Task<ChatGptAccount> SignInAsync(Guid? selected, CancellationToken token, Action<Uri>? openBrowser = null,
        bool showUsage = false) =>
        ProtectedAsync(async (http, ct) =>
        {
            if (_vault == null) Save(new ChatGptVault("urn:uuid:" + Guid.NewGuid(), []));
            var prior = selected.HasValue ? Find(selected.Value) ?? throw new AssistantException(LoginAgain) : null;
            var login = new ChatGptAuthorization();
            var (client, form) = await login.AuthorizeAsync(_vault!.HostId, prior, ct, openBrowser, showUsage);
            using var payload = form;
            using var result = await PostTokenAsync(http, form, ct);
            var root = result.RootElement;
            if (Text(root, "id_token") is not { Length: > 0 } identity)
                throw new AssistantException("ChatGPT 登录未完成，请从模型中心重新发起授权。");
            var metadata = await MetadataAsync(http, ct);
            var keys = await GetJsonAsync(http, Endpoint(metadata, "jwks_uri"), ct);
            var (subject, email) = await login.VerifyAsync(identity, client, keys.GetRawText(), prior);
            await _write.WaitAsync(ct);
            try
            {
                var registered = All.FirstOrDefault(a => a.ClientId == client);
                if (registered != null && registered.Subject != subject) throw new AssistantException("授权账号不匹配。");
                var account = new ChatGptAccount(registered?.Id ?? Guid.NewGuid(), client, subject, email,
                    "", "", identity, "", default, default);
                account = Tokens(account, root, false);
                ct.ThrowIfCancellationRequested();
                Replace(account);
                return account;
            }
            finally { _write.Release(); }
        }, token, 240);

    private static ChatGptAccount Tokens(ChatGptAccount current, JsonElement result, bool refresh)
    {
        var now = DateTimeOffset.UtcNow;
        var seconds = ApiPricing.Number(result, "expires_in");
        if (Text(result, "access_token") is not { Length: > 0 } access || access.Any(char.IsWhiteSpace) ||
            !string.Equals(Text(result, "token_type"), "Bearer", StringComparison.OrdinalIgnoreCase) ||
            seconds is not (>= 1 and <= 86400))
            throw new AssistantException("未取得有效的 ChatGPT 授权。" + LoginAgain);
        var replacement = Text(result, "refresh_token") ?? "";
        if (refresh && replacement.Length == 0) throw new AssistantException(LoginAgain);
        var earliest = Property(result, "earliest_refresh_at");
        var after = earliest.ValueKind == JsonValueKind.Number && earliest.TryGetInt64(out var epoch) && epoch is > 0 and < 253402300800
            ? DateTimeOffset.FromUnixTimeSeconds(epoch)
            : earliest.ValueKind == JsonValueKind.String && earliest.TryGetDateTimeOffset(out var date) ? date : now;
        return current with { Access = access, Refresh = replacement, Expires = now.AddSeconds(seconds.Value),
            Scopes = Text(result, "scope") ?? (refresh ? current.Scopes : ""), RefreshAfter = after };
    }

    internal Task<string> AccessAsync(Guid id, CancellationToken token) => ProtectedAsync(async (http, ct) =>
    {
        await _write.WaitAsync(ct);
        try
        {
            var account = Find(id);
            if (account?.Granted != true) throw new AssistantException(LoginAgain);
            var now = DateTimeOffset.UtcNow;
            if (account.Expires > now.AddMinutes(2) || account.RefreshAfter > now && account.Expires > now) return account.Access;
            if (account.Refresh.Length == 0) throw new AssistantException(LoginAgain);
            using var form = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "refresh_token", ["client_id"] = account.ClientId,
                ["refresh_token"] = account.Refresh, ["resource"] = ModelSettings.OpenAiBase
            });
            using var document = await PostTokenAsync(http, form, ct);
            var root = document.RootElement;
            var error = Text(root, "error") ?? Text(Property(root, "error"), "code");
            if (error is "invalid_grant" or "invalid_refresh_token" or "token_expired" or "refresh_token_expired"
                or "refresh_token_invalidated" or "refresh_token_reused")
            {
                Replace(account.SignedOut());
                throw new AssistantException(LoginAgain);
            }
            if (error != null) throw new AssistantException("ChatGPT 暂时无法续期，请稍后重试。");
            var next = Tokens(account, root, true);
            Replace(next);
            if (!next.Granted) throw new AssistantException(LoginAgain);
            return next.Access;
        }
        finally { _write.Release(); }
    }, token);

    internal Task<bool> SignOutAsync(Guid id, CancellationToken token) => ProtectedAsync(async (http, ct) =>
    {
        await _write.WaitAsync(ct);
        try
        {
            var account = Find(id) ?? throw new AssistantException(LoginAgain);
            try
            {
                if (account.Refresh.Length == 0) return true;
                for (var attempt = 0; attempt < 2; attempt++)
                {
                    try
                    {
                        if (attempt > 0) await Task.Delay(450, ct);
                        var metadata = await MetadataAsync(http, ct);
                        using var form = new FormUrlEncodedContent(new Dictionary<string, string>
                        {
                            ["token"] = account.Refresh, ["token_type_hint"] = "refresh_token", ["client_id"] = account.ClientId
                        });
                        using var response = await http.PostAsync(Endpoint(metadata, "revocation_endpoint"), form, ct);
                        if (response.StatusCode == HttpStatusCode.OK) return true;
                        if ((int)response.StatusCode < 500) break;
                    }
                    catch (Exception e) when (e is HttpRequestException or IOException or JsonException or AssistantException) { }
                }
                return false;
            }
            catch (OperationCanceledException) { return false; }
            finally { Replace(account.SignedOut()); }
        }
        finally { _write.Release(); }
    }, token, 12);

    private static string Endpoint(JsonElement metadata, string name)
    {
        if (Text(metadata, "issuer") != ChatGptAuthorization.Issuer ||
            !Uri.TryCreate(Text(metadata, name), UriKind.Absolute, out var uri) ||
            uri.Scheme != "https" || uri.IdnHost != "auth.openai.com" || !uri.IsDefaultPort || uri.UserInfo.Length != 0)
            throw new AssistantException("OpenAI 身份服务地址校验失败。");
        return uri.AbsoluteUri;
    }

    private static Task<JsonElement> MetadataAsync(HttpClient http, CancellationToken token) =>
        GetJsonAsync(http, ChatGptAuthorization.Issuer + "/.well-known/openid-configuration", token);

    private static async Task<JsonElement> GetJsonAsync(HttpClient http, string url, CancellationToken token)
    {
        using var response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, token);
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await ModelClient.ReadBoundedAsync(response, 512 * 1024, token));
        return doc.RootElement.Clone();
    }

    private static async Task<JsonDocument> PostTokenAsync(HttpClient http, HttpContent form, CancellationToken token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, ChatGptAuthorization.TokenUrl) { Content = form };
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
        var doc = JsonDocument.Parse(await ModelClient.ReadBoundedAsync(response, 128 * 1024, token));
        if (!response.IsSuccessStatusCode && Property(doc.RootElement, "error").ValueKind is not (JsonValueKind.String or JsonValueKind.Object))
        {
            doc.Dispose();
            throw new AssistantException($"ChatGPT 授权服务返回 HTTP {(int)response.StatusCode}，请稍后重试。");
        }
        return doc;
    }

    internal async Task<IReadOnlyList<ChatGptModel>> ModelsAsync(Guid id, CancellationToken token)
    {
        var catalog = await CatalogAsync(id, token);
        return catalog.Models.Select(model => new ChatGptModel(model, catalog.PlanNames![model])).ToArray();
    }

    internal Task<ModelDirectory> CatalogAsync(Guid id, CancellationToken token) =>
        ProtectedAsync<ModelDirectory>(async (http, ct) =>
        {
            var access = await AccessAsync(id, ct);
            using var request = new HttpRequestMessage(HttpMethod.Get, ModelSettings.OpenAiBase + "/models");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", access);
            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            ObserveQuota(id, access, response, catalog: true);
            if (!response.IsSuccessStatusCode)
                throw new AssistantException($"ChatGPT 会员模型列表返回 HTTP {(int)response.StatusCode}，请核对会员授权。", response.StatusCode);
            using var doc = JsonDocument.Parse(await ModelClient.ReadBoundedAsync(response, 2 * 1024 * 1024, ct));
            var list = Property(doc.RootElement, "models");
            if (list.ValueKind != JsonValueKind.Array) throw new AssistantException("未取得 ChatGPT 会员模型目录。");
            var names = new Dictionary<string, string>(ModelAvailability.IdComparer);
            var excluded = new HashSet<string>(ModelAvailability.IdComparer);
            var now = DateTimeOffset.UtcNow;
            foreach (var item in list.EnumerateArray())
            {
                var slug = Text(item, "slug")?.Trim();
                if (!ModelSettings.IsModelName(slug)) continue;
                if (!string.Equals(Text(item, "visibility"), "list", StringComparison.OrdinalIgnoreCase) ||
                    ModelAvailability.IsUnavailable(item, now))
                    excluded.Add(slug);
                else
                    names.TryAdd(slug, Text(item, "display_name") ?? slug);
            }
            foreach (var slug in excluded) names.Remove(slug);
            return new ModelDirectory(names.Keys.ToArray(), Excluded: excluded, PlanNames: names);
        }, token);
}
