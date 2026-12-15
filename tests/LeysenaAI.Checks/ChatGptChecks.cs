using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Web;
using System.Windows;
using LeysenaAI;
using Microsoft.IdentityModel.Tokens;

internal static partial class Checks
{
    private sealed class PlanMock : HttpMessageHandler
    {
        internal readonly RSA Signing = RSA.Create(2048);
        internal bool WrongNonce, Deny, DenyScope, Expire, RefreshRejected, RejectPlan;
        internal string ApiResult = "credit_balance_exhausted";
        internal readonly List<string> Sent = [];
        internal int Refreshes, Revokes, Exchanges;
        internal string StableHost = "";
        internal bool Returning;
        private string _challenge = "", _nonce = "", _redirect = "";
        internal Task Callback = Task.CompletedTask;
        internal void Launch(Uri auth) => Callback = FinishLogin(auth);

        private async Task FinishLogin(Uri auth)
        {
            var q = HttpUtility.ParseQueryString(auth.Query);
            Verify(auth.GetLeftPart(UriPartial.Path) == "https://auth.openai.com/api/accounts/authorize" &&
                q["code_challenge_method"] == "S256" && q["resource"] == ModelSettings.OpenAiBase &&
                q["scope"]!.Contains("chatgpt.tokens.use.direct"), "authorization URL");
            Returning = q["client_id"] != "dynamic_agent_client";
            Verify(Returning ? q["client_id"] == "oaiapp_test" && q["agent_name_hint"] == null :
                q["agent_name_hint"] == "LeysenaAI", "dynamic vs returning login");
            Verify(StableHost == "" || StableHost == q["ext_agent_host_id"], "stable host");
            StableHost = q["ext_agent_host_id"]!;
            _challenge = q["code_challenge"]!;
            _nonce = q["nonce"]!;
            _redirect = q["redirect_uri"]!;
            Verify(_redirect.StartsWith("http://127.0.0.1:") && _redirect.EndsWith("/auth/callback"), "loopback callback");
            using var browser = new HttpClient(new HttpClientHandler { UseProxy = false });
            using var invalid = await browser.GetAsync(_redirect + "?state=wrong&code=never");
            Verify(invalid.StatusCode == HttpStatusCode.BadRequest, "reject mismatched state");
            using var callback = await browser.GetAsync(_redirect + "?state=" + q["state"] +
                (Deny ? "&error=access_denied" : "&code=mock-code" + (Returning ? "" : "&client_id=oaiapp_test")));
            Verify(callback.IsSuccessStatusCode, "browser confirmation");
        }

