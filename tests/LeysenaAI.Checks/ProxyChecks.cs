using System.Collections.Concurrent;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using LeysenaAI;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.Logging;

internal static partial class Checks
{
    private static async Task ProxyChecks(App app, string root)
    {
        var data = Path.Combine(root, "proxy");
        var original = HttpClient.DefaultProxy;
        Verify(ProxySettings.Normalize(" 127.0.0.1:7890 ") == "http://127.0.0.1:7890" &&
            ProxySettings.Normalize("SOCKS5://[::1]:1080/") == "socks5://[::1]:1080" &&
            ProxySettings.Normalize("https://proxy.example:443") == "https://proxy.example:443", "proxy address formats");
        foreach (var value in new[] { "", "http://a:b@proxy.example:9000", "ftp://localhost:21", "127.0.0.1:0",
            "127.0.0.1:99999", "https://host/path", "http://localhost:7890?key=demo", "socks5://localhost", "http://localhost:" })
        {
            try
            {
                ProxySettings.Normalize(value);
                throw new InvalidOperationException("invalid proxy accepted: " + value);
            }
            catch (AssistantException) { }
        }
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        await using var server = builder.Build();
        var hits = new ConcurrentQueue<string>();
        const string user = "fixture-user", password = "only-in-the-proxy";
        var auth = "Basic " + Convert.ToBase64String(Encoding.UTF8.GetBytes($"{user}:{password}"));
        server.Run(async context =>
        {
            var request = context.Request;
            var target = request.HttpContext.Features.Get<IHttpRequestFeature>()!.RawTarget!;
            if (target.StartsWith('/'))
            {
                Verify(request.Headers.ProxyAuthorization.Count == 0 && request.Headers.Authorization == "Bearer local-only", "local API never receives proxy credentials");
                hits.Enqueue("loopback");
                await context.Response.WriteAsJsonAsync(new { data = new[] { new { id = "local-model" } } });
                return;
            }
            if (request.Headers.ProxyAuthorization != auth)
            {
                context.Response.StatusCode = 407;
                context.Response.Headers.ProxyAuthenticate = "Basic realm=\"test\"";
                return;
            }
            Verify(request.Headers.Authorization.Count == 0, "proxy test never sends model credentials");
            hits.Enqueue(target);
            if (request.Method == "HEAD") context.Response.StatusCode = 204;
            else if (target.Contains("/models"))
                await context.Response.WriteAsJsonAsync(new { data = new[] { new { id = "via-proxy" } } });
            else await context.Response.WriteAsync("sample public page");
        });
        await server.StartAsync();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        var token = deadline.Token;
        var proxyAddress = server.Urls.Single();
        var window = Open(data);
        var session = (WorkspaceSession)window.DataContext;
        var editor = new ProxySettingsWindow(session)
        {
            ShowActivated = false, ShowInTaskbar = false, WindowStartupLocation = WindowStartupLocation.Manual,
            Top = -12000, Left = -12000
        };
        editor.Show();
        editor.UpdateLayout();
        void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Verify(editor.FollowSystem.IsChecked == true && window.ProxyButton.IsVisible, "default and sidebar access");
        Capture((FrameworkElement)editor.Content, Path.Combine(root, "proxy-system.png"));
        Click(editor.SocksExample);
        Verify(editor.Custom.IsChecked == true && editor.AddressBox.Text == "socks5://127.0.0.1:1080", "SOCKS example selects manual mode");
        editor.AddressBox.Text = "127.0.0.1:100000";
        Click(editor.SaveButton);
        Verify(session.Proxy.Mode == ProxyMode.System && editor.Feedback.Text.Contains("端口"), "invalid editor values are not applied");
        using (var pending = new TcpListener(IPAddress.Loopback, 0))
        {
            pending.Start();
            editor.AddressBox.Text = "http://" + pending.LocalEndpoint;
            Click(editor.TestButton);
            using var accepted = await pending.AcceptTcpClientAsync(token);
            Verify(editor.TestLabel.Text == "取消测试" && session.Proxy.Mode == ProxyMode.System,
                "testing unsaved settings does not affect active requests");
            Click(editor.TestButton);
            await Task.Delay(40, token);
            Verify(editor.Feedback.Text.Contains("取消") && editor.TestLabel.Text == "测试连接", "cancel proxy test without stale status");
        }
        Click(editor.HttpExample);
        editor.Domestic.IsChecked = true;
        await Task.Delay(110, token);
        Capture((FrameworkElement)editor.Content, Path.Combine(root, "proxy.png"));
        editor.UseAuth.IsChecked = true;
        editor.UsernameBox.Text = user;
        editor.SecretBox.Password = "wrong-endpoint";
        editor.AddressBox.Text = proxyAddress;
        Verify(editor.SecretBox.Password == "", "typing a different server clears proxy credentials");
        editor.SecretBox.Password = password;
        Click(editor.SaveButton);
        Verify(session.Proxy is { Mode: ProxyMode.Custom, Password: password, DirectDomestic: true } &&
            session.ProxyLabel == "HTTP" && editor.SecretBox.Password == "" && editor.Feedback.Text.Contains("已保存"), "save and apply immediately");
        Click(editor.SaveButton);
        Verify(session.Proxy.Password == password, "reuse same endpoint credentials");
        app.ApplyAppearance(Appearance.Dark);
        await Task.Delay(120, token);
        Capture((FrameworkElement)editor.Content, Path.Combine(root, "proxy-dark.png"));
        app.ApplyAppearance(Appearance.Standard);
        var file = Path.Combine(data, "network-proxy.json");
        var protectedData = File.ReadAllText(file);
        Verify(!protectedData.Contains(user) && !protectedData.Contains(password) && !session.Proxy.ToString().Contains(password), "credentials protected");
        Verify(session.Proxy.Bypass(new Uri("https://api.deepseek.com")) &&
            !session.Proxy.Bypass(new Uri("https://api.deepseek.com.example.org")) &&
            session.Proxy.Bypass(new Uri("http://[::1]:11434")), "bypass only intended hosts");
        var publicCatalog = await session.Client.ListPublicModelsAsync(ModelProvider.Compatible, new Uri("http://catalog.invalid/v1"), token);
        Verify(publicCatalog.Single() == "via-proxy" && hits.Last() == "http://catalog.invalid/v1/models", "model requests use the selected authenticated proxy");
        var probe = await ProxySettingsWindow.ProbeAsync(session.Proxy, new Uri("http://probe.invalid/private/path?name=test"), token);
        Verify(probe == HttpStatusCode.NoContent && hits.Last() == "http://probe.invalid/", "probe sends only an origin HEAD request");
        var direct = await session.Client.ListGatewayModelsAsync(ModelProvider.Compatible, new Uri(proxyAddress + "/direct"), "local-only", token);
        Verify(direct.Models.Single() == "local-model" && hits.Last() == "loopback", "local model bypasses proxy");
        var page = await WebPageReader.ReadAsync(new Uri("http://192.0.2.19/sample"), session.Client.Network, token);
        Verify(page.Text == "sample public page" && hits.Last() == "http://192.0.2.19/sample", "page reader uses the proxy");
        var count = hits.Count;
        try
        {
            await WebPageReader.ReadAsync(new Uri("http://127.0.0.1/"), session.Client.Network, token);
            throw new InvalidOperationException("private page allowed");
        }
        catch (AssistantException) { Verify(count == hits.Count, "page filtering runs before proxy"); }

        using var old = session.Client.Network.Open();
        editor.Direct.IsChecked = true;
        Click(editor.SaveButton);
        using (var handler = session.Proxy.CreateHandler())
            Verify(session.Proxy.Mode == ProxyMode.Direct && !handler.UseProxy, "direct mode applies");
        using (var response = await old.Http.Models.GetAsync("http://previous.invalid/sample", token))
            Verify(response.IsSuccessStatusCode && hits.Last() == "http://previous.invalid/sample", "in-flight lease remains usable");
        editor.Custom.IsChecked = true;
        Click(editor.SaveButton);
        editor.Close();
        window.Close();
        using (var restored = new WorkspaceSession(new WorkspaceStore(data)))
        {
            Verify(restored.Proxy.Password == password && restored.Proxy.Address == proxyAddress, "Windows-protected proxy restored");
            using var other = new WorkspaceSession(new WorkspaceStore(Path.Combine(root, "no-proxy")));
            Verify(other.Proxy.Mode == ProxyMode.System && ReferenceEquals(original, HttpClient.DefaultProxy), "workspace and system isolation");
        }
        File.WriteAllText(file, "null");
        using (var damaged = new WorkspaceSession(new WorkspaceStore(data)))
        {
            Verify(damaged.Proxy.Mode == ProxyMode.Unavailable, "unreadable proxy settings cannot silently switch to direct");
            try
            {
                await damaged.Client.ListPublicModelsAsync(ModelProvider.Compatible, new Uri(proxyAddress + "/direct"), token);
                throw new InvalidOperationException("broken proxy fell back to direct");
            }
            catch (AssistantException error) { Verify(error.Message.Contains("代理"), "proxy recovery guidance"); }
        }
        await CheckProxyTransports(token);
        Console.WriteLine("Proxy checks passed: isolated HTTP, authentication, direct local models, public pages, SOCKS5, HTTPS and voice tunnels.");
    }

