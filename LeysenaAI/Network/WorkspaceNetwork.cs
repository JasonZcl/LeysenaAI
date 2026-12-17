using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;

namespace LeysenaAI;

internal enum ProxyMode { System, Direct, Custom, Unavailable }

internal sealed record ProxySettings(ProxyMode Mode = ProxyMode.System, string Address = "",
    string Username = "", string Password = "", bool DirectDomestic = false)
{
    internal string Label => Mode switch
    {
        ProxyMode.Direct => "直连",
        ProxyMode.Custom => new Uri(Address).Scheme.ToUpperInvariant(),
        ProxyMode.Unavailable => "待修复",
        _ => "跟随系统"
    };

    public override string ToString() => $"ProxySettings({Mode})";

    internal static string Normalize(string input)
    {
        var value = input.Trim();
        if (!value.Contains("://", StringComparison.Ordinal)) value = "http://" + value;
        if (value.Length > 512 || value.TrimEnd('/').EndsWith(':') ||
            value.Any(c => char.IsWhiteSpace(c) || char.IsControl(c) || c is '@' or '\\' or '?' or '#') ||
            !Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https" or "socks5") ||
            uri.HostNameType is not (UriHostNameType.Dns or UriHostNameType.IPv4 or UriHostNameType.IPv6) ||
            uri.AbsolutePath is not ("" or "/") || uri.Port is < 1 or > 65535 ||
            value[(value.IndexOf("://", StringComparison.Ordinal) + 3)..].TrimEnd('/').Contains('/'))
            throw new AssistantException("请输入有效的代理地址和端口，例如 http://127.0.0.1:7890。账号和密码请分开填写。");
        return $"{uri.Scheme}://{uri.Host}:{uri.Port}";
    }

    internal ProxySettings Validate()
    {
        if (!Enum.IsDefined(Mode) || Mode == ProxyMode.Unavailable || Address == null || Username == null || Password == null)
            throw new AssistantException("网络代理配置无效，请重新设置。");
        if (Address == "" && Mode != ProxyMode.Custom && Username == "" && Password == "") return this;
        var address = Normalize(Address);
        if (Username.Any(char.IsControl) || Password.Any(char.IsControl) || Username.Contains(':') ||
            Username.Length > 256 || Password.Length > 1024 || (Username.Length == 0 && Password.Length != 0))
            throw new AssistantException("请检查代理用户名和密码，用户名不能包含冒号。");
        if (address.StartsWith("socks5:", StringComparison.Ordinal) &&
            (Encoding.UTF8.GetByteCount(Username) > 255 || Encoding.UTF8.GetByteCount(Password) > 255))
            throw new AssistantException("SOCKS5 用户名和密码各自不能超过 255 字节。");
        return this with { Address = address };
    }

    private static readonly HashSet<string> DomesticHosts = new(
        ModelPresets.All.Where(p => p.Id is "deepseek" or "qwen" or "kimi" or "hunyuan" or "glm" or "doubao" or "minimax" or "siliconflow")
            .Select(p => new Uri(p.BaseUrl).IdnHost).Append(new Uri(ProviderCapabilities.LegacyHunyuan).IdnHost)
            .Append("qt.gtimg.cn"), StringComparer.OrdinalIgnoreCase);

    internal bool Bypass(Uri target) => target.IsLoopback || Mode == ProxyMode.Direct ||
        Mode == ProxyMode.Custom && DirectDomestic && (DomesticHosts.Contains(target.IdnHost) ||
            target.IdnHost.EndsWith(".maas.aliyuncs.com", StringComparison.OrdinalIgnoreCase));

    private sealed class ScopedProxy(ProxySettings settings, IWebProxy upstream) : IWebProxy
    {
        public ICredentials? Credentials { get; set; } = upstream.Credentials;
        public bool IsBypassed(Uri target) => settings.Bypass(target) || upstream.IsBypassed(target);
        public Uri? GetProxy(Uri target) => settings.Bypass(target) ? target : upstream.GetProxy(target);
    }

    internal SocketsHttpHandler CreateHandler()
    {
        var handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = false, UseCookies = false, UseProxy = Mode is ProxyMode.Custom or ProxyMode.System,
            PooledConnectionLifetime = TimeSpan.FromMinutes(10)
        };
        if (Mode == ProxyMode.Unavailable)
        {
            // Do not silently send a request directly if a protected proxy configuration cannot be loaded.
            handler.ConnectCallback = (_, _) => ValueTask.FromException<Stream>(new HttpRequestException("代理设置无法读取。"));
        }
        else if (handler.UseProxy)
        {
            IWebProxy upstream = Mode == ProxyMode.System ? HttpClient.DefaultProxy :
                new WebProxy(new Uri(Address)) { Credentials = Username.Length == 0 ? null : new NetworkCredential(Username, Password) };
            handler.Proxy = new ScopedProxy(this, upstream);
        }
        return handler;
    }
}