        private string SignedId()
        {
            var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            var header = Base64UrlEncoder.Encode(JsonSerializer.SerializeToUtf8Bytes(new { alg = "RS256", kid = "demo" }));
            var body = Base64UrlEncoder.Encode(JsonSerializer.SerializeToUtf8Bytes(new
            {
                iss = "https://auth.openai.com", aud = "oaiapp_test", sub = "fixture-subject",
                exp = now + 3600, iat = now, nonce = WrongNonce ? "wrong" : _nonce, email = "demo@example.org"
            }));
            var payload = header + "." + body;
            return payload + "." + Base64UrlEncoder.Encode(Signing.SignData(Encoding.ASCII.GetBytes(payload),
                HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1));
        }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
        {
            var uri = req.RequestUri!;
            var credential = req.Headers.Authorization?.Parameter;
            var raw = req.Content == null ? "" : await req.Content.ReadAsStringAsync(ct);
            HttpResponseMessage Json(object value, int status = 200) => new((HttpStatusCode)status)
            {
                RequestMessage = req, Content = new StringContent(JsonSerializer.Serialize(value), Encoding.UTF8, "application/json")
            };
            HttpResponseMessage Events(string s) => new(HttpStatusCode.OK)
            {
                RequestMessage = req, Content = new StringContent(s, Encoding.UTF8, "text/event-stream")
            };
            if (uri.Host == "auth.openai.com")
            {
                Verify(credential == null, "no key in authorization requests");
                var f = HttpUtility.ParseQueryString(raw);
                switch (uri.AbsolutePath)
                {
                    case "/.well-known/openid-configuration":
                        return Json(new { issuer = "https://auth.openai.com", jwks_uri = "https://auth.openai.com/keys",
                            revocation_endpoint = "https://auth.openai.com/revoke" });
                    case "/keys":
                        var rsa = Signing.ExportParameters(false);
                        return Json(new { keys = new[] { new { kid = "demo", kty = "RSA", alg = "RS256", use = "sig",
                            n = Base64UrlEncoder.Encode(rsa.Modulus!), e = Base64UrlEncoder.Encode(rsa.Exponent!) } } });
                    case "/api/accounts/oauth/token":
                        Verify(f["client_id"] == "oaiapp_test" && f["resource"] == ModelSettings.OpenAiBase, "token binding");
                        if (f["grant_type"] == "refresh_token")
                        {
                            Refreshes++;
                            if (RefreshRejected) return Json(new { error = "invalid_grant" }, 400);
                            Verify(f["refresh_token"] == "secret-renew", "refresh rotation");
                            return Json(new { access_token = "plan-new", refresh_token = "secret-next", expires_in = 3600, token_type = "Bearer" });
                        }
                        Exchanges++;
                        Verify(f["redirect_uri"] == _redirect && f["code"] == "mock-code" &&
                            Base64UrlEncoder.Encode(SHA256.HashData(Encoding.ASCII.GetBytes(f["code_verifier"]!))) == _challenge, "PKCE");
                        return Json(new { access_token = "plan-first", refresh_token = "secret-renew", id_token = SignedId(),
                            expires_in = Expire ? 35 : 3600, token_type = "Bearer", scope = DenyScope ? "openid" :
                                "openid email offline_access resource.invoke chatgpt.tokens.use.direct" });
                    case "/revoke":
                        Verify(f["token"] is "secret-next" or "secret-renew" && f["client_id"] == "oaiapp_test", "revoke current token");
                        Revokes++;
                        return new HttpResponseMessage(HttpStatusCode.OK);
                }
                throw new Exception("unexpected authorization endpoint");
            }
            var plan = credential is "plan-first" or "plan-new";
            Verify(!plan || uri.Host == "api.openai.com" && uri.Scheme == "https" && uri.IsDefaultPort, "never forward plan credentials");
            if (uri.AbsolutePath == "/v1/models")
            {
                Verify(plan, "account-specific model catalog");
                return Json(new { models = new[] { new { slug = "gpt-6.3-astra", display_name = "Astra", visibility = "list" },
                    new { slug = "private-test", display_name = "Hidden", visibility = "hide" } } });
            }
            Sent.Add(plan ? "plan" : "api");
            using var doc = JsonDocument.Parse(raw);
            var body = doc.RootElement;
            if (plan)
            {
                Verify(uri.AbsolutePath == "/v1/responses" && !body.GetProperty("store").GetBoolean() && body.GetProperty("stream").GetBoolean()
                    && body.GetProperty("input").ValueKind == JsonValueKind.Array && !body.TryGetProperty("max_output_tokens", out _)
                    && !body.TryGetProperty("max_tool_calls", out _) && !body.TryGetProperty("service_tier", out _)
                    && !raw.Contains("code_interpreter") && !raw.Contains("fake-key"), "plan-specific request shape");
                if (RejectPlan) return Json(new { error = new { code = "subscription_sharing_usage_limit_exceeded", message = "limit" } }, 429);
            }
            else
            {
                Verify(credential == Official.ApiKey, "API credential sent first");
                if (ApiResult is "partial" or "stream")
                    return Events((ApiResult == "partial" ? "data: {\"type\":\"response.output_text.delta\",\"delta\":\"started\"}\n\n" : "") +
                        "data: {\"type\":\"error\",\"code\":\"credit_balance_exhausted\"}\n\n");
                if (ApiResult != "ok") return Json(new { error = new { code = ApiResult, type = "insufficient_quota" } }, 429);
            }
            return Events("data: {\"type\":\"response.output_text.delta\",\"delta\":\"ok\"}\n\n" +
                "data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":8,\"output_tokens\":3}}}\n\n");
        }

