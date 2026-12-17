using System.ComponentModel;
using System.Windows.Media;

namespace LeysenaAI;

// The composer follows its selected connection. Model-specific rate limits and
// provider balances never enter the ChatGPT membership store.
internal sealed class ChatQuota : ObservableModel, IDisposable
{
    private readonly WorkspaceStore _store;
    private readonly Dictionary<(Guid Id, string Model), (PlanQuotaWindow[] Windows, DateTimeOffset At)> _limits = [];
    private static (Guid Id, string Model) LimitKey(ModelSettings settings) =>
        (settings.Id, settings.Model.ToUpperInvariant());
    private readonly Dictionary<Guid, (ProviderBalance Value, DateTimeOffset At)> _balances = [];
    private ModelSettings _active = ModelSettings.Unconfigured;
    private CancellationTokenSource? _pending;
    private DateTimeOffset _next, _nextDisplay;
    private string _error = "";
    private bool _disposed;

    internal ChatQuota(WorkspaceStore store, PlanQuotaMonitor plan)
    {
        _store = store;
        Plan = plan;
        plan.PropertyChanged += OnPlanChanged;
    }

    public PlanQuotaMonitor Plan { get; }
    public bool Membership => _active.HasChatGptPlan || (!_active.IsConnectionValid && Plan.Authorized);
    public bool Configured => Membership || _active.IsConnectionValid;
    public string Provider => Membership ? Plan.Plan : Configured ? _active.ConnectionLabel : "尚未选择模型";
    public string Subheading => Membership ?
        (_active.HasChatGptPlan && !_active.UsePlanFirst ? "会员接续 · " : "") + Plan.SourceName : _active.Model;
    private bool Custom => CustomBalanceReader.Supports(_active);
    public bool HasBalanceReader => !Membership && _active.IsAvailable && (Custom || ProviderBalanceReader.Supports(_active));
    internal string? Dashboard => Membership ? null : ProviderBalanceReader.Dashboard(_active);
    public bool HasDashboard => Dashboard != null;
    public bool ShowBalanceSettings => !Membership && Configured && !HasDashboard &&
        CustomBalanceReader.CanConfigure(_active) && _active.PresetId is not ("lmstudio" or "ollama");
    public bool CanRefresh => Membership ? Plan.CanRefresh : HasBalanceReader && _pending == null;
    public bool IsBusy => Membership ? Plan.IsBusy : _pending != null;
    public string RefreshLabel => Membership ? Plan.RefreshLabel : IsBusy ? "查询中…" : HasBalanceReader ? "刷新" : "随请求更新";
    public string RefreshHint => Membership ? Plan.RefreshHint : Custom ? "查询此连接配置的余额接口" :
        HasBalanceReader ? "从服务商官方接口查询余额或套餐" : "服务商返回限流信息后自动更新";
    public string AmountLabel => Membership ? "额外额度" : Custom ? "网关余额" : ProviderBalanceReader.Label(_active);
    public string Amount => Membership ? Plan.Credits : _balance?.Display ?? "";
    private ProviderBalance? _balance;
    public bool ShowAmount => Membership ? Plan.Snapshot?.Balance != null : Amount.Length != 0;
    public string ResetCount => Membership ? Plan.Outdated ? "待更新" :
        Plan.Snapshot?.ResetCredits is { } count ? $"{count} 次" : "未提供" : "不适用";
    public bool CanQueryResets => Membership && Plan.Authorized && Plan.UseWebsite && !Plan.IsBusy;
    public string ResetReason => !Membership ? "API 限流由服务商自动重置。" :
        !Plan.UseCodex ? "请先用同一账号的本机 Codex 查询重置次数。" :
        !Plan.Authorized ? "请先在模型中心授权 ChatGPT。" :
        Plan.Outdated ? "请先刷新额度。" : Plan.Snapshot?.ResetCredits == 0 ? "暂无可用重置次数。" :
        Plan.Snapshot?.ResetCredits == null ? "服务商未提供可用重置次数。" :
        Plan.CanReset ? "使用一次重置机会" : "当前没有可重置的额度窗口。";
    public QuotaMeter[] Meters { get; private set; } = [];
    public bool HasMeter => Meters.Length > 0;
    private QuotaMeter? Primary => Meters.Where(m => !m.Expired && (m.MainLimit || !Membership))
        .OrderBy(m => m.IsRateLimit).ThenBy(m => m.RemainingValue).FirstOrDefault();
    public bool ShowBalance => Primary != null && (!Membership || !Plan.Outdated);
    public bool NeedsAttention => Membership ? Plan.NeedsAttention : _error.Length > 0 || Meters.Any(m => m.Low);
    public DoubleCollection ShortcutArc => [ShowBalance ? Math.PI * 11 * Primary!.RemainingValue / 100 : 0, 40];
    public string LimitHint => ShowBalance ? $"{Primary!.Title} · {Primary.RemainingText}" :
        Membership ? Plan.LimitHint : ShowAmount ? $"{AmountLabel} · {Amount}" : IsBusy ? "查询额度中…" : "查看服务商额度";
    public string Summary => Provider + " · " + LimitHint;
    public string Hint => Membership ? Plan.Hint : Summary;
    public string Updated { get; private set; } = "";
    public bool ShowUpdated => Updated.Length > 0;
    public string Notice
    {
        get
        {
            if (Membership)
                return Plan.Notice.Length > 0 ? Plan.Notice : Plan.Unverified ? "官网快照，请核对浏览器账号。" : "";
            if (!Configured) return "选择模型后，这里会显示对应服务商的额度。";
            if (IsBusy) return "正在查询服务商额度…";
            if (_error.Length > 0) return _error;
            if (Meters.Any(m => m.Expired)) return "已到重置时间，等待下一次请求更新。";
            if (HasMeter)
            {
                if (_balance?.Windows.Length > 0 && ProviderBalanceReader.WeeklyOnly(_active))
                    return "此模型仅消耗每周额度。";
                if (_limits.TryGetValue(LimitKey(_active), out var limits) && limits.Windows[0].Bucket == "gateway")
                    return "网关返回的额度，具体以网关为准。";
                return _balance?.Windows.Length > 0 ? "" : "当前模型的 API 速率限制，随请求更新。";
            }
            if (ShowAmount) return "服务商仅返回余额，未提供周期限额。";
            if (_active.PresetId is "ollama" or "lmstudio") return "本地模型没有云端套餐额度。";
            return !_active.IsAvailable ? "请先在模型中心配置当前连接。" :
                "未取得周期额度。服务商随对话返回限流信息时，这里会自动更新。";
        }
    }
    public bool ShowNotice => Notice.Length != 0;

