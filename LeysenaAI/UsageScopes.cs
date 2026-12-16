using System.Globalization;

namespace LeysenaAI;

internal sealed record UsageChoice(string Key, string Label, string Parent = "");

internal sealed partial class UsageLedger
{
    internal const string All = "all";
    private static readonly UsageChoice AnyProvider = new(All, "全部服务商");
    private static readonly UsageChoice AnyConnection = new(All, "全部连接");
    private UsageChoice _provider = AnyProvider, _connection = AnyConnection;
    private UsageChoice[] _configured = [], _connections = [];
    private Dictionary<string, string?> _dashboards = [];
    private readonly Dictionary<string, decimal> _spent = [];
    private string _savedDraft = "";
    public UsageChoice[] Providers { get; private set; } = [AnyProvider];
    public UsageChoice[] Connections { get; private set; } = [AnyConnection];
    public UsageChoice Provider
    {
        get => _provider;
        set { if (value != null && value != _provider && Providers.Contains(value)) SelectScope(value.Key); }
    }
    public UsageChoice Connection
    {
        get => _connection;
        set
        {
            if (value != null && value != _connection && Connections.Contains(value))
                SelectScope(value == AnyConnection ? _provider.Key : value.Key);
        }
    }
    internal string Scope => _connection == AnyConnection ? _provider.Key : _connection.Key;
    public bool Filtered => Scope != All;
    public bool AllProviders => _provider == AnyProvider;
    public bool ShowOpenAiLinks => _provider.Key == "p:OpenAI" || Scope == All && Providers.Any(p => p.Key == "p:OpenAI");
    public bool HasDashboard => Dashboard != null && !ShowOpenAiLinks;
    internal string? Dashboard => _dashboards.GetValueOrDefault(Scope);
    private static string ProviderKey(ApiUsage item) =>
        "p:" + (item.ChatGptPlan || item.Official ? "OpenAI" : item.Provider);
    internal static string ConnectionKey(Guid id) => $"c:{id:N}";
    private static string ShortId(string key) => key[2..10];

    internal void SetConnections(IReadOnlyList<ModelSettings> profiles)
    {
        _configured = profiles.Where(p => p.Id != Guid.Empty).Select(p =>
            new UsageChoice(ConnectionKey(p.Id), string.IsNullOrWhiteSpace(p.Name) ? p.Label : p.Name,
                "p:" + (p.IsOfficialOpenAI ? "OpenAI" : p.ConnectionLabel))).ToArray();
        _dashboards = profiles.ToDictionary(p => ConnectionKey(p.Id), ProviderBalanceReader.Dashboard);
        foreach (var group in _configured.GroupBy(p => p.Parent))
        {
            var urls = group.Select(c => _dashboards[c.Key]).Distinct().ToArray();
            if (urls.Length == 1) _dashboards[group.Key] = urls[0];
        }
        RebuildChoices();
        UpdateAnalysis();
    }

    private void RebuildChoices()
    {
        var records = _monthRecords == _current ? _current : _current.Concat(_monthRecords);
        if (_historyMonth == _displayMonth) records = records.Concat(_history);
        var names = _configured.ToDictionary(c => c.Key);
        var providers = _configured.Select(c => c.Parent).ToHashSet();
        // A quiet month must not silently switch a historical account to "all".
        if (_provider != AnyProvider) providers.Add(_provider.Key);
        if (_connection != AnyConnection && !names.ContainsKey(_connection.Key))
            names.Add(_connection.Key, new(_connection.Key, "历史连接 · " + ShortId(_connection.Key), _connection.Parent));
        foreach (var item in records)
        {
            var group = ProviderKey(item);
            providers.Add(group);
            if (item.ConnectionId == Guid.Empty) continue;
            var key = ConnectionKey(item.ConnectionId);
            names.TryAdd(key, new(key, "历史连接 · " + ShortId(key), group));
        }
        foreach (var key in _preferences.Budgets.Keys)
        {
            if (key.StartsWith("p:", StringComparison.Ordinal)) providers.Add(key);
            if (key.StartsWith("c:", StringComparison.Ordinal))
                names.TryAdd(key, new(key, "历史连接 · " + ShortId(key)));
        }
        var duplicates = names.Values.GroupBy(c => c.Label).Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet();
        _connections = names.Values.Select(c => duplicates.Contains(c.Label)
            ? c with { Label = $"{c.Label} · {ShortId(c.Key)}" } : c).ToArray();
        Providers = [AnyProvider, .. providers.Order().Select(key => new UsageChoice(key, key[2..]))];
        var previous = Scope;
        SetSelection(previous);
        if (previous != Scope) ResetBudgetDraft();
    }