    private static async Task CheckProxyTransports(CancellationToken token)
    {
        // Local protocol fixtures reply directly. No traffic is forwarded to the requested hosts.
        using var server = new TcpListener(IPAddress.Loopback, 0);
        server.Start();
        var endpoint = server.LocalEndpoint.ToString();
        using var network = new WorkspaceNetwork(new ProxySettings(ProxyMode.Custom, "http://" + endpoint));
        var client = new ModelClient(network);
        async Task RejectTunnel(string target)
        {
            using var peer = await server.AcceptTcpClientAsync(token);
            using var stream = peer.GetStream();
            using var reader = new StreamReader(stream, Encoding.ASCII, leaveOpen: true);
            var first = await reader.ReadLineAsync(token);
            Verify(first == $"CONNECT {target}:443 HTTP/1.1", "tunnel for " + target + " / " + first);
            while (await reader.ReadLineAsync(token) is { Length: > 0 } header)
                Verify(!header.Contains("model-test-key"), "model key is not exposed on CONNECT");
            await stream.WriteAsync("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"u8.ToArray(), token);
        }
        var tunnel = RejectTunnel("api.invalid");
        try
        {
            await client.ListGatewayModelsAsync(ModelProvider.Compatible, new Uri("https://api.invalid/v1"), "model-test-key", token);
            throw new InvalidOperationException("proxy rejection must stop the model request");
        }
        catch (AssistantException error) { Verify(error.Message.Contains("代理"), "tunnel rejection guidance"); }
        await tunnel;
        tunnel = RejectTunnel("voice.invalid");
        using (var socket = new ClientWebSocket())
        using (var transport = new HttpMessageInvoker(network.Settings.CreateHandler()))
        {
            try { await socket.ConnectAsync(new Uri("wss://voice.invalid/realtime"), transport, token); }
            catch (WebSocketException) { }
        }
        await tunnel;

        var socks = new ProxySettings(ProxyMode.Custom, "socks5://" + endpoint);
        var probe = ProxySettingsWindow.ProbeAsync(socks, new Uri("http://socks.invalid/"), token);
        using var connection = await server.AcceptTcpClientAsync(token);
        using var wire = connection.GetStream();
        async Task<byte[]> Receive(int length)
        {
            var bytes = new byte[length];
            await wire.ReadExactlyAsync(bytes, token);
            return bytes;
        }
        var greeting = await Receive(2);
        Verify(greeting[0] == 5 && (await Receive(greeting[1])).Contains((byte)0), "SOCKS5 client negotiation");
        await wire.WriteAsync(new byte[] { 5, 0 }, token);
        var route = await Receive(5);
        Verify(route[1] == 1 && route[3] == 3 && Encoding.ASCII.GetString(await Receive(route[4])) == "socks.invalid",
            "SOCKS5 uses proxy-side DNS for model hosts");
        await Receive(2);
        await wire.WriteAsync(new byte[] { 5, 0, 0, 1, 127, 0, 0, 1, 0, 80 }, token);
        using var headers = new StreamReader(wire, Encoding.ASCII, leaveOpen: true);
        Verify(await headers.ReadLineAsync(token) == "HEAD / HTTP/1.1", "SOCKS5 carries the probe");
        while (await headers.ReadLineAsync(token) is { Length: > 0 }) { }
        await wire.WriteAsync("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n"u8.ToArray(), token);
        Verify(await probe == HttpStatusCode.NoContent, "SOCKS5 response");
    }
}