        protected override void Dispose(bool disposing) { if (disposing) Signing.Dispose(); base.Dispose(disposing); }
    }

    private static async Task ChatGptChecks(App app, string root)
    {
        var folder = Path.Combine(root, "chatgpt");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(35));
        var ct = timeout.Token;
        var mock = new PlanMock();
        using var store = new WorkspaceStore(folder, mock);
        var accounts = new ChatGptAccounts(store);
        async Task<ChatGptAccount> Login(Guid? id)
        {
            try { return await accounts.SignInAsync(id, ct, mock.Launch); }
            finally { await mock.Callback; }
        }
        var signed = await Login(null);
        Verify(signed.Granted && !mock.Returning && mock.StableHost.StartsWith("urn:uuid:"), "new ChatGPT registration");
        Verify(!Encoding.UTF8.GetString(File.ReadAllBytes(Path.Combine(folder, "chatgpt-session.bin"))).Contains("secret-renew"),
            "encrypted credentials");
        Verify(new ChatGptAccounts(store).Find(signed.Id)?.Granted == true, "encrypted login persists");
        mock.Deny = true;
        try { await Login(signed.Id); throw new Exception("declined sign-in accepted"); }
        catch (AssistantException) { Verify(mock.Exchanges == 1 && accounts.Find(signed.Id)!.Granted, "decline preserves login"); }
        mock.Deny = false;
        mock.WrongNonce = true;
        try { await Login(signed.Id); throw new Exception("invalid nonce accepted"); }
        catch (AssistantException) { Verify(accounts.Find(signed.Id) == signed, "failed nonce preserves login"); }
        mock.WrongNonce = false;
        mock.Expire = true;
        await Login(signed.Id);
        var access = await Task.WhenAll(accounts.AccessAsync(signed.Id, ct), accounts.AccessAsync(signed.Id, ct));
        Verify(mock.Returning && mock.Refreshes == 1 && access.All(a => a == "plan-new"), "one refresh for concurrent callers");
        var models = await accounts.ModelsAsync(signed.Id, ct);
        Verify(models is [{ Name: "Astra", Id: "gpt-6.3-astra" }], "filter account model visibility");

