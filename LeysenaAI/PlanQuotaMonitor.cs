using System.Windows.Media;

namespace LeysenaAI;

// A provider window is independent of the month selected in the local API ledger.
internal sealed class QuotaMeter(PlanQuotaWindow window, DateTimeOffset now, bool single = false)
{
    public bool Expired => window.ResetsAt <= now;
    public DateTimeOffset? ResetAt => window.ResetsAt;
    public bool Low => !Expired && window.UsedPercent >= 80;
    public bool Empty => !Expired && window.UsedPercent >= 100;
    public bool MainLimit => window.Bucket == "codex";
    internal bool IsRateLimit => window.Bucket == "api";
    public double RemainingValue => Expired ? 0 : 100 - window.UsedPercent;
    public string Period => window.Minutes switch
    {
        null => "当前周期",
        int m when m % 1440 == 0 => $"{m / 1440} 天",
        int m when m % 60 == 0 => $"{m / 60} 小时",
        int m => $"{m} 分钟"
    };
    public string Title => window.Bucket is "api" or "budget" ? window.Label : (window.Label.Length > 0 ? window.Label + " · " : "") +
        (window.Minutes == 10080 ? "每周限额" : Period + "限额");
    public string CardPeriod => window.Bucket is "api" or "budget" ? window.Label :
        (window.Label.Length > 0 ? window.Label + " · " : "") + (window.Minutes switch {
            int m when m % 1440 == 0 => $"{m / 1440}d",
            int m when m % 60 == 0 => $"{m / 60}h",
            _ => Period
        });
    public string ResetLabel => window.ResetsAt is { } at ? $"{at.LocalDateTime:yyyy/MM/dd HH:mm:ss}（本地时间）" : "服务商未提供";
    public DoubleCollection Arc => [Math.PI * (68 - 6) / 6 * RemainingValue / 100, 44];
    public string RemainingText => Expired ? "等待更新" : "剩余 " + Remaining;
    private static string Percent(double value) => value switch
    {
        > 0 and < 0.1 => "<0.1%",
        > 99.9 and < 100 => ">99.9%",
        _ => $"{value:0.#}%"
    };
    public string Remaining => Expired ? "—" : Percent(100 - window.UsedPercent);
    public string Used => Expired ? "等待更新" : $"已用 {Percent(window.UsedPercent)}";
    public string ResetTime => window.ResetsAt is { } reset ? $"本地时间 {reset.LocalDateTime:MM/dd HH:mm}" : "";
    private TimeSpan TimeLeft => (window.ResetsAt ?? now) - now;
    public bool ShowPace => single && window.Minutes > 0 && TimeLeft.TotalMinutes > 0 && TimeLeft.TotalMinutes <= window.Minutes;
    public double Elapsed => ShowPace ? 100 * (1 - TimeLeft.TotalMinutes / window.Minutes!.Value) : 0;
    public string Pace => Empty ? "当前周期额度已用完" :
        TimeLeft.TotalDays >= 1 ? $"均分剩余额度，每天约用总额度的 {Percent((100 - window.UsedPercent) / TimeLeft.TotalDays)}" :
        TimeLeft.TotalHours >= 1 ? $"均分剩余额度，每小时约用总额度的 {Percent((100 - window.UsedPercent) / TimeLeft.TotalHours)}" :
        "距离本周期重置不足 1 小时";
    public string Countdown
    {
        get
        {
            if (window.ResetsAt is not { } reset) return "未提供重置时间";
            if (Expired) return "已到重置时间";
            var delta = reset - now;
            if (delta.TotalMinutes < 1) return "不到 1 分钟后重置";
            // A just-read "5 days 22 hours" must not lose an hour to the first render.
            var remaining = delta.TotalDays >= 1 ? TimeSpan.FromHours(Math.Ceiling(delta.TotalHours))
                : TimeSpan.FromMinutes(Math.Ceiling(delta.TotalMinutes));
            return (remaining.Days > 0 ? $"{remaining.Days}天" + (remaining.Hours > 0 ? $"{remaining.Hours}小时" : "") :
                remaining.Hours > 0 ? $"{remaining.Hours}小时" + (remaining.Minutes > 0 ? $"{remaining.Minutes}分钟" : "") :
                $"{remaining.Minutes}分钟") + "后重置";
        }
    }

