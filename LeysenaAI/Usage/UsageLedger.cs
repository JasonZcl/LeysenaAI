using System.IO;
using System.Text;
using System.Text.Json;

namespace LeysenaAI;

internal sealed partial class UsageLedger : ObservableModel
{
    internal event Action? PlanUsed;
    private readonly WorkspaceStore _store;
    private List<ApiUsage> _current = [], _monthRecords = [], _display = [];
    private DateTime _today;
    private DateTime _displayMonth;
    private string _warning = "", _draft = "", _feedback = "";
    private bool _visible;
    private DateTime _historyMonth;
    private List<ApiUsage> _history = [];
    private int _historyVersion;
    public UsageTrend Trend { get; } = new();

    private ModelPrice[] _prices = [];

    internal ModelPrice? PriceEntry(ModelSettings model)
    {
        var target = ToolBinding.For(model);
        return FindPrice(target);
    }

    private ModelPrice? FindPrice(ToolBinding target)
    {
        // Keep explicit legacy overrides distinct if a gateway used case-sensitive IDs.
        var exact = _prices.FirstOrDefault(item => item.Target == target);
        if (exact != null) return exact;
        var matches = _prices.Where(item => item.Target.ConnectionId == target.ConnectionId &&
            item.Target.Endpoint == target.Endpoint && ModelAvailability.IdComparer.Equals(item.Target.Model, target.Model));
        return matches.Take(2).ToArray() is [var unique] ? unique : null;
    }

    internal TokenRate? PriceFor(ModelSettings model) => PriceEntry(model)?.InDollars(_preferences.Rate);

    internal void SavePrice(ModelSettings model, TokenRate? rate, bool yuan = false)
    {
        if (!model.IsValid || rate is { Valid: false }) throw new AssistantException("请检查模型 ID 和单价。");
        var target = ToolBinding.For(model);
        var previous = FindPrice(target);
        var prices = _prices.Where(item => item.Target != previous?.Target).ToList();
        if (rate != null)
        {
            var item = new ModelPrice(target, rate, yuan);
            if (!item.InDollars(_preferences.Rate).Valid) throw new AssistantException("换算后单价过高，请检查输入金额和参考汇率。");
            prices.Add(item);
        }
        _store.SavePrices(prices.ToArray());
        _prices = prices.ToArray();
    }

    public UsageLedger(WorkspaceStore store)
    {
        _store = store;
        _today = DateTime.Today;
        try { _prices = store.LoadPrices().Where(p => p is { Target: not null, Rates.Valid: true }).ToArray(); }
        catch (Exception e) when (e is IOException or InvalidDataException or UnauthorizedAccessException or JsonException)
        {
            Warning = "无法读取自定义单价，请检查工具与计价设置。";
        }
        try { _preferences = store.LoadUsagePreferences(); }
        catch (Exception e) when (WorkspaceStore.IsReadError(e))
        {
            Warning = "预算或币种设置无法读取，保存新设置时会备份原文件。";
        }
        _rateDraft = RateValue;
        _displayMonth = CurrentMonth;
        _display = _monthRecords = _current = Load(CurrentMonth, out var warning);
        if (warning != null) Warning = warning;
        foreach (var item in _current) Tally(item);
        RebuildChoices();
        ResetBudgetDraft();
        UpdateBudgets();
    }

    private DateTime CurrentMonth => new(_today.Year, _today.Month, 1);
    public string MonthLabel => _displayMonth.ToString("yyyy 年 M 月");
    public bool CanAdvance => _displayMonth < CurrentMonth;
    public bool IsCurrent => !CanAdvance;
    public string Warning { get => _warning; internal set => Set(ref _warning, value); }
    public string BudgetText { get => _draft; set { if (Set(ref _draft, value)) Feedback = ""; } }
    public string Feedback { get => _feedback; private set => Set(ref _feedback, value); }
    private string EstimateLabel(List<ApiUsage> entries) =>
        entries.Count > 0 && entries.All(x => x.ChatGptPlan) ? "会员额度" :
        entries.Count > 0 && entries.All(x => !x.Cost.HasValue) ? "未估价" : Money(entries.Sum(x => x.Cost ?? 0));
    public string MonthlyCost => EstimateLabel(_display.Where(x => !x.ChatGptPlan).ToList());
    public string CurrentCost => EstimateLabel(_current);

