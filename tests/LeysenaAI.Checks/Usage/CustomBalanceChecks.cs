using System.IO;
using System.Net;
using System.Net.Http;
using System.Windows;
using System.Windows.Controls;
using LeysenaAI;

internal static partial class Checks
{
    private sealed class CustomBalanceMock : HttpMessageHandler
    {
        internal string Json = """{"data":{"balance":12345}}""";
        internal HttpStatusCode Status = HttpStatusCode.OK;
        internal ModelProvider Protocol = ModelProvider.Compatible;
        internal int Requests;
        internal TaskCompletionSource<HttpResponseMessage>? Waiting;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Requests++;
            Verify(request.Method == HttpMethod.Get && request.Content == null &&
                request.RequestUri!.AbsoluteUri == "https://gateway.example:8443/api/balance", "custom balance uses the selected origin and port");
            var header = Protocol switch
            {
                ModelProvider.Claude => "x-api-key",
                ModelProvider.Gemini => "x-goog-api-key",
                _ => "Authorization"
            };
            Verify(request.Headers.GetValues(header).Single() == (header == "Authorization" ? "Bearer " : "") + "fixture-secret" &&
                request.Headers.Count(h => h.Key is "Authorization" or "x-api-key" or "x-goog-api-key") == 1,
                "balance request uses exactly one credential matching the model protocol");
            if (Waiting != null) return Waiting.Task;
            var response = new HttpResponseMessage(Status) { Content = new StringContent(Json) };
            if (Status == HttpStatusCode.Found) response.Headers.Location = new Uri("https://other.example/");
            return Task.FromResult(response);
        }
    }

    private static async Task CustomBalanceChecks(string root)
    {
        var mock = new CustomBalanceMock();
        var folder = Path.Combine(root, "custom-balance");
        using var store = new WorkspaceStore(folder, mock);
        var api = new ModelSettings
        {
            PresetId = "custom", Provider = ModelProvider.Compatible, BaseUrl = "https://gateway.example:8443/v1",
            ApiKey = "fixture-secret", Model = "sample"
        };
        var config = CustomBalanceSettings.For(api, "/api/balance", "data.balance", "CNY", 0.01m);
        var model = api with { CustomBalance = config };
        Task<ProviderBalance> Read(ModelSettings profile) => CustomBalanceReader.ReadDetailsAsync(profile, store, default);
        async Task Reject(ModelSettings profile)
        {
            try { await Read(profile); throw new InvalidOperationException("invalid custom balance accepted"); }
            catch (AssistantException error) { Verify(!error.Message.Contains("fixture-secret"), "no gateway body or key in errors"); }
        }
        foreach (var invalid in new[]
        {
            api, model with { Id = Guid.NewGuid() }, model with { Provider = ModelProvider.Claude },
            model with { BaseUrl = "https://other.example/v1" }, model with { BaseUrl = api.BaseUrl + "/tenant" },
            model with { CustomBalance = config with { Field = "data..balance" } },
            model with { CustomBalance = config with { Multiplier = 0 } },
            model with { CustomBalance = config with { Currency = "??" } }
        })
        {
            Verify(!CustomBalanceReader.Supports(invalid), "balance mapping is optional and bound to the connection and protocol");
            await Reject(invalid);
        }
        foreach (var path in new[] { "https://other.example", "//other.example/x", "/\\other.example", "/x/../balance",
                     "/%2Fother", "/api?token=fixture-secret", "/api#secret", "/fixture-secret", "/sk-other-key", "/x\r\ny" })
            await Reject(model with { CustomBalance = config with { Path = path } });
        await Reject(model with { ApiKey = "" });
        await Reject(model with { ApiKey = "invalid\nkey" });
        try { await CustomBalanceReader.ReadDetailsAsync(model, store, new CancellationToken(true)); throw new InvalidOperationException(); }
        catch (OperationCanceledException) { Verify(mock.Requests == 0, "no credential dispatch before validation or after cancellation"); }

        foreach (var protocol in Enum.GetValues<ModelProvider>())
        {
            mock.Protocol = protocol;
            var connection = api with { Provider = protocol };
            var profile = connection with { CustomBalance = CustomBalanceSettings.For(connection, "/api/balance", "data.balance", "CNY", .01m) };
            Verify(await Read(profile) is { Display: "¥123.45", Limit: null }, "scaled gateway amount for " + protocol);
        }
        mock.Protocol = ModelProvider.Compatible;
        mock.Json = """{"data":[{"remaining":"0"}]}""";
        Verify((await Read(model with { CustomBalance = config with { Field = "data.0.remaining", Currency = "USD" } })).Display == "$0.00",
            "array paths, explicit zero and no conversion between currencies");
        mock.Json = """{"data":{"balance":"-4.75"}}""";
        Verify((await Read(model with { CustomBalance = config with { Currency = "credits", Multiplier = 1 } })).Display == "-4.75 积分",
            "negative and fractional gateway credits stay intact");
        foreach (var json in new[] { """{"data":{"balance":null}}""", """{"data":{"balance":"NaN"}}""",
                     """{"data":{"balance":2,"balance":3}}""", """{"code":401,"data":{"balance":10}}""",
                     """{"success":false,"data":{"balance":10}}""", """{"error":"fixture-secret","data":{"balance":10}}""",
                     """{"data":{"balance":1e50}}""", "fixture-secret", new string('x', 140 * 1024) })
        {
            mock.Json = json;
            await Reject(model);
        }
        var sent = mock.Requests;
        mock.Status = HttpStatusCode.Found;
        await Reject(model);
        Verify(mock.Requests == sent + 1, "custom balance redirects are never followed");
        var unsafeProfile = model with { CustomBalance = config with { Path = "/api?token=fixture-secret" } };
        store.SaveModelProfiles(new ModelProfiles(model.Id, [unsafeProfile]));
        Verify(!File.ReadAllText(Path.Combine(folder, "models.json")).Contains("fixture-secret") &&
            store.LoadModelProfiles(out _).Items.Single().CustomBalance == null, "invalid secret-bearing routes are not persisted");

        var ui = new CustomBalanceMock();
        var data = Path.Combine(root, "custom-balance-editor");
        var uiStore = new WorkspaceStore(data, ui);
        using var session = new WorkspaceSession(uiStore);
        var editor = new ModelSettingsWindow(session);
        static void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        try
        {
            editor.PresetBox.SelectedItem = ModelPresets.Find("custom");
            editor.AddressBox.Text = api.BaseUrl;
            editor.KeyBox.Password = api.ApiKey;
            editor.ModelBox.Text = api.Model;
            Verify(editor.BalanceSection.Visibility == Visibility.Visible && editor.BalanceEnabled.IsChecked != true, "gateway balance defaults off");
            editor.BalanceEnabled.IsChecked = true;
            editor.BalancePathBox.Text = "/api/balance?token=fixture-secret";
            Click(editor.SaveButton);
            Verify(session.ConfiguredModels.Count == 0 && ui.Requests == 0, "invalid mapping cannot be saved or sent");
            editor.BalancePathBox.Text = config.Path;
            editor.BalanceMultiplierBox.Text = "0.01";
            Click(editor.BalancePreviewButton);
            for (var i = 0; i < 50 && !editor.BalanceResult.Text.Contains("¥123.45"); i++) await Task.Delay(10);
            Verify(editor.BalanceResult.Text.Contains("¥123.45") && ui.Requests == 1 && session.ConfiguredModels.Count == 0,
                "an unsaved connection can preview the exact displayed balance without affecting chat");
            ui.Waiting = new(TaskCreationOptions.RunContinuationsAsynchronously);
            Click(editor.BalancePreviewButton);
            editor.BalanceCurrencyBox.SelectedValue = "USD";
            ui.Waiting.SetResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(ui.Json) });
            ui.Waiting = null;
            await Task.Yield();
            Verify(!editor.BalanceResult.Text.Contains("¥"), "editing a mapping invalidates its pending preview");
            Click(editor.SaveButton);
            var saved = uiStore.LoadModelProfiles(out _).Items.Single();
            Verify(saved.CustomBalance is { Path: "/api/balance", Currency: "USD", Field: "data.balance", Multiplier: 0.01m } &&
                CustomBalanceReader.Supports(saved with { Model = "other-model" }) && saved.ApiKey.Length == 0,
                "query follows this connection across model changes and does not persist a plaintext credential");
            session.SelectModel(saved.Id, "other-model");
            session.RefreshQuotaAccount();
            await session.ChatQuota.RefreshAsync();
            Verify(session.ChatQuota.Amount == "$123.45" && !session.ChatQuota.HasMeter,
                "chat displays the selected gateway balance without inventing a plan allowance");
            editor.AddressBox.Text = api.BaseUrl + "/chat/completions";
            Verify(editor.BalanceEnabled.IsChecked == true, "equivalent normalized API route retains consent");
            editor.AddressBox.Text = "https://other.example/v1";
            editor.AddressBox.Text = api.BaseUrl;
            Verify(editor.BalanceEnabled.IsChecked != true && editor.BalancePathBox.Text == "", "address changes require fresh consent");
            editor.BalanceEnabled.IsChecked = true;
            editor.ProtocolBox.SelectedIndex = 2;
            Verify(editor.BalanceEnabled.IsChecked != true, "protocol changes require fresh consent");
            editor.ProtocolBox.SelectedIndex = 0;
            Click(editor.SaveButton);
            session.RefreshQuotaAccount();
            Verify(uiStore.LoadModelProfiles(out _).Items.Single().CustomBalance == null && !session.ChatQuota.ShowAmount &&
                !session.ChatQuota.HasBalanceReader, "removal clears the mapping and cached chat balance");
        }
        finally { editor.Close(); }
        Console.WriteLine("Verified custom gateway balances, preview, credential scope, persistence and removal.");
    }
}
