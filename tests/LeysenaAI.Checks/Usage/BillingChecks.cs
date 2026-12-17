using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using LeysenaAI;

internal static partial class Checks
{
    private static async Task BillingChecks(App app, string root)
    {
        const string exhausted = """{"error":{"type":"insufficient_quota","code":"credit_balance_exhausted","message":"fake-key"}}""";
        const string legacy = "API 额度已用完。请在「用量与预算」打开官方账单，核对密钥所属组织和赠金有效期。";
        async Task<AssistantException> Http(string url, string json)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, url + "/responses");
            using var response = new HttpResponseMessage(HttpStatusCode.TooManyRequests)
            {
                RequestMessage = request, Content = new StringContent(json, Encoding.UTF8, "application/json")
            };
            return await ModelClient.CreateHttpErrorAsync(response, Official.ApiKey, default);
        }
        var credit = await Http(Official.BaseUrl, exhausted);
        Verify(credit.StatusCode == HttpStatusCode.TooManyRequests && credit.IsOpenAiCreditIssue &&
            credit.Message.Contains("credit_balance_exhausted") && credit.Message.Contains("ChatGPT") &&
            !credit.Message.Contains(Official.ApiKey), "official credit error with actionable details");
        foreach (var address in new[] { "https://api.openai.com.example.org/v1", "https://api.openai.com:8443/v1", "http://127.0.0.1:8080/v1" })
        {
            var gateway = await Http(address, exhausted);
            Verify(!gateway.IsOpenAiCreditIssue && gateway.Message.Contains("网关") && !gateway.Message.Contains("OpenAI"),
                "third-party billing does not use OpenAI account links");
        }
        foreach (var (code, clue) in new[] {
            ("project_spend_limit_exceeded", "项目"), ("api_key_spend_limit_exceeded", "密钥"),
            ("organization_spend_limit_exceeded", "组织"), ("organization_usage_limit_exceeded", "用量"),
            ("rate_limit_exceeded", "频繁") })
        {
            var limit = await Http(Official.BaseUrl, exhausted.Replace("credit_balance_exhausted", code));
            Verify(!limit.IsOpenAiCreditIssue && limit.Message.Contains(clue) && limit.Message.Contains(code),
                "specific limit supersedes generic type: " + code);
        }
        var unknown = await Http(Official.BaseUrl, """{"error":{"code":"unknown","message":"bad fake-key"}}""");
        Verify(!unknown.Message.Contains(Official.ApiKey) && !unknown.IsOpenAiCreditIssue && unknown.Message.Contains("unknown"),
            "unknown error remains redacted");
        var noCode = await Http(Official.BaseUrl, """{"error":{"type":"insufficient_quota"}}""");
        Verify(noCode.IsOpenAiCreditIssue && !noCode.Message.Contains("没有可用余额"), "ambiguous quota is not proof of zero balance");
        var rate = await Http(Official.BaseUrl, """{"error":{"type":"rate_limit_error"}}""");
        Verify(!rate.IsOpenAiCreditIssue && rate.Message.Contains("频繁"), "rate limit without a code");
        foreach (var (sse, payload, official) in new[]
        {
            (false, exhausted, true), (true, """{"type":"error","code":"credit_balance_exhausted"}""", true),
            (true, """{"type":"response.failed","response":""" + exhausted + "}", true),
            (true, exhausted, false), (false, exhausted, false)
        })
        {
            using var stream = new MemoryStream(Encoding.UTF8.GetBytes(sse ? "data: " + payload + "\n\n" : payload));
            try
            {
                if (sse) await ModelStream.ReadAsync(stream, ModelProvider.OpenAI, false, _ => { }, default, Official.ApiKey, officialOpenAI: official);
                else await ModelStream.ReadJsonAsync(stream, ModelProvider.OpenAI, false, _ => { }, default, Official.ApiKey, officialOpenAI: official);
                throw new InvalidOperationException("in-band failure was ignored");
            }
            catch (AssistantException ex)
            {
                Verify(ex.IsOpenAiCreditIssue == official && ex.Message.Contains("credit_balance_exhausted"),
                    "provider context on JSON, SSE and nested failed responses");
            }
        }
        Verify(OpenAiPlatform.Url("credits")?.EndsWith("/billing/credit-grants") == true &&
            OpenAiPlatform.Url("https://example.org") == null, "only fixed billing destinations");

        var folder = Path.Combine(root, "billing");
        using (var store = new WorkspaceStore(folder))
        {
            store.SaveModelProfiles(new ModelProfiles(Official.Id, [Official]));
            store.Save(new Conversation { ModelId = Official.Id, Title = "额度提示", Messages = [
                new() { IsUser = true, Text = "是否正常使用" },
                new() { ModelLabel = "gpt-6.3-astra", State = ReplyState.Failed, Notice = credit.Message,
                    IsOpenAiCreditIssue = credit.IsOpenAiCreditIssue }
            ] });
        }
        var window = Open(folder);
        try
        {
            var session = (WorkspaceSession)window.DataContext;
            session.OpenConversation(session.History.Single());
            var reply = session.Current.Messages.Last();
            Verify(reply.IsOpenAiCreditIssue, "credit actions persist across restart");
            foreach (var theme in new[] { Appearance.Dark, Appearance.Standard })
            {
                app.ApplyAppearance(theme);
                await Task.Delay(100);
                window.UpdateLayout();
                Verify(HasCreditButton(window), "credit actions visible in both themes");
                Capture((FrameworkElement)window.Content, Path.Combine(root, "billing-" + theme + ".png"));
            }
            var oldReply = new ChatMessage { ModelLabel = Official.Model, State = ReplyState.Failed, Notice = legacy };
            session.Current.Messages[1] = oldReply;
            window.UpdateLayout();
            Verify(HasCreditButton(window) && !oldReply.IsOpenAiCreditIssue, "legacy credit actions without rewriting history");
            session.SaveModel(Official with { BaseUrl = "https://example.org/v1", PresetId = "custom" }, true);
            window.UpdateLayout();
            Verify(!HasCreditButton(window), "no legacy billing referral on gateway");
        }
        finally { window.Close(); }

        static bool HasCreditButton(DependencyObject obj)
        {
            if (obj is Button { Tag: "credits", IsVisible: true }) return true;
            for (var i = 0; i < VisualTreeHelper.GetChildrenCount(obj); i++)
                if (HasCreditButton(VisualTreeHelper.GetChild(obj, i))) return true;
            return false;
        }
        Console.WriteLine("Verified API balance, spend limits, rate limits, provider routing and billing actions.");
    }
}