    public string Detail => string.Join("\n", new[] { Used, ResetTime, ShowPace ? $"周期已过 {Percent(Elapsed)}，{Pace}" : "" }.Where(s => s.Length > 0));
}

internal sealed class PlanQuotaMonitor(Func<CancellationToken, Task<PlanQuotaSnapshot>>? read, bool useCodex = false) : ObservableModel, IDisposable
{
    private PlanQuotaSnapshot? _snapshot;
    private (string Name, string Price, DateTimeOffset ReadAt)? _verifiedPlan;
    private CancellationTokenSource? _pending;
    private DateTimeOffset _nextCheck, _nextDisplay;
    private Guid _accountId, _sessionId;
    private string _email = "";
    private bool _authorized, _disposed, _requested;
    private string _error = "";
    private DateTimeOffset _now;
    private bool _pasted, _direct;
    internal Guid AccountId => _accountId;
    internal PlanQuotaSnapshot? Snapshot => _snapshot;
    internal bool Authorized => _authorized;
    public bool UseCodex { get; private set; } = useCodex;
    public bool UseWebsite => !UseCodex;

    internal static async Task<PlanQuotaSnapshot> ReadCodexAsync(ProxySettings proxy, CancellationToken token)
    {
        var result = await CodexQuotaReader.ReadAsync(token, proxy);
        return PlanQuotaSnapshot.Parse(result.Account, result.Limits, DateTimeOffset.UtcNow);
    }

