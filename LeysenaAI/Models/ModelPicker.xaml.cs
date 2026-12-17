using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace LeysenaAI;

public partial class ModelPicker : UserControl
{
    private sealed record Connection(ModelSettings[] Profiles)
    {
        public ModelSettings Profile => Profiles[0];
        public bool Contains(Guid id) => Profiles.Any(profile => profile.Id == id);
    }

    private sealed record Row(string Label, string Detail, Geometry Icon, bool IsCurrent, string? Value = null,
        Guid ConnectionId = default)
    {
        public string Tooltip => Detail.Length > 0 ? $"{Label} · {Detail}" : Label;
    }

    private sealed record PerformanceOption(string Label, string? Value);

    private static readonly PerformanceOption[] Speeds =
        [new("网关默认", null), new("标准", "default"), new("快速", "priority")];
    private static PerformanceOption[] Efforts(ModelSettings model) =>
        [new("模型默认", null), .. model.Efforts().Select(value => new PerformanceOption(ProviderCapabilities.EffortLabel(value), value))];

    private readonly Dictionary<Guid, ModelDirectory> _catalogs = [];
    private WorkspaceSession? _workspace;
    private Connection[] _connections = [];
    private Connection? _connection;
    private CancellationTokenSource? _loading;
    private string? _catalogError;
    private bool _blockedQuery;
    private Action<Row>? _acceptOption;

    internal event Action? Dismiss;
    internal event Action? Accepted;
    internal event Action<bool>? ManageConnections;

    public ModelPicker() => InitializeComponent();

    internal void Open(WorkspaceSession workspace)
    {
        _workspace = workspace;
        _connections = workspace.ConfiguredModels
            .GroupBy(profile => (profile.Provider, profile.BaseUrl.TrimEnd('/'), Key: profile.ResolveKey(), profile.Billing, profile.ChatGptAccountId))
            .Select(group => new Connection(group.ToArray())).ToArray();
        var connection = _connections.FirstOrDefault(item => item.Contains(workspace.Settings.Id))
            ?? _connections.FirstOrDefault(item => item.Profile.CanBrowseCatalog)
            ?? _connections.FirstOrDefault();
        ShowBrowser();
        QueryBox.Clear();
        SelectConnection(connection);
    }

    internal void ResetCatalog()
    {
        _catalogs.Clear();
        _loading?.Cancel();
        _loading = null;
        _connection = null;
    }

    private void SelectConnection(Connection? connection)
    {
        if (_connection?.Profile.Id != connection?.Profile.Id)
        {
            _loading?.Cancel();
            _loading = null;
            _catalogError = null;
        }
        _connection = connection;
        UpdateBrowser();
        if (connection?.Profile.CanBrowseCatalog == true &&
            (!_catalogs.TryGetValue(connection.Profile.Id, out var catalog) || catalog.NeedsRefresh))
            _ = LoadCatalogAsync(connection.Profile);
    }