    private bool NoReportedTokens => _display.Count > 0 && !_display.Any(x => x.Reported);
    public string TokenLabel => _display.Any(x => !x.Reported)
        ? $"已上报 Token（{_display.Count(x => x.Reported)}/{_display.Count} 次）" : "全部 Token";
    public string Tokens => NoReportedTokens ? "—" : $"{_display.Where(x => x.Reported).Sum(x => x.Total):N0}";
    public string Breakdown => NoReportedTokens ? "服务商未返回用量" :
        $"输入 {_display.Where(x => x.Reported).Sum(x => x.Input):N0}  ·  输出 {_display.Where(x => x.Reported).Sum(x => x.Output):N0}";
    public string Calls => $"{_display.Count:N0}";
    public string CallBreakdown => Empty ? "暂无调用记录" : string.Join("  ·  ", _display
        .GroupBy(x => x.Activity).OrderBy(g => g.Key == "聊天" ? 0 : g.Key == "测试连接" ? 1 : 2)
        .ThenByDescending(g => g.Count()).Select(g => $"{g.Key} {g.Count():N0} 次"));
    public string Coverage => !_display.Any(x => !x.ChatGptPlan) ? "暂无 API 调用" :
        $"已估价 {_display.Count(x => !x.ChatGptPlan && x.Cost.HasValue)} 次  ·  未估价 {_display.Count(x => !x.ChatGptPlan && !x.Cost.HasValue)} 次";
    public string PlanCalls => $"{_display.Count(x => x.ChatGptPlan):N0}";
    private bool ShowPlanStats => AllProviders || _provider.Key == "p:OpenAI" || _display.Any(x => x.ChatGptPlan);
    public string ServiceMetric => ShowPlanStats ? "会员调用" : "已上报用量";
    public string ServiceValue => ShowPlanStats ? PlanCalls : $"{_display.Count(x => x.Reported):N0}";
    public string ServiceDetail => ShowPlanStats ? PlanTokens :
        $"未返回用量 {_display.Count(x => !x.Reported):N0} 次";
    public string ServiceHint => ShowPlanStats ? "仅统计本机发起的会员请求，不折算为剩余次数" :
        "已返回输入和输出 Token 数的请求，单价缺失时仍显示为未估价";
    public string PlanTokens => !_display.Any(x => x.ChatGptPlan) ? "暂无会员调用" :
        !_display.Any(x => x.ChatGptPlan && x.Reported) ? "未返回 Token 用量" :
        $"{_display.Where(x => x.ChatGptPlan && x.Reported).Sum(x => x.Total):N0} tokens" +
        (_display.Any(x => x.ChatGptPlan && !x.Reported) ? " · 部分未返回" : "");
    public bool Empty => _display.Count == 0;
    public bool ShowProviders => AllProviders && !Empty && _connection == AnyConnection;
    public IEnumerable<object> ProviderRows => _display.GroupBy(ProviderKey)
        .OrderByDescending(g => g.Sum(x => x.Cost ?? 0)).ThenByDescending(g => g.Count())
        .Select(g => new
        {
            Key = g.Key, Label = ScopeName(g.Key), Calls = $"{g.Count():N0} 次",
            Tokens = g.Any(c => c.Reported) ? $"{g.Sum(x => x.Total):N0} tokens" : "未返回用量",
            Cost = EstimateLabel(g.Any(x => !x.ChatGptPlan) ? g.Where(x => !x.ChatGptPlan).ToList() : g.ToList())
        });

    public IEnumerable<object> Models => _display.GroupBy(x => (x.Provider, x.Model, x.Official, x.ChatGptPlan, x.ConnectionId))
        .OrderByDescending(g => g.Sum(x => x.Cost ?? 0)).ThenByDescending(g => g.Count())
        .Select(g => new
        {
            g.Key.Model,
            Provider = (g.Key.ChatGptPlan ? "ChatGPT 会员" : g.Key.Official ? "OpenAI 官方" : g.Key.Provider) +
                (g.Key.ConnectionId != Guid.Empty ? " · " + ScopeName(ConnectionKey(g.Key.ConnectionId)) : " · 早期记录"),
            Calls = g.Count().ToString("N0"),
            Input = g.Any(x => x.Reported) ? g.Sum(x => x.Input).ToString("N0") : "—",
            Output = g.Any(x => x.Reported) ? g.Sum(x => x.Output).ToString("N0") : "—",
            Cost = g.Key.ChatGptPlan ? "会员额度" : g.Any(x => x.Cost.HasValue) ? Money(g.Sum(x => x.Cost ?? 0)) : "未估价",
            Detail = $"缓存 {g.Sum(x => x.Cached):N0} tokens · 用量缺失 {g.Count(x => !x.Reported)} 次 · 搜索 {g.Sum(x => x.Searches)} 次 · 沙箱 {g.Sum(x => x.Containers)} 个"
        });

    internal void SetVisible(bool visible)
    {
        _visible = visible;
        if (visible) UpdateTrend();
    }

    private void UpdateAnalysis()
    {
        _display = Scope == All ? _monthRecords : _monthRecords.Where(Matches).ToList();
        UpdateLegacyHint();
        UpdateBudgets();
        UpdateTrend();
        Notify("");
    }

