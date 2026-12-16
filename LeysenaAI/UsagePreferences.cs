using System.Globalization;
using System.IO;
using System.Net.Http;
using System.Text.Json;
using System.Xml;
using System.Xml.Linq;

namespace LeysenaAI;

// Keep the original amount and denomination of each budget, even across display currency changes.
internal sealed record UsageBudget(decimal Amount, bool Yuan)
{
    internal decimal InDollars(decimal rate) => Yuan ? Amount / rate : Amount;
}

internal sealed record UsagePreferences
{
    public Dictionary<string, UsageBudget> Budgets { get; init; } = [];
    public bool Yuan { get; init; }
    // Offline reference, quoted per EUR by the ECB. Never used for settlement.
    public decimal Rate { get; init; } = 6.698593m; // 7.1896 CNY / 1.0733 USD
    public DateOnly? ReferenceDate { get; init; } = new(2026, 12, 15);
    internal bool Valid => Rate is >= 0.01m and <= 1000m && Budgets != null &&
        Budgets.All(pair => pair.Value is { Amount: >= 0.01m and <= 100_000_000m } && decimal.Round(pair.Value.Amount, 2) == pair.Value.Amount &&
            (pair.Key == UsageLedger.All || pair.Key.StartsWith("p:", StringComparison.Ordinal) ||
                pair.Key.StartsWith("c:", StringComparison.Ordinal) && Guid.TryParseExact(pair.Key[2..], "N", out _)));
}

internal sealed partial class WorkspaceStore
{
    private string UsageSettingsPath => Path.Combine(_root, "usage-settings.json");
    internal UsagePreferences LoadUsagePreferences()
    {
        if (File.Exists(UsageSettingsPath))
            return ReadJson<UsagePreferences>(UsageSettingsPath, data => data.Valid);
        var settings = new UsagePreferences();
        var legacy = decimal.Round(Math.Clamp(LoadBudget(), 0m, 1_000_000m), 2);
        if (legacy > 0) settings.Budgets[UsageLedger.All] = new(legacy, false);
        return settings;
    }
    internal void SaveUsagePreferences(UsagePreferences settings) =>
        WriteText(UsageSettingsPath, JsonSerializer.Serialize(settings, JsonOptions));
}

internal static class UsageExchangeRate
{
    internal const string Source = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
    internal static async Task<(decimal Rate, DateOnly Date)> ReadAsync(WorkspaceStore store, CancellationToken token)
    {
        using var lease = store.Network.Open();
        using var response = await lease.Http.Quotes.GetAsync(Source, token);
        response.EnsureSuccessStatusCode();
        return Parse(await response.Content.ReadAsByteArrayAsync(token));
    }

    internal static (decimal Rate, DateOnly Date) Parse(byte[] xml)
    {
        using var input = new MemoryStream(xml);
        using var reader = XmlReader.Create(input, new XmlReaderSettings
            { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 65536 });
        XNamespace ns = "http://www.ecb.int/vocabulary/2002-08-01/eurofxref";
        var day = XDocument.Load(reader).Descendants(ns + "Cube").Single(cube => cube.Attribute("time") != null);
        var date = DateOnly.ParseExact((string)day.Attribute("time")!, "yyyy-MM-dd", CultureInfo.InvariantCulture);
        decimal Quote(string code) => decimal.Parse((string?)day.Elements(ns + "Cube")
            .Single(row => (string?)row.Attribute("currency") == code).Attribute("rate") ?? "",
            NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture);
        var usd = Quote("USD");
        var cny = Quote("CNY");
        if (usd is <= 0 or > 1000 || cny is <= 0 or > 1000 || date > DateOnly.FromDateTime(DateTime.UtcNow.AddDays(1)))
            throw new InvalidDataException();
        var rate = decimal.Round(cny / usd, 6);
        return rate is >= .01m and <= 1000m ? (rate, date) : throw new InvalidDataException();
    }
}

