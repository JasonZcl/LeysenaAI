using System.Globalization;
using System.IO;
using System.Text.Json;

namespace LeysenaAI;

internal sealed class UsageLedger : ObservableModel
{
    private readonly WorkspaceStore _store;
    private List<ApiUsage> _current = [];
    private List<ApiUsage> _display = [];
    private DateTime _today = DateTime.Today;
    private DateTime _displayMonth;
    private decimal _budget;
    private string _warning = "";
    private string _draft = "";
    private string _feedback = "";

    private ModelPrice[] _prices = [];

    internal TokenRate? PriceFor(ModelSettings model)
    {
        var target = ToolBinding.For(model);
        return _prices.FirstOrDefault(p => p.Target == target)?.Rates;
    }

    internal void SavePrice(ModelSettings model, TokenRate? rate)
    {
        if (!model.IsValid || rate is { Valid: false }) throw new AssistantException("请检查模型 ID 和单价。");
        var target = ToolBinding.For(model);
        var prices = _prices.Where(item => item.Target != target).ToList();
        if (rate != null) prices.Add(new ModelPrice(target, rate));
        _store.SavePrices(prices.ToArray());
        _prices = prices.ToArray();
    }

    public UsageLedger(WorkspaceStore store)
    {
        _store = store;
        try { _prices = store.LoadPrices().Where(p => p is { Target: not null, Rates.Valid: true }).ToArray(); }
        catch (Exception e) when (e is IOException or InvalidDataException or UnauthorizedAccessException or JsonException)
        {
            Warning = "无法读取自定义单价，请检查工具与计价设置。";
        }
        try { _budget = Math.Clamp(store.LoadBudget(), 0m, 1_000_000m); }
        catch (Exception e) when (e is IOException or InvalidDataException or UnauthorizedAccessException or JsonException)
        {
            Warning = "预算设置无法读取，请重新设置。";
        }
        _draft = _budget == 0 ? "" : _budget.ToString(CultureInfo.InvariantCulture);
        _displayMonth = CurrentMonth;
        _display = _current = Load(CurrentMonth);
    }

    private DateTime CurrentMonth => new(_today.Year, _today.Month, 1);
    public string MonthLabel => _displayMonth.ToString("yyyy 年 M 月");
    public bool CanAdvance => _displayMonth < CurrentMonth;
    public bool IsCurrent => !CanAdvance;
    public string Warning { get => _warning; internal set => Set(ref _warning, value); }
    public string BudgetText { get => _draft; set { if (Set(ref _draft, value)) Feedback = ""; } }
    public string Feedback { get => _feedback; private set => Set(ref _feedback, value); }
    private static string EstimateLabel(List<ApiUsage> entries) =>
        entries.Count > 0 && entries.All(x => x.ChatGptPlan) ? "会员额度" :
        entries.Count > 0 && entries.All(x => !x.Cost.HasValue) ? "未估价" : ApiUsage.Money(entries.Sum(x => x.Cost ?? 0));
    public string MonthlyCost => EstimateLabel(_display);
    public string CurrentCost => EstimateLabel(_current);
    private decimal Spent => _current.Sum(x => x.Cost ?? 0);
    public string Tokens => $"{_display.Sum(x => x.Total):N0}";
    public string Breakdown => $"输入 {_display.Sum(x => x.Input):N0}  ·  输出 {_display.Sum(x => x.Output):N0}";
    public string Calls => $"{_display.Count:N0}";
    public string ScheduledCalls => $"定时任务 {_display.Count(x => x.Activity == "定时任务"):N0} 次";
    public string Coverage => _display.Count == 0 ? "还没有调用记录" :
        $"已估价 {_display.Count(x => x.Cost.HasValue)} 次  ·  未估价 {_display.Count(x => !x.ChatGptPlan && !x.Cost.HasValue)} 次" +
        (_display.Any(x => x.ChatGptPlan) ? $"  ·  会员 {_display.Count(x => x.ChatGptPlan)} 次" : "");
    public string BudgetLabel => _budget == 0 ? "尚未设置月预算" : $"{CurrentCost} / {ApiUsage.Money(_budget)}";
    public double BudgetPercent => _budget == 0 ? 0 : (double)Math.Min(100, Spent * 100 / _budget);
    public string Alert => BudgetPercent >= 100 ? "本月预估费用已达预算" :
        BudgetPercent >= 80 ? "本月预估费用已达预算的 80%" : "";
    public bool HasAlert => Alert.Length > 0;
    public bool Empty => _display.Count == 0;

