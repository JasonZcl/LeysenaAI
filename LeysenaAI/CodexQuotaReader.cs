using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;

namespace LeysenaAI;

internal sealed class QuotaIdentityException(string message) : Exception(message);

// Only Codex reads its own login. No LeysenaAI token, prompt or project path is sent to it.
internal sealed class CodexQuotaReader
{
    private const string Login = "请先在本机 Codex 使用 ChatGPT 账号登录，再刷新额度。";
    private const string Update = "当前 Codex 无法返回会员额度，请更新 Codex 后重试。";
    private const string Network = "暂时无法获取 Codex 额度，请检查网络和代理后重试。";
    private const string Changed = "当前会员账号或工作区已改变，未提交重置。请刷新额度后核对。";
    private const string RefreshFirst = "额度或可用次数已变化，未提交重置。请先刷新额度。";
    private const string Unconfirmed = "暂时无法确认重置结果。请先刷新额度，避免重复使用重置次数。";
    private const string Redeemed = "额度已重置，暂未读到最新限额。请刷新额度，不要重复重置。";

    internal static Task<(JsonElement Account, JsonElement Limits)> ReadAsync(CancellationToken token,
        ProxySettings? proxy = null) => RunAsync(ReadProtocolAsync, token, proxy, false);

    internal static Task<PlanQuotaSnapshot> ResetAsync(PlanQuotaSnapshot expected, string expectedEmail,
        Guid requestId, CancellationToken token, ProxySettings? proxy = null) =>
        RunAsync((input, output, ct) => ResetProtocolAsync(input, output, expected, expectedEmail, requestId, ct),
            token, proxy, true);

