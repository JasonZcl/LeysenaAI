using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using LeysenaAI;

internal static partial class Checks
{
    private sealed class ModelCatalogUiMock : HttpMessageHandler
    {
        internal bool AllDisabled;
        internal int Requests;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Verify(request.Method == HttpMethod.Get && request.RequestUri?.AbsoluteUri == "https://models.example/v1/models",
                "model catalog UI uses only the configured mock endpoint");
            Requests++;
            var json = AllDisabled
                ? """{"data":[{"id":"GPT-4-32K"},{"id":"legacy-private","active":false},{"id":"MINIMAX-M4","status":"OFFLINE"}]}"""
                : """{"data":[{"id":"GPT-4-32K"},{"id":"legacy-private","status":"dIsAbLeD"},{"id":"MiniMax-M4"},{"id":"minimax-m4"}]}""";
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(json, Encoding.UTF8, "application/json")
            });
        }
    }

    private static async Task ModelCatalogUiChecks(string root)
    {
        static void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        static async Task WaitFor(Func<bool> ready, string description)
        {
            for (var i = 0; i < 200 && !ready(); i++) await Task.Delay(10);
            Verify(ready(), description);
        }

        var mock = new ModelCatalogUiMock();
        var store = new WorkspaceStore(Path.Combine(root, "model-catalog-ui"), mock);
        var saved = new ModelSettings
        {
            Provider = ModelProvider.Compatible, PresetId = "custom", BaseUrl = "https://models.example/v1",
            Model = "minimax-m4", ServiceTier = "priority", ReasoningEffort = "high"
        };
        var retired = saved with { Id = Guid.NewGuid(), Model = "gPt-4-32k" };
        var disabled = saved with { Id = Guid.NewGuid(), Model = "Legacy-Private" };
        store.SaveModelProfiles(new ModelProfiles(saved.Id, [saved, retired, disabled]));
        using var session = new WorkspaceSession(store);
        var picker = new ModelPicker();
        var editor = new ModelSettingsWindow(session);
        try
        {
            picker.Open(session);
            await WaitFor(() => mock.Requests > 0 && picker.RefreshButton.IsEnabled, "chat catalog loaded");
            Verify(picker.ModelsList.Items.Count == 1, "saved retired and disabled IDs stay hidden, including case variants");
            picker.QueryBox.Text = "mInImAx-M4";
            Verify(picker.ModelsList.Items.Count == 1 && picker.ManualButton.Visibility != Visibility.Visible,
                "case-insensitive exact search suppresses duplicate manual entry");
            // Read the value used by the picker, independently of the saved display label.
            var value = new TextBlock();
            value.SetBinding(TextBlock.TextProperty, new Binding("Value") { Source = picker.ModelsList.Items[0] });
            Verify(value.Text == "MiniMax-M4", "the picker carries the upstream spelling instead of the stored casing");
            Verify(session.SelectModel(saved.Id, value.Text) && session.Settings.Model == "MiniMax-M4",
                "selection keeps the exact ID when it differs from the saved model only by case");
            picker.QueryBox.Text = "legacy-PRIVATE";
            Verify(picker.ModelsList.Items.Count == 0 && picker.ManualButton.Visibility != Visibility.Visible &&
                picker.CatalogStatus.Text.Contains("不可用"), "disabled private model cannot be reintroduced by changing case");
            picker.QueryBox.Text = "Private/New-Deployment";
            Verify(picker.ManualButton.Visibility == Visibility.Visible, "unlisted custom deployments remain manually selectable");

            async Task FetchEditor()
            {
                var previous = mock.Requests;
                Click(editor.FetchModelsButton);
                await WaitFor(() => mock.Requests > previous && editor.CatalogProgress.Visibility != Visibility.Visible,
                    "model center catalog loaded");
            }

            editor.ModelBox.Text = "MINIMAX-m4";
            await FetchEditor();
            Verify(editor.ModelBox.Items.Cast<string>().SequenceEqual(["MiniMax-M4"]) && editor.ModelBox.Text == "MiniMax-M4",
                "model center resolves an existing input to the upstream spelling");
            mock.AllDisabled = true;
            await FetchEditor();
            Verify(editor.ModelBox.Items.Count == 0, "a successful all-disabled refresh clears earlier editor choices");
            picker.QueryBox.Clear();
            var beforeRefresh = mock.Requests;
            Click(picker.RefreshButton);
            await WaitFor(() => mock.Requests > beforeRefresh && picker.RefreshButton.IsEnabled, "chat catalog refreshed");
            Verify(picker.ModelsList.Items.Count == 0, "all-disabled catalog overrides the cached list and current selection");
            Verify(session.ConfiguredModels.Select(m => m.Model).SequenceEqual([saved.Model, retired.Model, disabled.Model]),
                "browsing catalogs never rewrites legacy profiles");

            var other = saved with { Id = Guid.NewGuid(), BaseUrl = "https://other.example/v1", Model = "Other",
                ServiceTier = "default", ReasoningEffort = "low" };
            session.SaveModel(other, use: true);
            // The user is browsing the first gateway while the conversation still uses the second one.
            picker.QueryBox.Text = "MiniMax";
            Verify(picker.PerformancePanel.Visibility != Visibility.Visible,
                "browsing another gateway cannot edit the active model's performance");
            Verify(session.SelectModel(saved.Id, "MiniMax-M4") && session.Settings.Model == "MiniMax-M4" &&
                session.Settings.ServiceTier == "priority" && session.Settings.ReasoningEffort == "high",
                "switching connections with canonicalized model casing preserves the selected profile's performance");
            picker.QueryBox.Clear();
            Verify(picker.PerformancePanel.Visibility == Visibility.Visible && picker.SpeedValue.Text == "快速" &&
                picker.EffortValue.Text == "high", "the selected connection displays its own performance options");
        }
        finally
        {
            picker.ResetCatalog();
            editor.Close();
        }
    }
}