    public IEnumerable<object> Models => _display.GroupBy(x => (x.Provider, x.Model, x.Official, x.ChatGptPlan))
        .OrderByDescending(g => g.Sum(x => x.Cost ?? 0)).ThenByDescending(g => g.Count())
        .Select(g => new
        {
            g.Key.Model, Provider = g.Key.ChatGptPlan ? "ChatGPT 会员" : g.Key.Official ? "OpenAI 官方" : g.Key.Provider,
            Calls = g.Count().ToString("N0"),
            Input = g.Any(x => x.Reported) ? g.Sum(x => x.Input).ToString("N0") : "—",
            Output = g.Any(x => x.Reported) ? g.Sum(x => x.Output).ToString("N0") : "—",
            Cost = g.Key.ChatGptPlan ? "会员额度" : g.Any(x => x.Cost.HasValue) ? ApiUsage.Money(g.Sum(x => x.Cost ?? 0)) : "—",
            Detail = $"缓存 {g.Sum(x => x.Cached):N0} tokens · 用量缺失 {g.Count(x => !x.Reported)} 次 · 搜索 {g.Sum(x => x.Searches)} 次 · 沙箱 {g.Sum(x => x.Containers)} 个"
        });

    public IEnumerable<object> Days
    {
        get
        {
            var days = _display.GroupBy(x => x.At.LocalDateTime.Day).ToDictionary(g => g.Key, g => g.Sum(x => x.Cost ?? 0));
            var peak = Math.Max(.000001m, days.Values.DefaultIfEmpty().Max());
            return Enumerable.Range(1, DateTime.DaysInMonth(_displayMonth.Year, _displayMonth.Month)).Select(day =>
            {
                var amount = days.GetValueOrDefault(day);
                return new { Height = amount == 0 ? 2 : Math.Max(5, (double)(amount / peak * 55)),
                    Label = $"{day} 日  ·  {ApiUsage.Money(amount)}", Active = amount > 0 };
            });
        }
    }

    public void SaveBudget()
    {
        var raw = BudgetText.Trim();
        decimal value = 0;
        if (raw.Length > 0 && (!decimal.TryParse(raw, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out value) ||
            value is < 0 or > 1_000_000 || decimal.Round(value, 2) != value))
        {
            Feedback = "请输入 0 到 1000000 之间的美元金额，最多两位小数。";
            return;
        }
        try
        {
            _store.SaveBudget(value);
            _budget = value;
            Feedback = value == 0 ? "已关闭预算提醒" : "已保存月预算";
            Notify("");
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            Feedback = "无法保存预算，请检查工作区权限。";
        }
    }

    public void RefreshDate()
    {
        if (_today == DateTime.Today) return;
        var previous = CurrentMonth;
        _today = DateTime.Today;
        if (previous == CurrentMonth) return;
        _current = Load(CurrentMonth);
        if (_displayMonth >= previous) _displayMonth = CurrentMonth;
        if (_displayMonth == CurrentMonth) _display = _current;
        Notify("");
    }

    public void MoveMonth(int offset)
    {
        var target = offset == 0 ? CurrentMonth : _displayMonth.AddMonths(offset);
        if (target > CurrentMonth || target.Year < 2000) return;
        _displayMonth = target;
        _display = target == CurrentMonth ? _current : Load(target);
        Notify("");
    }

    public void Record(ApiUsage entry)
    {
        RefreshDate();
        _current.Add(entry);
        try
        {
            File.AppendAllText(_store.UsagePath(CurrentMonth), JsonSerializer.Serialize(entry) + "\n");
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            Warning = "部分用量暂时只保留在本次运行中，请检查工作区权限。";
        }
        Notify("");
    }

    private List<ApiUsage> Load(DateTime month)
    {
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
                    if (JsonSerializer.Deserialize<ApiUsage>(line) is { Input: >= 0 and <= 10_000_000_000,
                        Output: >= 0 and <= 10_000_000_000, Cost: null or >= 0 and <= 1_000_000_000 } call)
                        entries.Add(call);
                    else Warning = "有用量记录不完整，已跳过。";
                }
                catch (JsonException) { Warning = "有用量记录不完整，已跳过。"; }
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Warning = "用量文件无法读取，统计可能不完整。"; }
        return entries;
    }
}