    private static Task<T> RunAsync<T>(Func<TextWriter, TextReader, CancellationToken, Task<T>> operation,
        CancellationToken token, ProxySettings? proxy, bool resetting) => Task.Run(async () =>
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(resetting ? 30 : 15));
        var ct = timeout.Token;
        try
        {
            var file = Candidates().Where(File.Exists).FirstOrDefault(IsTrusted);
            if (file == null)
                throw new AssistantException("未找到签名有效的 Codex，请安装或更新官方 Codex。");
            var start = new ProcessStartInfo(file)
            {
                WorkingDirectory = Environment.SystemDirectory, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8
            };
            start.ArgumentList.Add("app-server"); // default is stdio
            foreach (var setting in new[] { "mcp_servers={}", "plugins={}", "features.plugins=false",
                "features.apps=false", "analytics.enabled=false", "model_provider=\"openai\"" })
            {
                start.ArgumentList.Add("-c");
                start.ArgumentList.Add(setting);
            }
            foreach (var key in new[] { "OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_ACCESS_TOKEN" })
                start.Environment.Remove(key);
            ConfigureProxy(start, proxy);
            ct.ThrowIfCancellationRequested();
            using var child = Process.Start(start) ?? throw new AssistantException(Update);
            try
            {
                child.BeginErrorReadLine(); // Drain diagnostics without logging any account data.
                return await operation(child.StandardInput, child.StandardOutput, ct).WaitAsync(ct);
            }
            finally
            {
                try
                {
                    child.StandardInput.Close();
                    if (!ct.IsCancellationRequested)
                        await child.WaitForExitAsync().WaitAsync(TimeSpan.FromMilliseconds(500));
                }
                catch (Exception e) when (e is TimeoutException or IOException or InvalidOperationException) { }
                finally
                {
                    try { if (!child.HasExited) child.Kill(); }
                    catch (Exception e) when (e is Win32Exception or InvalidOperationException) { }
                }
            }
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            throw new AssistantException(resetting ? Unconfirmed : "读取 Codex 额度超时，请检查网络和代理后重试。");
        }
        catch (Exception e) when (e is IOException or InvalidOperationException or UnauthorizedAccessException
            or Win32Exception or CryptographicException or JsonException)
        {
            token.ThrowIfCancellationRequested();
            throw new AssistantException("无法读取本机 Codex，请检查安装版本和运行权限。");
        }
    }, token);

    private static void ConfigureProxy(ProcessStartInfo start, ProxySettings? proxy)
    {
        if (proxy == null || proxy.Mode == ProxyMode.System) return;
        if (proxy.Mode == ProxyMode.Unavailable)
            throw new AssistantException("代理设置无法读取，请先在「网络代理」修复。");
        if (proxy.Mode == ProxyMode.Custom && (proxy.Username.Length != 0 || proxy.Password.Length != 0))
            throw new AssistantException("Codex 额度同步暂不支持带账号密码的代理，请使用系统代理或无认证代理。");
        var address = proxy.Mode == ProxyMode.Custom ? ProxySettings.Normalize(proxy.Address) : null;
        foreach (var key in new[] { "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY" })
        {
            if (address == null) start.Environment.Remove(key);
            else start.Environment[key] = address;
        }
        start.Environment["NO_PROXY"] = address == null ? "*" : "localhost,127.0.0.1,::1";
    }

    internal static async Task<(JsonElement Account, JsonElement Limits)> ReadProtocolAsync(
        TextWriter input, TextReader output, CancellationToken token)
    {
        var session = new Protocol(input, output, token);
        await session.InitializeAsync();
        return (await session.AccountAsync(), await session.LimitsAsync());
    }

    // Invoked only after the user explicitly confirms spending one earned reset.
    // A fresh preflight, redemption and read-back share the same app-server process.
    internal static async Task<PlanQuotaSnapshot> ResetProtocolAsync(TextWriter input, TextReader output,
        PlanQuotaSnapshot expected, string expectedEmail, Guid requestId, CancellationToken token)
    {
        if (string.IsNullOrWhiteSpace(expectedEmail) || !string.Equals(expectedEmail.Trim(), expected.Email,
            StringComparison.OrdinalIgnoreCase)) throw new QuotaIdentityException(Changed);
        if (requestId == Guid.Empty || !expected.CanRedeemReset(DateTimeOffset.UtcNow))
            throw new AssistantException(RefreshFirst);

        var session = new Protocol(input, output, token);
        await session.InitializeAsync();
        var account = await session.AccountAsync();
        VerifyOwner(account);
        var limits = await session.LimitsAsync();
        var current = PlanQuotaSnapshot.Parse(account, limits, DateTimeOffset.UtcNow);
        if (current.ResetCredits != expected.ResetCredits || current.Plan != expected.Plan ||
            !current.Windows.Where(w => w.Bucket == "codex").Select(w => (w.Minutes, w.ResetsAt))
                .SequenceEqual(expected.Windows.Where(w => w.Bucket == "codex").Select(w => (w.Minutes, w.ResetsAt))))
            throw new AssistantException(RefreshFirst);

        // The account can change while waiting for the online rate-limit read.
        VerifyOwner(await session.AccountAsync());
        var now = DateTimeOffset.UtcNow;
        if (!expected.CanRedeemReset(now) || !current.CanRedeemReset(now)) throw new AssistantException(RefreshFirst);
        token.ThrowIfCancellationRequested();
        string? outcome;
        try
        {
            // Let the service select the next available credit. Details can be absent or capped.
            var result = await session.RequestAsync("account/rateLimitResetCredit/consume",
                new { idempotencyKey = requestId.ToString("D") });
            outcome = ModelStream.Text(result, "outcome");
        }
        catch (Exception e) when (e is IOException or JsonException or InvalidOperationException or AssistantException)
        {
            throw new AssistantException(Unconfirmed);
        }
        switch (outcome)
        {
            case "nothingToReset": throw new AssistantException("暂无可重置的额度周期，本次未扣除重置次数。");
            case "noCredit": throw new AssistantException("当前账号没有可用的重置次数，请刷新额度。");
            case "reset" or "alreadyRedeemed": break;
            default: throw new AssistantException(Unconfirmed);
        }

        try
        {
            var refreshed = await session.LimitsAsync();
            var owner = await session.AccountAsync();
            VerifyOwner(owner);
            return PlanQuotaSnapshot.Parse(owner, refreshed, DateTimeOffset.UtcNow);
        }
        catch (Exception e) when (e is QuotaIdentityException or IOException or JsonException or InvalidOperationException
            or AssistantException or OperationCanceledException)
        {
            throw new AssistantException(Redeemed);
        }

        void VerifyOwner(JsonElement response)
        {
            var user = ModelStream.Property(response, "account");
            if (!string.Equals(ModelStream.Text(user, "email")?.Trim(), expected.Email, StringComparison.OrdinalIgnoreCase)
                || ModelStream.Text(user, "workspaceName") != expected.WorkspaceName)
                throw new QuotaIdentityException(Changed);
        }
    }

    private sealed class Protocol(TextWriter input, TextReader output, CancellationToken token)
    {
        private int _next;

        internal async Task InitializeAsync()
        {
            await RequestAsync("initialize", new { clientInfo = new { name = "leysena_ai", title = "LeysenaAI", version = "1.0" } });
            await input.WriteLineAsync("""{"method":"initialized"}""".AsMemory(), token);
        }

        internal async Task<JsonElement> AccountAsync()
        {
            var account = await RequestAsync("account/read", new { refreshToken = false });
            if (!account.TryGetProperty("account", out var user)) throw new AssistantException(Update);
            if (user.ValueKind != JsonValueKind.Object || ModelStream.Text(user, "type") != "chatgpt")
                throw new QuotaIdentityException(Login);
            return account;
        }

        internal Task<JsonElement> LimitsAsync() => RequestAsync("account/rateLimits/read", new { });

        internal async Task<JsonElement> RequestAsync(string method, object parameters)
        {
            token.ThrowIfCancellationRequested();
            var id = ++_next;
            var request = JsonSerializer.Serialize(new { id, method, @params = parameters });
            await input.WriteLineAsync(request.AsMemory(), token);
            await input.FlushAsync(token);
            while (await output.ReadLineAsync(token) is { } line)
            {
                if (line.Length > 1024 * 1024) break;
                if (string.IsNullOrWhiteSpace(line)) continue;
                using var json = JsonDocument.Parse(line);
                var root = json.RootElement;
                if (root.ValueKind != JsonValueKind.Object || root.TryGetProperty("method", out _) ||
                    !root.TryGetProperty("id", out var number) || number.ValueKind != JsonValueKind.Number ||
                    !number.TryGetInt32(out var responseId) || responseId != id) continue;
                if (root.TryGetProperty("error", out var error) && error.ValueKind == JsonValueKind.Object)
                {
                    if (error.TryGetProperty("code", out var code) && code.ValueKind == JsonValueKind.Number &&
                        code.TryGetInt32(out var value) && value is -32601 or -32602) throw new AssistantException(Update);
                    var message = error.TryGetProperty("message", out var text) && text.ValueKind == JsonValueKind.String
                        ? text.GetString() ?? "" : "";
                    if (message.Contains("not logged in", StringComparison.OrdinalIgnoreCase) ||
                        message.Contains("requires ChatGPT", StringComparison.OrdinalIgnoreCase) ||
                        message.Contains("401 Unauthorized", StringComparison.OrdinalIgnoreCase))
                        throw new QuotaIdentityException(Login);
                    throw new AssistantException(Network);
                }
                if (root.TryGetProperty("result", out var result) && result.ValueKind == JsonValueKind.Object)
                    return result.Clone();
                break;
            }
            throw new AssistantException(Update);
        }
    }

    // Resolve the MSIX package for this user and known npm layouts only. Never run PATH shims.
    private static IEnumerable<string> Candidates()
    {
        if (!OperatingSystem.IsWindows()) yield break;
        var names = new nint[8];
        var buffer = new char[4096];
        int count = names.Length, length = buffer.Length;
        if (GetPackagesByPackageFamily("OpenAI.Codex_2p2nqsd0c76g0", ref count, names, ref length, buffer) == 0)
        {
            foreach (var package in new string(buffer, 0, length).Split('\0', StringSplitOptions.RemoveEmptyEntries))
            {
                var path = new StringBuilder(2048);
                int size = path.Capacity;
                if (GetPackagePathByFullName(package, ref size, path) == 0)
                    yield return Path.Combine(path.ToString(), "app", "resources", "codex.exe");
            }
        }

        var roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        if (!Path.IsPathFullyQualified(roaming)) yield break;
        var npm = Path.Combine(roaming, "npm", "node_modules", "@openai", "codex");
        var arm = RuntimeInformation.OSArchitecture == Architecture.Arm64;
        var target = arm ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
        var native = Path.Combine(npm, "node_modules", "@openai", arm ? "codex-win32-arm64" : "codex-win32-x64");
        foreach (var root in new[] { native, npm })
        {
            yield return Path.Combine(root, "vendor", target, "bin", "codex.exe");
            yield return Path.Combine(root, "vendor", target, "codex", "codex.exe");
        }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int GetPackagesByPackageFamily(string family, ref int count, [Out] nint[] names,
        ref int length, [Out] char[] buffer);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int GetPackagePathByFullName(string name, ref int length, StringBuilder path);

    // Authenticode, no UI or online certificate lookups. Check the publisher as well as the signature.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private sealed class TrustFile
    {
        public int Size = Marshal.SizeOf<TrustFile>();
        public string Path;
        public IntPtr Handle, KnownSubject;
        public TrustFile(string path) => Path = path;
    }

    [StructLayout(LayoutKind.Sequential)]
    private sealed class TrustData
    {
        public int Size = Marshal.SizeOf<TrustData>();
        public IntPtr Policy, Client;
        public int UI = 2, Revocation, Union = 1;
        public IntPtr File;
        public int Action;
        public IntPtr State, Reference;
        public int Flags = 0x1000, Context;
        public IntPtr Signature;
    }

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern int WinVerifyTrust(IntPtr window, [In] ref Guid action, [In] TrustData data);

    private static bool IsTrusted(string file)
    {
        try { return VerifyPublisher(file); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or CryptographicException or Win32Exception)
        {
            // An unavailable or damaged install must not prevent trying another signed candidate.
            return false;
        }
    }

    private static bool VerifyPublisher(string file)
    {
        var action = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
        var data = new TrustData { File = Marshal.AllocHGlobal(Marshal.SizeOf<TrustFile>()) };
        try
        {
            Marshal.StructureToPtr(new TrustFile(file), data.File, false);
            try { if (WinVerifyTrust(new IntPtr(-1), ref action, data) != 0) return false; }
            finally { Marshal.DestroyStructure<TrustFile>(data.File); }
        }
        finally { Marshal.FreeHGlobal(data.File); }
        // X509CertificateLoader reads certificate files, not the Authenticode signer of a PE.
#pragma warning disable SYSLIB0057
        using var certificate = X509Certificate.CreateFromSignedFile(file);
#pragma warning restore SYSLIB0057
        return certificate.Subject.StartsWith("CN=\"OpenAI OpCo, LLC\",", StringComparison.Ordinal);
    }
}