        var client = new ModelClient(store.Network, accounts);
        var auto = Official with { Billing = ChatGptBilling.ApiThenPlan, ChatGptAccountId = signed.Id, ServiceTier = "priority" };
        var only = auto with { Billing = ChatGptBilling.PlanOnly };
        var calls = new List<ApiUsage>();
        async Task Ask(ModelSettings profile, string expected, bool fail = false, ChatTool tool = ChatTool.None)
        {
            mock.Sent.Clear();
            calls.Clear();
            var request = new ChatMessage { IsUser = true, Text = "test", Tool = tool };
            try
            {
                var answer = await client.ReplyAsync(profile, [], request, _ => { }, ct, exchange: new ModelExchange(profile, "聊天", calls.Add));
                Verify(!fail && answer == "ok" && calls.Count == 1, "one result per success");
            }
            catch (AssistantException ex) when (fail)
            {
                if (mock.RejectPlan) Verify(ex.IsPlanError && !ex.IsOpenAiCreditIssue && ex.Message.Contains("管理用量"), "plan limit recovery");
            }
            Verify(string.Join(",", mock.Sent) == expected, "expected route " + expected + " got " + string.Join(",", mock.Sent));
        }
        await Ask(auto, "api,plan");
        Verify(calls.Single() is { ChatGptPlan: true, Cost: null, Total: 11 }, "plan does not count as paid API");
        await Ask(auto with { Provider = ModelProvider.Compatible }, "api,plan");
        await Ask(only, "plan", tool: ChatTool.Auto);
        await Ask(auto with { ApiKey = "" }, "plan");
        await Ask(Official, "api", true);
        await Ask(auto with { BaseUrl = "https://api.openai.com.example.org/v1" }, "api", true);
        await Ask(auto, "api", true, ChatTool.Analyze);
        mock.ApiResult = "stream";
        await Ask(auto, "api,plan");
        mock.RejectPlan = true;
        await Ask(auto, "api,plan", true);
        mock.RejectPlan = false;
        foreach (var code in new[] { "rate_limit_exceeded", "insufficient_quota", "project_spend_limit_exceeded", "partial" })
        {
            mock.ApiResult = code;
            await Ask(auto, "api", true);
        }
        mock.ApiResult = "ok";
        await Ask(auto, "api");
        Verify(calls.Single() is { ChatGptPlan: false, Cost: > 0 }, "prefer API again after replenishment");
        Verify(await accounts.SignOutAsync(signed.Id, ct) && mock.Revokes == 1 && accounts.Find(signed.Id)?.SignedIn == false,
            "revoke, clear and retain account mapping");
        await Ask(only, "", true);
        mock.DenyScope = true;
        Verify(!(await Login(signed.Id)).Granted, "identity alone does not permit plan billing");
        await Ask(only, "", true);
        mock.DenyScope = false;
        await Login(signed.Id);
        mock.RefreshRejected = true;
        await Ask(only, "", true);
        Verify(!accounts.Find(signed.Id)!.SignedIn, "terminal refresh rejection clears unusable token");
        mock.Expire = false;
        await Login(signed.Id);
        mock.ApiResult = "credit_balance_exhausted";
        var window = new MainWindow(store) { ShowActivated = false, ShowInTaskbar = false, Left = -12000, Top = -12000,
            WindowStartupLocation = WindowStartupLocation.Manual, Width = 1060, Height = 750 };
        try
        {
            window.Show();
            var session = (WorkspaceSession)window.DataContext;
            session.SaveModel(auto, true);
            var restored = store.LoadModelProfiles(out _).Get(auto.Id);
            Verify(restored.HasChatGptPlan && restored.ChatGptAccountId == signed.Id &&
                restored.Billing == ChatGptBilling.ApiThenPlan && restored.UsePlanFirst, "no saved key uses membership on restart");
            Verify(!File.ReadAllText(Path.Combine(folder, "models.json")).Contains("plan-first"), "no OAuth credentials in profiles");
            session.Current.Draft = "会员接续测试";
            await session.SendAsync();
            Verify(session.Current.Messages.Last() is { State: ReplyState.Complete, Usage: [{ ChatGptPlan: true }] }, "end-to-end handoff");
            Verify(session.Usage.CurrentCost == "会员额度" && !session.Usage.HasAlert, "no estimated API charge for plan usage");
            app.ApplyAppearance(Appearance.Dark);
            await Task.Delay(75);
            Capture((FrameworkElement)window.Content, Path.Combine(root, "plan-chat.png"));
            var editor = new ModelSettingsWindow(session) { ShowActivated = false, ShowInTaskbar = false,
                WindowStartupLocation = WindowStartupLocation.Manual, Left = -12000, Top = -12000 };
            editor.Show();
            editor.UpdateLayout();
            Verify(editor.BillingBox.SelectedIndex == 1 && editor.AccountRow.IsVisible && editor.PlanPanel.IsVisible,
                "plan settings reload");
            Capture((FrameworkElement)editor.Content, Path.Combine(root, "plan-settings.png"));
            editor.BillingBox.SelectedIndex = 2;
            Verify(!editor.ApiKeySection.IsVisible && editor.PlanPanel.IsVisible, "plan-only settings need no API key");
            editor.AddressBox.Text = "https://example.org/v1";
            Verify(!editor.PlanPanel.IsVisible && editor.ApiKeySection.IsVisible, "never offer plan to gateway");
            editor.Close();
        }
        finally { window.Close(); app.ApplyAppearance(Appearance.Standard); }
        Console.WriteLine("Verified ChatGPT OAuth, PKCE, identity, session renewal, plan model list, billing and fallback boundaries.");
    }
}