    private void OnPlanChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (Membership || !_active.IsConnectionValid) Rebuild();
    }

    internal void Select(ModelSettings settings)
    {
        if (_active == settings) return;
        _pending?.Cancel();
        _pending = null;
        _active = settings;
        _error = "";
        _next = _balances.TryGetValue(settings.Id, out var old) ? old.At.AddMinutes(5) : default;
        Plan.CancelReset();
        Rebuild();
    }

    internal void ForgetConnection(Guid id)
    {
        _balances.Remove(id);
        foreach (var key in _limits.Keys.Where(k => k.Id == id).ToArray()) _limits.Remove(key);
        if (_active.Id != id) return;
        _pending?.Cancel();
        _pending = null;
        _next = default;
        Rebuild();
    }

    internal void Observe(ModelSettings settings, PlanQuotaWindow[] windows, DateTimeOffset at)
    {
        if (_disposed || settings.HasChatGptPlan || windows.Length == 0 || settings.Id == Guid.Empty) return;
        var key = LimitKey(settings);
        if (_limits.TryGetValue(key, out var existing) && existing.At > at) return;
        if (_limits.Count >= 64 && !_limits.ContainsKey(key)) _limits.Remove(_limits.MinBy(k => k.Value.At).Key);
        _limits[key] = (windows, at);
        if (key == LimitKey(_active)) Rebuild();
    }

    internal void Tick()
    {
        if (_disposed || Membership) return;
        var now = DateTimeOffset.UtcNow;
        if (now >= _nextDisplay && (HasMeter || ShowUpdated)) Rebuild();
        if (now >= _next && CanRefresh) _ = RefreshAsync();
    }

    internal async Task RefreshAsync()
    {
        if (_disposed || Membership || !CanRefresh) return;
        var settings = _active;
        using var request = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        _pending = request;
        _error = "";
        _next = DateTimeOffset.UtcNow.AddMinutes(5);
        Notify("");
        try
        {
            var balance = CustomBalanceReader.Supports(settings)
                ? await CustomBalanceReader.ReadDetailsAsync(settings, _store, request.Token)
                : await ProviderBalanceReader.ReadDetailsAsync(settings, _store, request.Token);
            if (balance.Windows.Any(w => w.ResetsAt <= DateTimeOffset.UtcNow))
            {
                var current = balance.Windows.Where(w => w.ResetsAt == null || w.ResetsAt > DateTimeOffset.UtcNow).ToArray();
                if (current.Length == 0) throw new AssistantException("服务商返回的额度已过期，请稍后刷新。");
                balance = ProviderBalance.Plan(balance.Display, current);
            }
            if (_pending == request && !request.IsCancellationRequested)
                _balances[settings.Id] = (balance, DateTimeOffset.UtcNow);
        }
        catch (Exception ex)
        {
            if (_pending != request) return;
            _error = ex is AssistantException ? ex.Message : "查询余额失败，请检查网络后重试。";
            _balances.Remove(settings.Id);
        }
        finally
        {
            if (_pending == request)
            {
                _pending = null;
                Rebuild();
            }
        }
    }

    private void Rebuild()
    {
        var now = DateTimeOffset.UtcNow;
        _nextDisplay = now.AddSeconds(10);
        _balance = null;
        DateTimeOffset? at = null;
        if (Membership)
        {
            Meters = Plan.Meters;
            at = Plan.Snapshot?.FetchedAt;
        }
        else
        {
            var meters = new List<QuotaMeter>();
            if (_balances.TryGetValue(_active.Id, out var balance) && now - balance.At <= TimeSpan.FromMinutes(10))
            {
                var windows = balance.Value.Windows;
                if (windows.Any(w => w.ResetsAt <= now))
                {
                    _balances.Remove(_active.Id);
                    _next = default;
                }
                var weekly = !Custom && ProviderBalanceReader.WeeklyOnly(_active);
                foreach (var window in windows)
                    if (!(window.ResetsAt <= now) && (!weekly || window.Minutes == 10080))
                        meters.Add(new QuotaMeter(window, now));
                if (windows.Length == 0 || meters.Count > 0)
                {
                    _balance = balance.Value;
                    at = balance.At;
                }
            }
            if (_limits.TryGetValue(LimitKey(_active), out var limits) && now - limits.At <= TimeSpan.FromMinutes(10))
            {
                meters.AddRange(limits.Windows.Select(w => new QuotaMeter(w, now)));
                if (at == null || at > limits.At) at = limits.At;
            }
            Meters = meters.ToArray();
            foreach (var meter in Meters)
                if (meter.ResetAt is { } reset && reset > now && reset < _nextDisplay) _nextDisplay = reset;
        }
        Updated = at is { } time ? $"更新于 {time.LocalDateTime:MM/dd HH:mm:ss}" : "";
        Notify("");
    }

    public void Dispose()
    {
        _disposed = true;
        Plan.PropertyChanged -= OnPlanChanged;
        _pending?.Cancel();
        _pending = null;
    }
}