    public QuotaMeter[] Meters { get; private set; } = [];
    public QuotaMeter[] MainMeters { get; private set; } = [];
    public bool HasData => _snapshot != null;
    public bool IsBusy => _pending != null;
    public bool CanRefresh => !_disposed && !IsBusy && !IsConfirming && (UseWebsite || _accountId == Guid.Empty || _authorized);
    public bool Outdated => HasData && (_error.Length > 0 || _now - _snapshot!.FetchedAt > TimeSpan.FromMinutes(10) || Meters.Any(m => m.Expired));
    private bool IsWebSnapshot => UseWebsite && HasData && !_direct;
    internal bool Unverified => IsWebSnapshot && _snapshot!.Email.Length == 0;
    public string RefreshLabel => IsBusy ? "同步中…" : UseWebsite && !_authorized ? "读取官网" : HasData ? "刷新" : "同步额度";
    public string RefreshHint => UseWebsite ? "优先使用模型中心账号。需要读取官网时，请将 Edge、Chrome 或 Brave 的用量页保持在前台" :
        "使用本机 Codex 登录状态刷新，不发送对话";
    // A plan response may update the percentage without naming the subscription.
    // Keep a recent, matched plan label in this session. Never carry over old credits.
    private bool UseVerifiedPlan => _direct && _snapshot?.Plan == "ChatGPT" &&
        _verifiedPlan is { } plan && _now - plan.ReadAt <= TimeSpan.FromMinutes(10);
    private string? PlanName => UseVerifiedPlan ? _verifiedPlan?.Name : _snapshot?.Plan;
    public string Plan => PlanName is { Length: > 0 } name && name != "ChatGPT"
        ? name.StartsWith("ChatGPT ", StringComparison.OrdinalIgnoreCase) ? name : "ChatGPT " + name
        : _authorized ? "ChatGPT 会员" : HasData ? "ChatGPT" : "尚未连接 ChatGPT";
    public string PlanPrice => (UseVerifiedPlan ? _verifiedPlan?.Price : _snapshot?.PlanPrice) ?? "";
    public bool HasPrice => PlanPrice.Length != 0;
    public string Credits => Outdated ? "待更新" : _snapshot?.Balance is { Length: > 0 } balance ? balance : "未提供";
    public string LimitHint => ShowBalance ? $"{Primary!.Title} · {Primary.RemainingText}" :
        Outdated ? "额度待更新" : IsBusy ? "正在同步额度…" : "查看会员额度";
    private static string Mask(string email)
    {
        var index = email.IndexOf('@');
        return index > 0 ? email[..1] + "***" + email[index..] : "";
    }
    internal string AccountHint => Mask(_email);
    internal string SourceName => UseCodex ? "本机 Codex" : IsWebSnapshot ? (_pasted ? "手动粘贴" : "ChatGPT 官网") : "模型中心";
    public string Source => string.Join("  ·  ", new[] { SourceName,
        Unverified ? "请核对网页账号" : Mask(_snapshot?.Email ?? _email),
        _snapshot is { } snapshot ? $"{snapshot.FetchedAt.LocalDateTime:MM/dd HH:mm:ss} " + (IsWebSnapshot ? "读取" : "更新") : ""
    }.Where(x => x.Length > 0));
    public string Notice => _consuming ? "正在重置并重新查询额度…" : IsBusy ? UseCodex ? "正在读取本机 Codex 的会员额度…" : "正在同步额度。如已打开官网，请保持用量页在前台。" :
        _error.Length > 0 ? _error + (HasData ? " 正在显示上次读数。" : "") :
        _accountId != Guid.Empty && !_authorized ? "当前会员未授权或已退出，请在模型中心重新登录。" :
        Outdated ? "上次读数已过期，请刷新后查看当前额度。" :
        _result.Length > 0 ? _result :
        UseWebsite ? HasData ? "" : _authorized ? "点击“同步额度”，可从登录时使用的浏览器读取剩余额度。" :
            "可直接从系统浏览器读取官网用量，无需安装 Codex。" :
        !HasData ? "使用本机已登录的 Codex 查看剩余额度和重置时间。" : "";
    public bool HasWarning => _error.Length > 0 || Outdated || !CanRefresh && !IsBusy && !IsConfirming;
    public bool NeedsAttention => HasWarning || Meters.Any(m => m.Low);
    private QuotaMeter? Primary { get; set; }
    public bool ShowBalance => Primary != null && !Outdated;
    public string Summary => (IsWebSnapshot && ShowBalance ? "官网 · " : "") + LimitHint;
    public string Hint => HasData ? string.Join("\n", new[] { Source }
        .Concat(Meters.Select(m => $"{m.Title}   剩余 {m.Remaining}   ·   {m.Countdown}"))
        .Append(Notice).Where(line => line.Length > 0)) : Notice;

    internal void SetAccount(Guid id, ChatGptAccount? account)
    {
        var email = account?.Email.Trim() ?? "";
        var authorized = account?.Granted == true;
        var sessionId = account?.SessionId ?? Guid.Empty;
        if (id == _accountId && _sessionId == sessionId && _email == email && _authorized == authorized) return;
        _accountId = id;
        _sessionId = sessionId;
        _email = email;
        _authorized = authorized;
        Reset();
    }

    internal void SelectSource(bool codex)
    {
        if (UseCodex == codex) return;
        UseCodex = codex;
        Reset();
    }

    private void Reset()
    {
        _pending?.Cancel();
        _pending = null;
        _snapshot = null;
        _verifiedPlan = null;
        _confirmation = null;
        _consuming = false;
        _result = "";
        _pasted = _direct = false;
        _error = "";
        _requested = false;
        _nextCheck = default;
        UpdateDisplay(DateTimeOffset.UtcNow);
    }