internal sealed partial class UsageLedger
{
    private UsagePreferences _preferences = new();
    private bool _rateBusy;
    private string _rateDraft = "";
    private string _rateFeedback = "";
    internal event Action? CurrencyChanged;
    public bool Yuan => _preferences.Yuan;
    public bool Dollars => !Yuan;
    public string Unit => Yuan ? "人民币" : "美元";
    public string Symbol => Yuan ? "¥" : "$";
    public string RateLabel => $"1 USD ≈ {RateValue} CNY";
    public string RateSource => _preferences.ReferenceDate is { } date ? $"欧洲央行 · {date:yyyy-MM-dd}" : "手动设定";
    public string RateDescription => $"{RateLabel}  ·  {RateSource}。仅用于估算，所有月份使用同一汇率。";
    public string RateText { get => _rateDraft; set { if (Set(ref _rateDraft, value)) RateFeedback = ""; } }
    public string RateFeedback { get => _rateFeedback; private set => Set(ref _rateFeedback, value); }
    public bool CanReadRate => !_rateBusy;
    public string UpdateRateLabel => _rateBusy ? "更新中…" : "更新参考汇率";
    private string RateValue => _preferences.Rate.ToString("0.######", CultureInfo.InvariantCulture);
    private decimal ConvertUsd(decimal usd) => Yuan ? usd * _preferences.Rate : usd;

    internal string Money(decimal usd)
    {
        if (!Yuan) return ApiUsage.Money(usd);
        var value = ConvertUsd(usd);
        return value is > 0 and < .000001m ? "< ¥0.000001" : "¥" + value.ToString("0.00####", CultureInfo.InvariantCulture);
    }

    private bool StorePreferences(UsagePreferences next)
    {
        try
        {
            _store.SaveUsagePreferences(next);
            _preferences = next;
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return false; }
    }

    public void SetCurrency(bool yuan)
    {
        if (yuan != Yuan) ApplyCurrency(_preferences with { Yuan = yuan });
    }

    private void ApplyCurrency(UsagePreferences next)
    {
        if (!StorePreferences(next))
        {
            Warning = "用量设置未能保存，请检查工作区权限。";
            Notify("");
            return;
        }
        _rateDraft = RateValue;
        ResetBudgetDraft();
        CurrencyChanged?.Invoke();
        UpdateAnalysis();
    }

    public void SaveRate()
    {
        if (_rateBusy) return;
        if (!decimal.TryParse(RateText.Trim(), NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var rate)
            || rate is < .01m or > 1000m || decimal.Round(rate, 6) != rate)
        {
            RateFeedback = "请输入 0.01 到 1000 之间的汇率，最多六位小数。";
            return;
        }
        ApplyCurrency(_preferences with { Rate = rate, ReferenceDate = null });
        RateFeedback = _preferences.Rate == rate && _preferences.ReferenceDate == null ? "已应用手动汇率" : "未能保存汇率";
    }

    public async Task UpdateRateAsync(CancellationToken token)
    {
        if (_rateBusy) return;
        _rateBusy = true;
        RateFeedback = "";
        Notify(nameof(CanReadRate));
        Notify(nameof(UpdateRateLabel));
        try
        {
            var (rate, date) = await UsageExchangeRate.ReadAsync(_store, token);
            if (token.IsCancellationRequested) return;
            if (date < _preferences.ReferenceDate) throw new InvalidDataException();
            ApplyCurrency(_preferences with { Rate = rate, ReferenceDate = date });
            RateFeedback = _preferences.ReferenceDate == date && _preferences.Rate == rate ? "已更新参考汇率" : "未能保存汇率";
        }
        catch (Exception e) when (e is HttpRequestException or IOException or InvalidDataException or
            InvalidOperationException or XmlException or FormatException or ArithmeticException or
            OperationCanceledException or AssistantException)
        {
            if (!token.IsCancellationRequested) RateFeedback = "更新失败，已保留原汇率。可手动输入。";
        }
        finally
        {
            _rateBusy = false;
            Notify(nameof(CanReadRate));
            Notify(nameof(UpdateRateLabel));
        }
    }
}