    private void SetSelection(string? key)
    {
        _connection = _connections.FirstOrDefault(c => c.Key == key) ?? AnyConnection;
        var parent = _connection == AnyConnection ? key : _connection.Parent;
        _provider = Providers.FirstOrDefault(p => p.Key == parent) ?? AnyProvider;
        Connections = [AnyConnection, .. _connections.Where(c => AllProviders || c.Parent == _provider.Key)];
    }

    internal void SelectScope(string? key)
    {
        SetSelection(key);
        ResetBudgetDraft();
        UpdateAnalysis();
    }

    // Only the automatic shortcut may broaden its selection. Manual filters and
    // budget links always refer to the exact scope the user chose.
    internal string? ChatScope(Guid connectionId)
    {
        if (connectionId == Guid.Empty) return null;
        var key = ConnectionKey(connectionId);
        var profile = _configured.FirstOrDefault(c => c.Key == key);
        if (profile == null || _monthRecords.Any(x => x.ConnectionId == connectionId)) return key;
        return _monthRecords.Any(x => IsLegacyFor(x, profile.Parent)) ? profile.Parent : key;
    }

    private static bool IsLegacyFor(ApiUsage item, string provider) =>
        item.ConnectionId == Guid.Empty && ProviderKey(item) == provider;

    private bool Matches(ApiUsage item) => _connection != AnyConnection
        ? item.ConnectionId != Guid.Empty && ConnectionKey(item.ConnectionId) == _connection.Key
        : AllProviders || ProviderKey(item) == _provider.Key;

    private string ScopeName(string key) => key == All ? "全部服务商" :
        key.StartsWith("p:", StringComparison.Ordinal) ? key[2..] :
        _connections.FirstOrDefault(c => c.Key == key)?.Label ?? "历史连接 · " + ShortId(key);

    public string LegacyHint { get; private set; } = "";
    public bool ShowLegacyHint => LegacyHint.Length != 0;
    public bool CanShowProvider => ShowLegacyHint && _connection != AnyConnection;
    public bool ShowUsageTotals => !Empty || !CanShowProvider;
    public string EmptyLabel => CanShowProvider ? "此连接暂无可单独统计的记录。" :
        Filtered ? "当前筛选下没有记录，可切换连接或月份。" : "这个月还没有记录。发送消息后，用量会自动出现在这里。";

    private void UpdateLegacyHint()
    {
        LegacyHint = "";
        if (AllProviders) return;
        var legacy = _monthRecords.Where(x => IsLegacyFor(x, _provider.Key)).ToList();
        if (legacy.Count == 0) return;
        if (_connection == AnyConnection)
        {
            LegacyHint = $"已包含 {legacy.Count:N0} 条早期记录。旧版未区分连接，这些记录只计入服务商和总用量。";
            return;
        }
        var tokens = legacy.Any(x => x.Reported) ? $"，已上报 {legacy.Where(x => x.Reported).Sum(x => x.Total):N0} 个 Token" : "";
        LegacyHint = $"{_provider.Label} 有 {legacy.Count:N0} 条早期记录{tokens}。旧版未记录所属连接。";
    }
    public string BudgetTitle => Scope == All ? "总月预算" : _connection == AnyConnection ? "服务商月预算" : "连接月预算";
    public string BudgetTarget => ScopeName(Scope);
    public string BudgetHint => $"设置「{BudgetTarget}」的独立月预算（{Unit}）。达到 80% 和 100% 时提醒。填 0 或清空关闭。";
    public string BudgetUnit => $"月预算（{Unit}）";
    private UsageBudget? Budget => _preferences.Budgets.GetValueOrDefault(Scope);
    private decimal Limit => Budget?.InDollars(_preferences.Rate) ?? 0;
    private decimal Spent => _spent.GetValueOrDefault(Scope);
    public bool HasBudget => IsCurrent && Budget != null;
    public string BudgetLabel => Budget == null ? "尚未设置月预算" :
        $"{Money(Spent)} / {Money(Limit)}  ·  " +
        (Spent > Limit ? $"已超出 {Money(Spent - Limit)}" : $"剩余 {Money(Limit - Spent)}");
    public double BudgetPercent => Limit == 0 ? 0 : (double)Math.Min(100, Spent * 100 / Limit);
    public bool BudgetWarning => BudgetPercent >= 80;
    public string Alert { get; private set; } = "";
    internal string? AlertKey { get; private set; }
    public bool HasAlert => AlertKey != null;
    public bool HasOtherBudgets => BudgetRows.Any(row => row.Key != Scope);
    public IEnumerable<BudgetRow> OtherBudgets => BudgetRows.Where(row => row.Key != Scope);
    public BudgetRow[] BudgetRows { get; private set; } = [];
    internal sealed record BudgetRow(string Key, string Label, string Detail, double Percent, bool Warn);