    private async Task LoadCatalogAsync(ModelSettings profile)
    {
        if (_workspace == null || _loading != null || !ModelSettings.TryGetAddress(profile.BaseUrl, out var address))
            return;

        using var cancellation = new CancellationTokenSource();
        _loading = cancellation;
        _catalogError = null;
        UpdateBrowser();
        try
        {
            ModelDirectory? plan = null;
            if (profile.HasChatGptPlan)
            {
                try
                {
                    plan = await _workspace.ChatGpt.CatalogAsync(profile.ChatGptAccountId, cancellation.Token);
                    if (!ReferenceEquals(_loading, cancellation)) return;
                    _catalogs[profile.Id] = plan;
                    if (profile.UsePlanFirst) return;
                }
                catch (AssistantException) when (!profile.UsePlanFirst && ReferenceEquals(_loading, cancellation))
                {
                    // A signed-out fallback account must not hide the primary API catalog.
                }
            }
            var catalog = await OfficialModelCatalog.ForConnectionAsync(_workspace.Client, profile, address, cancellation.Token);
            if (ReferenceEquals(_loading, cancellation))
                _catalogs[profile.Id] = plan == null ? catalog : catalog.MergePlan(plan);
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
        catch (AssistantException error)
        {
            if (ReferenceEquals(_loading, cancellation))
                _catalogError = error.Message;
        }
        finally
        {
            if (ReferenceEquals(_loading, cancellation))
            {
                _loading = null;
                UpdateBrowser();
            }
        }
    }

    private void UpdateBrowser()
    {
        if (_workspace == null)
            return;

        var current = _workspace.Settings;
        var profile = _connection?.Profile;
        var query = QueryBox.Text.Trim();
        var directory = profile == null ? null : _catalogs.GetValueOrDefault(profile.Id);

        UpdateConnectionControls(profile);
        UpdatePerformanceControls(current);
        _blockedQuery = false;
        var rows = _connection is { Profile.CanBrowseCatalog: true } connection
            ? MatchingModels(connection, current, directory, query)
            : new List<Row>();

        ModelsList.ItemsSource = query.Length == 0 ? rows : rows.OrderBy(row =>
            !ModelAvailability.IdComparer.Equals(row.Value, query)).ToArray();
        ModelsList.Visibility = Visible(rows.Count > 0);
        ManualButton.Visibility = Visible(CanEnterModel(profile, directory, rows, query));
        ManualText.Text = $"使用模型 ID  {query}";
        CatalogStatus.Text = CatalogMessage(profile, directory, rows.Count);
        CatalogStatus.Visibility = Visible(CatalogStatus.Text.Length > 0);
        CatalogStatus.ToolTip = _catalogError;
    }

    private void UpdateConnectionControls(ModelSettings? profile)
    {
        var hasConnection = profile != null;
        ConnectionBar.Visibility = Visible(hasConnection);
        ConnectionText.Text = profile == null ? "" : ConnectionDescription(profile);
        ConnectionButton.IsEnabled = _connections.Length > 1;
        ConnectionArrow.Visibility = Visible(ConnectionButton.IsEnabled);
        RefreshButton.IsEnabled = profile?.CanBrowseCatalog == true && _loading == null;
        QueryBox.IsEnabled = hasConnection;
        ManageText.Text = hasConnection ? "管理连接" : "添加连接";
        ManageIcon.Content = Icon(hasConnection ? "IconSettings" : "IconAdd");
    }

    private void UpdatePerformanceControls(ModelSettings current)
    {
        // Browsing another connection does not select a model on that connection.
        PerformancePanel.Visibility = Visible(_connection?.Contains(current.Id) == true && current.CanTunePerformance);
        SpeedValue.Text = PerformanceLabel(Speeds, current.ServiceTier);
        SpeedAction.Visibility = Visible(current.CanSetSpeed());
        EffortAction.Visibility = Visible(current.Efforts().Length > 0);
        EffortValue.Text = PerformanceLabel(Efforts(current), current.EffectiveEffort());
    }

    private List<Row> MatchingModels(Connection connection, ModelSettings current, ModelDirectory? directory, string query)
    {
        var profile = connection.Profile;
        var planOnly = profile.UsePlanFirst;
        var service = planOnly ? "chatgpt" : ModelAvailability.Service(profile);
        var now = DateTimeOffset.UtcNow;
        var seen = new HashSet<string>(ModelAvailability.IdComparer);
        var rows = new List<Row>();
        var containsCurrent = connection.Contains(current.Id);

        bool Blocked(string id)
        {
            if (directory?.IsExcluded(id) == true) return true;
            if (directory?.PlanNames?.ContainsKey(id) == true) return false;
            return ModelAvailability.IsRetired(id, service, now);
        }

        _blockedQuery = query.Length > 0 && Blocked(query);
        if (containsCurrent && current.IsAvailable) AddSaved(current);
        foreach (var saved in connection.Profiles.Where(item => item.IsAvailable))
            AddSaved(saved);

        if (directory != null)
        {
            var connectionId = containsCurrent ? current.Id : profile.Id;
            foreach (var model in directory.Models)
                if (!Blocked(model)) AddModel(model, model, connectionId);
        }
        return rows;

        void AddSaved(ModelSettings saved)
        {
            if (Blocked(saved.Model)) return;
            if (planOnly && directory != null && directory.PlanNames?.ContainsKey(saved.Model) != true) return;
            var model = directory == null ? saved.Model : ModelAvailability.ResolveSpelling(directory.Models, saved.Model);
            AddModel(model, string.IsNullOrWhiteSpace(saved.Name) ? model : saved.Name, saved.Id);
        }

        void AddModel(string model, string label, Guid id)
        {
            var matches = model.Contains(query, StringComparison.OrdinalIgnoreCase) ||
                label.Contains(query, StringComparison.OrdinalIgnoreCase);
            if (!matches || !seen.Add(model)) return;

            var active = current.Id == id && ModelAvailability.IdComparer.Equals(current.Model, model);
            var detail = model == label ? profile.ConnectionLabel : model;
            if (directory?.PlanNames?.GetValueOrDefault(model) is { } planName)
            {
                if (label == model) label = planName;
                detail = model + " · 会员可用";
            }
            rows.Add(new Row(label, detail, Icon("IconModel"), active, model, id));
        }
    }

    private bool CanEnterModel(ModelSettings? profile, ModelDirectory? directory, List<Row> rows, string query)
    {
        if (profile?.CanBrowseCatalog != true || _blockedQuery || !ModelSettings.IsModelName(query)) return false;
        if (profile.UsePlanFirst && directory != null) return false;
        return !rows.Exists(row => ModelAvailability.IdComparer.Equals(row.Value, query));
    }

    private string CatalogMessage(ModelSettings? profile, ModelDirectory? directory, int matches)
    {
        if (profile == null) return "保存 API 连接后，可在这里搜索和选择模型。";
        if (!profile.CanBrowseCatalog) return "请到「管理连接」补充 API 密钥。";
        if (_loading != null) return "正在读取模型列表…";
        if (_blockedQuery) return "该型号已停用或不可用，请选择其他模型。";
        if (_catalogError != null)
            return matches > 0 ? "暂时无法刷新模型列表。" : "无法读取模型列表，可直接输入模型 ID。";

        if (directory is { Models.Count: 0, HasExclusions: true }) return "已过滤不可用型号，当前目录没有可选模型。";
        if (directory is { Models.Count: 0 } && profile.UsePlanFirst) return "此账号没有可选的会员模型。";
        if (directory == null || directory.Models.Count == 0) return "此连接未返回模型列表，可直接输入模型 ID。";
        if (matches == 0) return "没有匹配的模型。";
        return directory.IsPublic ? "官网公开型号，实际权限以账号为准。" : "";
    }

    private static string PerformanceLabel(PerformanceOption[] options, string? value) =>
        options.FirstOrDefault(option => option.Value == value)?.Label ?? value ?? options[0].Label;

    private static string ConnectionDescription(ModelSettings profile) =>
        $"{profile.ConnectionLabel} · {(profile.HasChatGptPlan ? profile.BillingLabel : ModelPresets.ProtocolName(profile.Provider))}";

    private static Visibility Visible(bool value) => value ? Visibility.Visible : Visibility.Collapsed;
    private Geometry Icon(string key) => (Geometry)FindResource(key);

    private void Query_Changed(object sender, TextChangedEventArgs e) => UpdateBrowser();
    private void Refresh_Click(object sender, RoutedEventArgs e)
    {
        if (_connection?.Profile is { CanBrowseCatalog: true } profile)
            _ = LoadCatalogAsync(profile);
    }

    private void Manage_Click(object sender, RoutedEventArgs e) => ManageConnections?.Invoke(_connections.Length == 0);

    private void UseModel(Guid connectionId, string model)
    {
        if (_workspace?.SelectModel(connectionId, model) == true)
            Accepted?.Invoke();
    }

    private void Manual_Click(object sender, RoutedEventArgs e)
    {
        if (_connection != null)
            UseModel(_connection.Profile.Id, QueryBox.Text.Trim());
    }

    private void Models_Click(object sender, MouseButtonEventArgs e)
    {
        if (RowUnderPointer(ModelsList, e) is { Value: { } model } row)
            UseModel(row.ConnectionId, model);
    }

    private void Options_Click(object sender, MouseButtonEventArgs e)
    {
        if (RowUnderPointer(OptionsList, e) is { } row)
            _acceptOption?.Invoke(row);
    }

    private static Row? RowUnderPointer(ListBox list, MouseButtonEventArgs e) =>
        (ItemsControl.ContainerFromElement(list, (DependencyObject)e.OriginalSource) as ListBoxItem)?.DataContext as Row;

    private void Connections_Click(object sender, RoutedEventArgs e) =>
        ShowOptions("选择连接", _connections.Select(item => new Row(ConnectionDescription(item.Profile),
            item.Profile.HasChatGptPlan && _workspace?.ChatGpt.Find(item.Profile.ChatGptAccountId) is { } account
                ? account.Label : item.Profile.Name.Length > 0 ? item.Profile.Name : item.Profile.BaseUrl, Icon("IconModel"),
            item == _connection, ConnectionId: item.Profile.Id)), row =>
        {
            SelectConnection(_connections.First(item => item.Profile.Id == row.ConnectionId));
            ShowBrowser();
        }, showPerformanceHint: false);

    private void Speed_Click(object sender, RoutedEventArgs e) => ShowPerformanceOptions(adjustSpeed: true);
    private void Effort_Click(object sender, RoutedEventArgs e) => ShowPerformanceOptions(adjustSpeed: false);

    private void ShowPerformanceOptions(bool adjustSpeed)
    {
        if (_workspace == null)
            return;
        var current = _workspace.Settings;
        if (_connection?.Contains(current.Id) != true) return;
        var value = adjustSpeed ? current.ServiceTier : current.EffectiveEffort();
        var options = adjustSpeed ? Speeds : Efforts(current);
        ShowOptions(adjustSpeed ? "速度" : "思考强度", options.Select(option =>
            new Row(option.Label, "", Icon(adjustSpeed ? "IconClock" : "IconSettings"), option.Value == value, option.Value)),
            row =>
            {
                if (_workspace.Settings == current)
                    _workspace.SetModelPerformance(adjustSpeed ? row.Value : current.ServiceTier,
                        adjustSpeed ? current.ReasoningEffort : row.Value);
                UpdateBrowser();
                ShowBrowser();
            }, showPerformanceHint: true);
    }

    private void ShowOptions(string title, IEnumerable<Row> rows, Action<Row> accept, bool showPerformanceHint)
    {
        _acceptOption = accept;
        OptionsTitle.Text = title;
        OptionsList.ItemsSource = rows.ToArray();
        OptionsHint.Visibility = Visible(showPerformanceHint);
        BrowserPanel.Visibility = Visibility.Collapsed;
        OptionsPanel.Visibility = Visibility.Visible;
        Dispatcher.BeginInvoke(() => FocusList(OptionsList), DispatcherPriority.Input);
    }

    private void ShowBrowser()
    {
        _acceptOption = null;
        OptionsPanel.Visibility = Visibility.Collapsed;
        BrowserPanel.Visibility = Visibility.Visible;
        Dispatcher.BeginInvoke(() =>
        {
            if (BrowserPanel.IsVisible)
            {
                if (QueryBox.IsEnabled)
                    QueryBox.Focus();
                else
                    ManageButton.Focus();
            }
        }, DispatcherPriority.Input);
    }

    private void Back_Click(object sender, RoutedEventArgs e) => ShowBrowser();

    private static void FocusList(ListBox list)
    {
        if (list.Items.Count == 0)
            return;
        var first = list.Items.OfType<Row>().FirstOrDefault(row => row.IsCurrent) ?? list.Items[0];
        list.SelectedItem = first;
        list.ScrollIntoView(first);
        list.UpdateLayout();
        (list.ItemContainerGenerator.ContainerFromItem(first) as ListBoxItem)?.Focus();
    }

    private void Picker_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape)
        {
            e.Handled = true;
            if (OptionsPanel.IsVisible)
                ShowBrowser();
            else
                Dismiss?.Invoke();
        }
        else if (e.Key == Key.Down && QueryBox.IsKeyboardFocused && ModelsList.Items.Count > 0)
        {
            e.Handled = true;
            FocusList(ModelsList);
        }
        else if (e.Key == Key.Enter && OptionsList.IsKeyboardFocusWithin && OptionsList.SelectedItem is Row option)
        {
            e.Handled = true;
            _acceptOption?.Invoke(option);
        }
        else if (e.Key == Key.Enter && QueryBox.IsKeyboardFocused && _blockedQuery)
        {
            // An exact retired ID can also be a prefix of a different, active model.
            e.Handled = true;
        }
        else if (e.Key == Key.Enter && (QueryBox.IsKeyboardFocused || ModelsList.IsKeyboardFocusWithin) &&
            (ModelsList.SelectedItem as Row ?? ModelsList.Items.OfType<Row>().FirstOrDefault()) is { Value: { } model } row)
        {
            e.Handled = true;
            UseModel(row.ConnectionId, model);
        }
        else if (e.Key == Key.Enter && QueryBox.IsKeyboardFocused && ManualButton.IsVisible)
        {
            e.Handled = true;
            Manual_Click(sender, e);
        }
    }
}
