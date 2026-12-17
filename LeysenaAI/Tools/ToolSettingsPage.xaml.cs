using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class ToolSettingsPage : UserControl
{
    private WorkspaceSession Session => (WorkspaceSession)DataContext;
    private ToolRow[] _rows = [];
    private readonly Dictionary<Guid, ModelDirectory> _catalogs = [];
    private CancellationTokenSource? _listing;

    public ToolSettingsPage() => InitializeComponent();

    internal void ShowPrice(Guid connectionId)
    {
        if (PriceConnection.Items.OfType<Option>().FirstOrDefault(row => row.Service?.Id == connectionId) is not { } row) return;
        PriceConnection.SelectedItem = row;
        Scroller.ScrollToEnd();
    }

    internal sealed record Option(string Label, ModelSettings? Service, bool Missing = false)
    {
        public string Detail => Service == null ? Label : $"{Service.ConnectionLabel} · {Service.BaseUrl}";
        public static Option For(ModelSettings service) => new(
            string.IsNullOrWhiteSpace(service.Name) ? $"{service.ConnectionLabel} · {service.Model}" :
            $"{service.Name} · {service.ConnectionLabel}", service);
    }

    internal sealed class ToolRow : ObservableModel
    {
        private readonly ModelSettings _main;
        private Option _selected;
        private string _model;
        public ChatTool Tool { get; }
        public string Title => Tool.Label();
        public string ModelLabel => Title + "模型 ID";
        public object Icon => Application.Current.FindResource(Tool switch
        {
            ChatTool.Search => "IconGlobe", ChatTool.Analyze => "IconUsage",
            ChatTool.Image => "IconPicture", _ => "IconVoice"
        });
        public string Description => Tool switch
        {
            ChatTool.Search => "可选 DeepSeek、百炼、Kimi、TokenHub、智谱、豆包等支持联网的连接。",
            ChatTool.Analyze => "可选支持代码执行的百炼、OpenAI、Claude、Gemini、Grok 或 Mistral 连接。",
            ChatTool.Image => "选择图片模型。智谱仅支持文生图。硅基流动修改图片需使用编辑模型。",
            _ => "实时语音仅可使用 OpenAI 官方连接。"
        };
        public List<Option> Choices { get; }
        public bool Locked => Selected.Service == null || Tool == ChatTool.Voice;
        public Option Selected
        {
            get => _selected;
            set
            {
                if (value == null || !Set(ref _selected, value)) return;
                Model = Suggested();
                Notify(nameof(Locked));
            }
        }
        public string Model { get => _model; set => Set(ref _model, value); }

        public ToolRow(WorkspaceSession session, ChatTool tool, ToolBinding? binding)
        {
            _main = session.Settings;
            Tool = tool;
            Choices = [new Option("跟随当前连接", null),
                .. session.ConfiguredModels.Where(x => ToolRouting.Supports(x, tool)).Select(Option.For)];
            _selected = Choices[0];
            if (binding != null)
            {
                var saved = Choices.FirstOrDefault(x => x.Service != null && binding.Matches(x.Service));
                if (saved == null)
                {
                    saved = new Option("连接已变更，请重选", null, true);
                    Choices.Add(saved);
                }
                _selected = saved;
            }
            _model = binding == null ? Suggested() : binding.Model ?? "";
        }

        private string Suggested()
        {
            var service = Selected.Service ?? _main;
            if (Selected.Service == null && (!ToolRouting.Supports(service, Tool) || !service.IsAvailable)) return "当前不可用，请选择服务";
            return ToolRouting.SuggestedModel(service, Tool);
        }

        public ToolBinding? Binding()
        {
            if (Selected.Missing) throw new AssistantException($"请重新选择{Title}服务。");
            if (Selected.Service == null) return null;
            var model = Tool == ChatTool.Voice ? RealtimeVoice.Model : Model.Trim();
            if (!ModelSettings.IsModelName(model)) throw new AssistantException($"请填写有效的{Title}模型 ID。");
            return ToolBinding.For(Selected.Service with { Model = model });
        }
    }

    private void Page_VisibilityChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        _listing?.Cancel();
        if (!IsVisible || DataContext is not WorkspaceSession) return;
        Scroller.ScrollToTop();
        Refresh();
    }

    private async void ModelList_Opened(object sender, EventArgs e)
    {
        var picker = (ComboBox)sender;
        var row = picker.DataContext as ToolRow;
        ModelSettings? Connection() => row == null ? (PriceConnection.SelectedItem as Option)?.Service : row.Selected.Service;
        var service = Connection();
        _listing?.Cancel();
        using var cancel = _listing = new CancellationTokenSource();
        try
        {
            // Clear the previous provider's list before awaiting the network. Keep any hand-typed ID.
            var vendor = service == null ? "" : ModelAvailability.Service(service);
            var imageOptions = row?.Tool == ChatTool.Image && service != null ? service.ImageSuggestions()
                .Where(id => !ModelAvailability.IsRetired(id, vendor, DateTimeOffset.UtcNow)).ToArray() : [];
            SetChoices(imageOptions);
            if (service == null || !service.CanBrowseCatalog || !ModelSettings.TryGetAddress(service.BaseUrl, out var address))
            {
                picker.Tag = "请先配置连接和密钥，也可手动填写 ID。";
                return;
            }
            picker.Tag = "正在读取模型目录…";
            if (!_catalogs.TryGetValue(service.Id, out var catalog) || catalog.NeedsRefresh)
            {
                var list = await OfficialModelCatalog.ForConnectionAsync(Session.Client, service, address, cancel.Token);
                if (cancel.IsCancellationRequested || service != Connection()) return;
                catalog = _catalogs[service.Id] = list;
            }
            var models = catalog.Models;
            picker.Tag = "没有可用目录，可手动输入模型 ID。";
            if (imageOptions.Length != 0)
                models = models.Where(ProviderCapabilities.MayGenerateImages)
                    .Concat(imageOptions.Where(id => !catalog.IsExcluded(id)))
                    .Distinct(ModelAvailability.IdComparer).ToArray();
            SetChoices(models);
        }
        catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
        catch (AssistantException)
        {
            if (!cancel.IsCancellationRequested) picker.Tag = "无法读取目录，可直接输入模型 ID。";
        }
        finally { if (_listing == cancel) _listing = null; }

        void SetChoices(IReadOnlyList<string> models)
        {
            var entered = ModelAvailability.ResolveSpelling(models, picker.Text);
            picker.ItemsSource = models;
            picker.SetCurrentValue(ComboBox.TextProperty, entered);
        }
    }

    private void Refresh(ToolPreferences? pending = null)
    {
        _listing?.Cancel();
        _catalogs.Clear();
        var preferences = pending ?? Session.ToolServices;
        _rows = new[] { ChatTool.Search, ChatTool.Analyze, ChatTool.Image, ChatTool.Voice }
            .Select(tool => new ToolRow(Session, tool, preferences.Get(tool))).ToArray();
        foreach (var row in _rows) row.PropertyChanged += (_, _) => ServiceStatus.Text = "有未保存的更改";
        Routes.ItemsSource = _rows;
        ServiceStatus.Text = Session.ConfiguredModels.Count == 0 ? "请先在「管理连接」中添加服务。" :
            _rows.Any(row => row.Selected.Missing) ? "连接已移除或地址已变更，请重新选择。" : "只能选择协议兼容的连接，实际能力取决于模型和账号权限。";
        var options = Session.ConfiguredModels.Select(Option.For).ToList();
        var duplicates = options.GroupBy(o => o.Label).Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet();
        for (var index = 0; index < options.Count; index++)
        {
            var option = options[index];
            if (duplicates.Contains(option.Label) && option.Service is { } connection)
                options[index] = option with { Label = $"{option.Label} · {connection.Id.ToString("N")[..8]}" };
        }
        PriceConnection.ItemsSource = options;
        PriceConnection.SelectedItem = options.FirstOrDefault(x => x.Service?.Id == Session.Settings.Id) ?? options.FirstOrDefault();
        if (PriceConnection.SelectedItem == null) LoadPrice();
    }

    private ToolPreferences Preferences() => new(_rows[0].Binding(), _rows[1].Binding(), _rows[2].Binding(), _rows[3].Binding());

    private void Back_Click(object sender, RoutedEventArgs e) => Session.OpenConversation(Session.Current);
    private void Usage_Click(object sender, RoutedEventArgs e) => Session.OpenUsage();

    private void Manage_Click(object sender, RoutedEventArgs e)
    {
        ToolPreferences? pending = null;
        try { pending = Preferences(); }
        catch (AssistantException) { }
        ((MainWindow)Window.GetWindow(this)).OpenModelSettings(false);
        Refresh(pending);
        if (pending != null && pending != Session.ToolServices) ServiceStatus.Text = "有未保存的更改";
    }

    private void SaveServices_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            Session.SaveToolServices(Preferences());
            ServiceStatus.Text = "已保存。新对话和现有对话均可使用，已创建的定时任务保持原设置。";
        }
        catch (AssistantException error) { ServiceStatus.Text = error.Message; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { ServiceStatus.Text = "保存失败，请检查工作区写入权限。"; }
    }

    private ModelSettings? PriceTarget => PriceConnection.SelectedItem is Option { Service: { } service }
        ? service with { Model = PriceModel.Text.Trim() } : null;

    private void PriceConnection_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (PriceModel == null) return;
        var service = (PriceConnection.SelectedItem as Option)?.Service;
        PriceModel.ItemsSource = null;
        PriceModel.Text = service?.Id == Session.Settings.Id ? Session.Settings.Model : service?.Model ?? "";
        LoadPrice();
    }

    private void PriceModel_Changed(object sender, TextChangedEventArgs e)
    {
        if (PriceStatus != null) LoadPrice();
    }

    private void LoadPrice()
    {
        var target = PriceTarget;
        var entry = target is { IsValid: true } ? Session.Usage.PriceEntry(target) : null;
        var rate = entry?.Rates;
        PriceCurrency.SelectedIndex = (entry?.Yuan ?? Session.Usage.Yuan) ? 1 : 0;
        SavePrice.IsEnabled = target is { IsValid: true };
        ResetPrice.IsEnabled = rate != null;
        InputPrice.Text = rate?.Input.ToString(CultureInfo.InvariantCulture) ?? "";
        CachePrice.Text = rate?.Cached.ToString(CultureInfo.InvariantCulture) ?? "";
        OutputPrice.Text = rate?.Output.ToString(CultureInfo.InvariantCulture) ?? "";
        PriceStatus.Text = !SavePrice.IsEnabled ? "请选择连接并填写模型 ID。" :
            rate != null ? "此模型正在使用自定义单价。" : "默认使用内置费率。缺少费率或用量时标为未估价。";
    }

    private void SavePrice_Click(object sender, RoutedEventArgs e)
    {
        static bool Read(TextBox box, out decimal value) => decimal.TryParse(box.Text.Trim(), NumberStyles.AllowDecimalPoint,
            CultureInfo.InvariantCulture, out value) && value is >= 0 and <= 1_000_000;
        if (!Read(InputPrice, out var input) || !Read(CachePrice, out var cache) || !Read(OutputPrice, out var output))
        {
            PriceStatus.Text = "请填写三项单价，范围 0 至 1000000。无缓存优惠时，缓存读取填输入单价。";
            return;
        }
        SetPrice(new TokenRate(input, cache, output));
    }

    private void ResetPrice_Click(object sender, RoutedEventArgs e) => SetPrice(null);

    private void SetPrice(TokenRate? price)
    {
        if (PriceTarget is not { IsValid: true } model) return;
        try
        {
            Session.Usage.SavePrice(model, price, PriceCurrency.SelectedIndex == 1);
            LoadPrice();
            PriceStatus.Text = price == null ? "已恢复默认计价。" : "已保存此连接和模型的单价。";
        }
        catch (AssistantException error) { PriceStatus.Text = error.Message; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { PriceStatus.Text = "保存失败，请检查工作区写入权限。"; }
    }
}