// One set of pools per workspace. A settings change retires the old pools when their last response is consumed.
internal sealed class WorkspaceNetwork(ProxySettings initial, HttpMessageHandler? modelHandler = null) : IDisposable
{
    private readonly object _gate = new();
    private Clients? _current = new(initial, modelHandler);

    internal ProxySettings Settings
    {
        get { lock (_gate) return Current.Settings; }
    }

    private Clients Current => _current ?? throw new ObjectDisposedException(nameof(WorkspaceNetwork));

    internal Lease Open()
    {
        lock (_gate)
        {
            var clients = Current;
            clients.AddReference();
            return new Lease(clients);
        }
    }

    internal void Apply(ProxySettings settings)
    {
        lock (_gate)
        {
            var old = Current;
            if (old.Settings == settings) return;
            _current = new Clients(settings);
            old.Release();
        }
    }

    public void Dispose()
    {
        lock (_gate)
        {
            _current?.Release();
            _current = null;
        }
    }

    internal sealed class Lease(Clients clients) : IDisposable
    {
        private Clients? _clients = clients;
        public Clients Http => _clients ?? throw new ObjectDisposedException(nameof(Lease));
        public void Dispose() => Interlocked.Exchange(ref _clients, null)?.Release();
    }

    internal sealed class Clients
    {
        private int _references = 1;
        internal ProxySettings Settings { get; }
        internal HttpClient Models { get; }
        internal HttpClient Documentation { get; }
        internal HttpClient Quotes { get; }
        internal HttpClient Pages { get; }

        public Clients(ProxySettings settings, HttpMessageHandler? modelHandler = null)
        {
            Settings = settings;
            Models = new HttpClient(modelHandler ?? settings.CreateHandler()) { Timeout = Timeout.InfiniteTimeSpan };
            var docs = settings.CreateHandler();
            docs.AllowAutoRedirect = true;
            docs.MaxAutomaticRedirections = 5;
            docs.AutomaticDecompression = DecompressionMethods.All;
            Documentation = new HttpClient(docs)
            {
                Timeout = TimeSpan.FromSeconds(16), MaxResponseContentBufferSize = 4 * 1024 * 1024
            };
            Quotes = new HttpClient(settings.CreateHandler())
            {
                Timeout = TimeSpan.FromSeconds(12), MaxResponseContentBufferSize = 256 * 1024
            };
            var pages = settings.CreateHandler();
            pages.AutomaticDecompression = DecompressionMethods.All;
            pages.ConnectTimeout = TimeSpan.FromSeconds(6);
            Pages = new HttpClient(pages) { Timeout = Timeout.InfiniteTimeSpan };
        }

        internal void AddReference() => Interlocked.Increment(ref _references);
        internal void Release()
        {
            if (Interlocked.Decrement(ref _references) != 0) return;
            Models.Dispose();
            Documentation.Dispose();
            Quotes.Dispose();
            Pages.Dispose();
        }
    }
}