    internal bool ImportWebsite(PlanQuotaSnapshot snapshot, Guid accountId, bool pasted, bool direct = false)
    {
        if (_disposed || UseCodex || _accountId != accountId || snapshot.Windows.Length == 0) return false;
        if (_email.Length > 0 && snapshot.Email.Length > 0 &&
            !_email.Equals(snapshot.Email, StringComparison.OrdinalIgnoreCase)) return false;
        if ((direct && !_authorized) || _snapshot?.FetchedAt > snapshot.FetchedAt) return false;
        if (!direct && !pasted && _authorized && _email.Length > 0 && snapshot.Email.Length > 0 &&
            snapshot.Plan is not ("" or "ChatGPT"))
            _verifiedPlan = (snapshot.Plan, snapshot.PlanPrice, snapshot.FetchedAt);
        _snapshot = snapshot;
        _direct = direct;
        _pasted = pasted;
        _error = "";
        UpdateDisplay(DateTimeOffset.UtcNow);
        return true;
    }

    internal void ClearWebsite()
    {
        if (!UseWebsite) return;
        _verifiedPlan = null;
        if (_direct) UpdateDisplay(DateTimeOffset.UtcNow);
        else Reset();
    }

    internal void ApplyAccountReading(Guid id, PlanQuotaSnapshot snapshot, bool website)
    {
        if (_snapshot == snapshot || _snapshot?.FetchedAt >= snapshot.FetchedAt) return;
        if (ImportWebsite(snapshot, id, false, !website) && !website) _pending?.Cancel();
    }

    internal async Task SyncWebsiteAsync(Func<CancellationToken, Task<PlanQuotaSnapshot?>> lookup)
    {
        if (UseCodex || !CanRefresh) return;
        var previous = _snapshot;
        using var request = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        _pending = request;
        UpdateDisplay(DateTimeOffset.UtcNow);
        try
        {
            var reading = await lookup(request.Token).WaitAsync(request.Token);
            if (_pending != request || _snapshot != previous) return;
            if (reading == null || !ImportWebsite(reading, _accountId, false))
                _error = "未能确认官网额度。请核对账号，或在「更多」中导入额度。";
        }
        catch (Exception error)
        {
            if (_pending == request && _snapshot == previous)
                _error = error is AssistantException ? error.Message : "未能自动同步。可在「更多」中导入官网额度。";
        }
        finally
        {
            if (_pending == request)
            {
                _pending = null;
                UpdateDisplay(DateTimeOffset.UtcNow);
            }
        }
    }

    private void UpdateDisplay(DateTimeOffset now)
    {
        _now = now;
        var showPace = _snapshot?.Windows.Length == 1 && _error.Length == 0 && now - _snapshot.FetchedAt <= TimeSpan.FromMinutes(10);
        Meters = _snapshot?.Windows.Select(w => new QuotaMeter(w, now, showPace)).ToArray() ?? [];
        MainMeters = Meters.Where(m => m.MainLimit).ToArray();
        Primary = MainMeters.MinBy(m => m.RemainingValue);
        _nextDisplay = now.AddSeconds(30);
        Notify("");
    }

    internal void Tick()
    {
        if (_disposed) return;
        var now = DateTimeOffset.UtcNow;
        if (HasData && (now >= _nextDisplay || _snapshot!.Windows.Any(w => w.ResetsAt > _now && w.ResetsAt <= now)))
            UpdateDisplay(now);
        if (UseCodex && (_authorized || _requested) && now >= _nextCheck && CanRefresh && read != null)
            _ = RefreshAsync();
    }

    internal void UsageChanged()
    {
        if (UseCodex && _authorized && _snapshot != null && _nextCheck > DateTimeOffset.UtcNow.AddSeconds(30))
            _nextCheck = DateTimeOffset.UtcNow.AddSeconds(30);
    }