    private void Tally(ApiUsage item)
    {
        if (item.ChatGptPlan || item.Cost is not { } cost) return;
        void Add(string key) => _spent[key] = _spent.GetValueOrDefault(key) + cost;
        Add(All);
        Add(ProviderKey(item));
        if (item.ConnectionId != Guid.Empty) Add(ConnectionKey(item.ConnectionId));
    }

    private void UpdateBudgets()
    {
        BudgetRows = _preferences.Budgets.Select(pair =>
        {
            var amount = _spent.GetValueOrDefault(pair.Key);
            var max = pair.Value.InDollars(_preferences.Rate);
            var used = amount * 100 / max;
            var kind = pair.Key == All ? "总预算" : pair.Key.StartsWith("p:", StringComparison.Ordinal) ? "服务商" : "连接";
            var label = pair.Key == All ? kind : $"{kind} · {ScopeName(pair.Key)}";
            return new BudgetRow(pair.Key, label, $"{Money(amount)} / {Money(max)}  ·  {decimal.Floor(used):0}%",
                (double)Math.Min(100, used), used >= 80);
        }).OrderByDescending(row => row.Percent).ToArray();
        var alerts = BudgetRows.Where(row => row.Warn).ToArray();
        var first = alerts.FirstOrDefault();
        AlertKey = first?.Key;
        Alert = first == null ? "" : $"{first.Label}  ·  " +
            (first.Percent >= 100 ? "本月预估费用已达预算" : "本月预估费用已达预算的 80%") +
            (alerts.Length > 1 ? $"（共 {alerts.Length} 项提醒）" : "");
    }

    private void ResetBudgetDraft()
    {
        var amount = Budget is { } b && b.Yuan == Yuan ? b.Amount : ConvertUsd(Limit);
        _draft = _savedDraft = amount == 0 ? "" : amount < .01m ? amount.ToString("0.######", CultureInfo.InvariantCulture) :
            decimal.Round(amount, 2, MidpointRounding.AwayFromZero).ToString("0.##", CultureInfo.InvariantCulture);
        _feedback = "";
    }

    public void SaveBudget()
    {
        if (!IsCurrent) return;
        var raw = BudgetText.Trim();
        if (Budget != null && raw == _savedDraft)
        {
            Feedback = "已保存" + BudgetTitle;
            return;
        }
        decimal value = 0;
        if (raw.Length > 0 && (!decimal.TryParse(raw, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out value) ||
            value is < 0 or > 100_000_000 || decimal.Round(value, 2) != value))
        {
            Feedback = $"请输入 0 到 100000000 之间的{Unit}金额，最多两位小数。";
            return;
        }
        var budgets = new Dictionary<string, UsageBudget>(_preferences.Budgets);
        if (value == 0) budgets.Remove(Scope);
        else budgets[Scope] = new(value, Yuan);
        if (!StorePreferences(_preferences with { Budgets = budgets }))
        {
            Feedback = "无法保存预算，请检查工作区权限。";
            return;
        }
        ResetBudgetDraft();
        Feedback = value == 0 ? "已关闭此项提醒" : "已保存" + BudgetTitle;
        UpdateBudgets();
        Notify("");
    }
}
