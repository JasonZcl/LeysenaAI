using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;

namespace LeysenaAI;

internal static partial class WebPageReader
{
    private const int MaxPages = 2;
    private const int MaxBytes = 768 * 1024;
    private const int MaxCharacters = 18_000;
    private static readonly HttpClient Direct = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        UseProxy = false,
        AutomaticDecompression = DecompressionMethods.All,
        ConnectTimeout = TimeSpan.FromSeconds(6),
        ConnectCallback = ConnectPublicAddressAsync
    })
    {
        Timeout = Timeout.InfiniteTimeSpan
    };

    static WebPageReader() => Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);

    internal static bool DeclinesBrowsing(string text) => DeclineBrowsing().IsMatch(text);

    public static Uri[] RequestedAddresses(string text)
    {
        if (!ReadRequest().IsMatch(text) || DeclineBrowsing().IsMatch(text))
            return [];

        var addresses = new HashSet<Uri>();
        foreach (Match match in AddressPattern().Matches(text))
        {
            var candidate = match.Value.TrimEnd('.', ',', ';');
            while (candidate.EndsWith(')') && candidate.Count(character => character == '(') < candidate.Count(character => character == ')'))
                candidate = candidate[..^1];
            if (!Uri.TryCreate(candidate, UriKind.Absolute, out var address) || !IsWebAddress(address))
                throw new AssistantException("请使用有效的公开网页地址。");

            addresses.Add(new UriBuilder(address) { Fragment = "" }.Uri);
            if (addresses.Count > MaxPages)
                throw new AssistantException($"每轮最多读取 {MaxPages} 个网页，请分批发送链接。");
        }
        return addresses.ToArray();
    }

    private static bool IsWebAddress(Uri address) =>
        address.IsAbsoluteUri && address.Scheme is "http" or "https" && address.AbsoluteUri.Length <= 2048 &&
        address.UserInfo.Length == 0 && !address.IsLoopback &&
        (IPAddress.TryParse(address.IdnHost.Trim('[', ']'), out var ip) ? IsPublicAddress(ip) :
            address.HostNameType == UriHostNameType.Dns && address.IdnHost.Contains('.') &&
            !address.IdnHost.TrimEnd('.').EndsWith(".local", StringComparison.OrdinalIgnoreCase) &&
            !address.IdnHost.TrimEnd('.').EndsWith(".localhost", StringComparison.OrdinalIgnoreCase));

    // Public image links are downloaded without model credentials or automatic redirects.
    internal static async Task<byte[]> DownloadImageAsync(Uri address, WorkspaceNetwork.Clients clients, CancellationToken token)
    {
        if (address.Scheme != Uri.UriSchemeHttps || !address.IsDefaultPort || !IsWebAddress(address))
            throw new AssistantException("绘图服务返回的图片地址不可用。");
        using var request = new HttpRequestMessage(HttpMethod.Get, address);
        using var response = await SendPublicAsync(request, clients, token).ConfigureAwait(false);
        if (!response.IsSuccessStatusCode)
            throw new AssistantException("生成的图片暂时无法下载，链接可能已过期。");
        return await ModelClient.ReadBoundedAsync(response, 24 * 1024 * 1024, token).ConfigureAwait(false);
    }

    public static async Task<TextAttachment> ReadAsync(Uri address, WorkspaceNetwork network, CancellationToken cancellationToken)
    {
        if (!IsWebAddress(address))
            throw new AssistantException("请输入可公开访问的网页地址。");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        using var lease = network.Open();
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        var token = deadline.Token;

        try
        {
            for (var hop = 0; hop <= 3; hop++)
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, address);
                request.Headers.UserAgent.ParseAdd("LeysenaAI/1.0");
                using var response = await SendPublicAsync(request, lease.Http, token).ConfigureAwait(false);
                if ((int)response.StatusCode is >= 300 and < 400 && response.Headers.Location is { } redirect)
                {
                    if (hop == 3 || !Uri.TryCreate(address, redirect, out var next) || !IsWebAddress(next) ||
                        !string.Equals(next.IdnHost, address.IdnHost, StringComparison.OrdinalIgnoreCase) ||
                        (address.Scheme == "https" && next.Scheme != "https") ||
                        (next.Port != address.Port && !(next.IsDefaultPort && address.IsDefaultPort)))
                        throw new AssistantException("网页跳转到了另一个访问地址，请使用最终链接。");
                    address = next;
                    continue;
                }
                if (!response.IsSuccessStatusCode)
                    throw new AssistantException($"网页返回 HTTP {(int)response.StatusCode}。");

                var contentType = response.Content.Headers.ContentType;
                var mediaType = contentType?.MediaType?.ToLowerInvariant();
                if (mediaType is not (null or "text/html" or "text/plain" or "text/markdown" or "application/xhtml+xml"))
                    throw new AssistantException("此链接需要以网页或文本格式提供内容。");

                await using var stream = await response.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
                var bytes = new byte[MaxBytes + 1];
                var count = await stream.ReadAtLeastAsync(bytes, bytes.Length, false, token).ConfigureAwait(false);
                var value = Decode(bytes, Math.Min(count, MaxBytes), contentType?.CharSet);
                if (mediaType is null or "text/html" or "application/xhtml+xml")
                    value = ExtractHtmlText(value);
                value = value.Trim();
                if (value.Length == 0)
                    throw new AssistantException("网页中没有可读取的正文。");
                if (value.Length > MaxCharacters)
                {
                    var length = char.IsHighSurrogate(value[MaxCharacters - 1]) ? MaxCharacters - 1 : MaxCharacters;
                    value = value[..length] + "\n（正文已截取）";
                }
                else if (count > MaxBytes)
                    value += "\n（正文已截取）";
                return new TextAttachment(address.AbsoluteUri, value);
            }
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new AssistantException("读取网页超时，请稍后重试。");
        }
        catch (Exception error) when (error is HttpRequestException or IOException or SocketException or RegexMatchTimeoutException)
        {
            throw new AssistantException("无法读取网页，请检查地址和网络连接。");
        }
        throw new AssistantException("网页的跳转次数过多，请使用最终链接。");
    }

    private static string Decode(byte[] bytes, int count, string? charset)
    {
        var encoding = Encoding.UTF8;
        if (!string.IsNullOrWhiteSpace(charset))
        {
            try { encoding = Encoding.GetEncoding(charset.Trim('"', '\'')); }
            catch (Exception error) when (error is ArgumentException or NotSupportedException) { }
        }
        using var reader = new StreamReader(new MemoryStream(bytes, 0, count), encoding, detectEncodingFromByteOrderMarks: true);
        return reader.ReadToEnd();
    }

    private static string ExtractHtmlText(string html)
    {
        var paragraphs = HtmlBreaks().Replace(HiddenHtml().Replace(html, " "), "\n");
        var text = WebUtility.HtmlDecode(HtmlTag().Replace(paragraphs, " "));
        return string.Join("\n", text.ReplaceLineEndings("\n").Split('\n')
            .Select(line => HorizontalSpace().Replace(line, " ").Trim()).Where(line => line.Length > 0));
    }

    private static async Task<HttpResponseMessage> SendPublicAsync(HttpRequestMessage request, WorkspaceNetwork.Clients clients,
        CancellationToken token)
    {
        var address = request.RequestUri!;
        var settings = clients.Settings;
        if (settings.Mode == ProxyMode.Unavailable)
            throw new AssistantException("请先修复「网络代理」设置。");
        if (settings.Bypass(address) || settings.Mode == ProxyMode.System && HttpClient.DefaultProxy.IsBypassed(address))
            return await Direct.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);

        // With a proxy, ConnectCallback would see the proxy host rather than the untrusted page.
        // Pin the destination to a public IP, retaining the original host for HTTP, SNI and TLS validation.
        IPAddress[] addresses;
        try { addresses = await Dns.GetHostAddressesAsync(address.DnsSafeHost, token).ConfigureAwait(false); }
        catch (SocketException ex) { throw new HttpRequestException("无法解析网页地址。", ex); }
        var ip = addresses.Where(IsPublicAddress).OrderBy(a => a.AddressFamily != AddressFamily.InterNetwork).FirstOrDefault()
            ?? throw new AssistantException("网页地址没有公开的网络地址。");
        var host = address.HostNameType == UriHostNameType.IPv6 ? address.Host : address.IdnHost;
        request.Headers.Host = address.IsDefaultPort ? host : $"{host}:{address.Port}";
        request.RequestUri = new UriBuilder(address) { Host = ip.ToString() }.Uri;
        return await clients.Pages.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
    }

    private static async ValueTask<Stream> ConnectPublicAddressAsync(SocketsHttpConnectionContext context, CancellationToken token)
    {
        var target = context.DnsEndPoint;
        var addresses = (await Dns.GetHostAddressesAsync(target.Host, token)).Where(IsPublicAddress).ToArray();
        if (addresses.Length == 0)
            throw new HttpRequestException("网页地址没有公开的网络地址。");

        var socket = new Socket(SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
        try
        {
            await socket.ConnectAsync(addresses, target.Port, token);
            return new NetworkStream(socket, ownsSocket: true);
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    private static bool IsPublicAddress(IPAddress address)
    {
        if (address.IsIPv4MappedToIPv6)
            address = address.MapToIPv4();
        var bytes = address.GetAddressBytes();
        if (address.AddressFamily == AddressFamily.InterNetworkV6)
            return (bytes[0] & 0xe0) == 0x20 &&
                !(bytes[0] == 0x20 && bytes[1] == 0x02) &&
                !(bytes[0] == 0x20 && bytes[1] == 0x01 &&
                    ((bytes[2] == 0x00 && bytes[3] == 0x00) || (bytes[2] == 0x0d && bytes[3] == 0xb8)));

        return address.AddressFamily == AddressFamily.InterNetwork &&
            bytes[0] is not (0 or 10 or 127 or >= 224) &&
            !(bytes[0] == 100 && bytes[1] is >= 64 and <= 127) &&
            !(bytes[0] == 169 && bytes[1] == 254) &&
            !(bytes[0] == 172 && bytes[1] is >= 16 and <= 31) &&
            !(bytes[0] == 192 && bytes[1] == 168) &&
            !(bytes[0] == 198 && bytes[1] is 18 or 19);
    }

    [GeneratedRegex(@"(?:读取|阅读|打开|访问|查看|看看|看一下|看下|浏览|总结|概述|解读|提炼|分析).{0,28}(?:网页|链接|网站|https?://)|\b(?:read|open|visit|fetch|browse|summari[sz]e|analy[sz]e)\b.{0,35}(?:\b(?:page|link|website)\b|https?://)", RegexOptions.IgnoreCase | RegexOptions.Singleline)]
    private static partial Regex ReadRequest();

    [GeneratedRegex(@"(?:不要|不必|不用|无需|禁止|别)(?:联网|上网|访问|打开|读取|浏览)|\b(?:do not|don't|without)\s+(?:browse|open|visit|fetch|access)\b", RegexOptions.IgnoreCase)]
    private static partial Regex DeclineBrowsing();

    [GeneratedRegex("""https?://[^\s<>"'{}\x60，。；！？、）】《》]+""", RegexOptions.IgnoreCase)]
    private static partial Regex AddressPattern();

    [GeneratedRegex(@"<!--.*?(?:-->|$)|<(?<tag>head|script|style|noscript|svg|template|nav)\b[^>]*>.*?(?:</\k<tag>\s*>|$)",
        RegexOptions.IgnoreCase | RegexOptions.Singleline, 1000)]
    private static partial Regex HiddenHtml();

    [GeneratedRegex(@"</?(?:p|div|br|h[1-6]|li|tr|section|article|blockquote)\b[^>]*>", RegexOptions.IgnoreCase, 1000)]
    private static partial Regex HtmlBreaks();

    [GeneratedRegex(@"<[^>]*>", RegexOptions.None, 1000)]
    private static partial Regex HtmlTag();

    [GeneratedRegex(@"[^\S\n]+")]
    private static partial Regex HorizontalSpace();
}