    internal async Task RefreshAsync()
    {
        if (UseWebsite || !CanRefresh || read == null) return;
        using var request = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        _pending = request;
        _result = "";
        _requested = true;
        UpdateDisplay(DateTimeOffset.UtcNow);
        try
        {
            var snapshot = await read(request.Token);
            if (_pending != request) return;
            request.Token.ThrowIfCancellationRequested();
            if (_accountId != Guid.Empty && (_email.Length == 0 ||
                !string.Equals(_email, snapshot.Email.Trim(), StringComparison.OrdinalIgnoreCase)))
            {
                _snapshot = null;
                _error = "无法确认本机 Codex 与当前会员为同一账号，请核对登录邮箱。";
                return;
            }
            _snapshot = snapshot;
            _error = "";
        }
        catch (Exception error)
        {
            if (_pending != request) return;
            if (error is QuotaIdentityException) _snapshot = null;
            _error = error switch
            {
                QuotaIdentityException or AssistantException => error.Message,
                OperationCanceledException => "额度同步超时，请稍后重试。",
                _ => "暂时无法读取额度，请检查本机 Codex 和网络。"
            };
        }
        finally
        {
            if (_pending == request)
            {
                _pending = null;
                var now = DateTimeOffset.UtcNow;
                _nextCheck = now.AddMinutes(5);
                if (_snapshot != null && _error.Length == 0)
                    foreach (var window in _snapshot.Windows)
                        if (window.ResetsAt is { } reset && reset > now && reset < _nextCheck)
                            _nextCheck = reset.AddSeconds(2);
                UpdateDisplay(now);
            }
        }
    }

    private PlanQuotaSnapshot? _confirmation;
    private bool _consuming;
    private string _result = "";
    public bool IsConfirming => _confirmation != null;
    public bool CanReset => !_disposed && UseCodex && _authorized && !IsBusy && !Outdated &&
        _snapshot != null && _snapshot.Email.Equals(_email, StringComparison.OrdinalIgnoreCase) &&
        _snapshot.CanRedeemReset(DateTimeOffset.UtcNow);
    public string ConfirmLabel => $"将为 {AccountHint}" +
        (_confirmation?.WorkspaceName is { Length: > 0 and <= 80 } name && !name.Any(char.IsControl) ? $"（{name}）" : "") +
        " 消耗 1 次重置机会。重置后无法撤销。";

    internal void BeginReset()
    {
        if (!CanReset) return;
        _confirmation = _snapshot;
        Notify("");
    }

    internal void CancelReset()
    {
        if (!IsConfirming) return;
        _confirmation = null;
        Notify("");
    }

    internal async Task ConfirmResetAsync(Func<PlanQuotaSnapshot, string, Guid, CancellationToken, Task<PlanQuotaSnapshot>> consume)
    {
        if (IsBusy || _confirmation == null) return;
        var expected = _confirmation;
        _confirmation = null;
        if (!CanReset || !ReferenceEquals(expected, _snapshot))
        {
            _error = "额度已变动，请刷新后再确认。";
            UpdateDisplay(DateTimeOffset.UtcNow);
            return;
        }
        using var request = new CancellationTokenSource(TimeSpan.FromSeconds(35));
        _pending = request;
        _consuming = true;
        _result = "";
        UpdateDisplay(DateTimeOffset.UtcNow);
        try
        {
            var next = await consume(expected, _email, Guid.NewGuid(), request.Token);
            if (_pending != request) return;
            request.Token.ThrowIfCancellationRequested();
            if (!_email.Equals(next.Email, StringComparison.OrdinalIgnoreCase))
                throw new QuotaIdentityException("重置后的账号不匹配，请重新核对。");
            _snapshot = next;
            _error = "";
            _result = "重置成功，已重新获取额度。";
        }
        catch (Exception error)
        {
            if (_pending != request) return;
            if (error is QuotaIdentityException) _snapshot = null;
            _error = error is AssistantException or QuotaIdentityException ? error.Message :
                "无法确认重置结果，请先刷新额度。";
        }
        finally
        {
            if (_pending == request)
            {
                _consuming = false;
                _pending = null;
                _nextCheck = DateTimeOffset.UtcNow.AddMinutes(5);
                UpdateDisplay(DateTimeOffset.UtcNow);
            }
        }
    }

    public void Dispose()
    {
        _disposed = true;
        _pending?.Cancel();
        _pending = null;
    }
}