    // Load archived months only when the analysis page is opened. A late read must never
    // replace another month's chart or capture a stale connection or currency selection.
    private void UpdateTrend()
    {
        if (!_visible) return;
        if (_historyMonth != _displayMonth)
        {
            _historyMonth = _displayMonth;
            _history = [];
            _ = LoadHistoryAsync(_historyMonth, ++_historyVersion);
        }
        Trend.Update([.. _history.Where(Matches), .. _display], _displayMonth, Money,
            CanShowProvider ? "未找到可单独归到这个连接的调用" : null);
    }

    private async Task LoadHistoryAsync(DateTime month, int version)
    {
        var (items, error) = await Task.Run(() =>
        {
            var history = new List<ApiUsage>();
            string? error = null;
            for (var i = 1; i < 12 && version == Volatile.Read(ref _historyVersion); i++)
            {
                history.AddRange(Load(month.AddMonths(-i), out var warning));
                error ??= warning;
            }
            return (history, error);
        });
        if (version != _historyVersion) return;
        _history = items;
        if (error != null) Warning = error;
        if (items.Count > 0)
        {
            RebuildChoices();
            Notify(nameof(Providers));
            Notify(nameof(Connections));
            Notify(nameof(Provider));
            Notify(nameof(Connection));
            Notify(nameof(ShowOpenAiLinks));
        }
        if (_visible) UpdateTrend();
    }

    public void RefreshDate()
    {
        var today = DateTime.Today;
        if (_today == today) return;
        var previous = CurrentMonth;
        _today = today;
        if (previous != CurrentMonth)
        {
            _current = Load(CurrentMonth, out var warning);
            if (warning != null) Warning = warning;
            _spent.Clear();
            foreach (var item in _current) Tally(item);
            if (_displayMonth >= previous)
            {
                _displayMonth = CurrentMonth;
                _monthRecords = _current;
            }
            RebuildChoices();
        }
        UpdateAnalysis();
    }

    public void MoveMonth(int offset)
    {
        var target = offset == 0 ? CurrentMonth : _displayMonth.AddMonths(offset);
        if (target > CurrentMonth || target.Year < 2000 || target == _displayMonth) return;
        _displayMonth = target;
        string? warning = null;
        _monthRecords = target == CurrentMonth ? _current : Load(target, out warning);
        if (warning != null) Warning = warning;
        RebuildChoices();
        UpdateAnalysis();
    }

    public void Record(ApiUsage entry)
    {
        RefreshDate();
        var date = entry.At.LocalDateTime;
        var month = new DateTime(date.Year, date.Month, 1);
        if (month == CurrentMonth)
        {
            _current.Add(entry);
            Tally(entry);
        }
        else if (month == _displayMonth) _monthRecords.Add(entry);
        if (entry.ChatGptPlan) PlanUsed?.Invoke();
        try
        {
            AppendRecord(_store.UsagePath(month), entry);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            Warning = "部分用量暂时只保留在本次运行中，请检查工作区权限。";
        }
        if (month < _displayMonth && month >= _displayMonth.AddMonths(-11)) _historyMonth = default;
        if (!Providers.Any(c => c.Key == ProviderKey(entry)) ||
            entry.ConnectionId != Guid.Empty && !_connections.Any(c => c.Key == ConnectionKey(entry.ConnectionId)))
            RebuildChoices();
        UpdateAnalysis();
    }

    private static void AppendRecord(string path, ApiUsage entry)
    {
        // A valid final record may lack a newline. An interrupted write may also leave
        // a partial record. In either case keep the next call on its own line.
        using var file = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.Read);
        if (file.Length > 0)
        {
            file.Seek(-1, SeekOrigin.End);
            if (file.ReadByte() != '\n') file.WriteByte((byte)'\n');
        }
        file.Write(JsonSerializer.SerializeToUtf8Bytes(entry));
        file.WriteByte((byte)'\n');
    }

    private List<ApiUsage> Load(DateTime month, out string? warning)
    {
        warning = null;
        var entries = new List<ApiUsage>();
        try
        {
            var path = _store.UsagePath(month);
            if (!File.Exists(path)) return entries;
            foreach (var line in File.ReadLines(path))
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                try
                {
                    // Older versions could append a second JSON object after a missing newline.
                    var reader = new Utf8JsonReader(Encoding.UTF8.GetBytes(line),
                        new JsonReaderOptions { AllowMultipleValues = true });
                    while (reader.Read())
                    {
                        if (JsonSerializer.Deserialize<ApiUsage>(ref reader) is { Provider.Length: > 0, Model: not null,
                            Input: >= 0 and <= 10_000_000_000, Output: >= 0 and <= 10_000_000_000,
                            Cached: >= 0 and <= 10_000_000_000, Cost: null or >= 0 and <= 1_000_000_000 } call)
                            entries.Add(call);
                        else warning = "有用量记录不完整，已跳过。";
                    }
                }
                catch (JsonException) { warning = "有用量记录不完整，已跳过。"; }
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { warning = "用量文件无法读取，统计可能不完整。"; }
        return entries;
    }
}
