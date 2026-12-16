using System.Globalization;
using System.Net.Mail;
using System.Text.Json;
using static LeysenaAI.ModelStream;

namespace LeysenaAI;

internal sealed record PlanQuotaWindow(string Bucket, string Label, double UsedPercent, int? Minutes,
    DateTimeOffset? ResetsAt);

internal sealed record PlanQuotaSnapshot(string Email, string Plan, DateTimeOffset FetchedAt, PlanQuotaWindow[] Windows,
    int? ResetCredits, string? Balance)
{
    public string PlanPrice { get; init; } = "";
    internal string? WorkspaceName { get; private init; }
    private bool CodexAccount { get; init; }
    private long? LastCreditExpiry { get; init; }

    // Only a recent reading from the signed client can authorize a redemption.
    // A pasted percentage or an API's own rate limit is never sufficient.
    internal bool CanRedeemReset(DateTimeOffset now) =>
        CodexAccount && Email.Length > 0 && ResetCredits > 0 && FetchedAt <= now &&
        now - FetchedAt < TimeSpan.FromMinutes(10) &&
        (LastCreditExpiry == null || LastCreditExpiry > now.ToUnixTimeSeconds()) &&
        Windows.Any(w => w.Bucket == "codex" && w.UsedPercent > 0 && w.ResetsAt > now) &&
        !Windows.Any(w => w.Bucket == "codex" && w.ResetsAt <= now);

    public override string ToString() => "ChatGPT quota";

    internal static PlanQuotaSnapshot Parse(JsonElement accountResult, JsonElement limitsResult, DateTimeOffset now)
    {
        var account = Property(accountResult, "account");
        if (Text(account, "type") != "chatgpt")
            throw new AssistantException("请在 Codex 中使用 ChatGPT 登录后再刷新额度。");
        var email = Text(account, "email")?.Trim();
        if (string.IsNullOrEmpty(email) || !MailAddress.TryCreate(email, out var address) || address.Address != email)
            email = "";

        // The single-bucket result can mirror one of the entries in the newer multi-bucket view.
        var buckets = new Dictionary<string, JsonElement>(StringComparer.OrdinalIgnoreCase);
        var byId = Property(limitsResult, "rateLimitsByLimitId");
        if (byId.ValueKind == JsonValueKind.Object)
            foreach (var item in byId.EnumerateObject())
                if (Clean(item.Name) is { } id && item.Value.ValueKind == JsonValueKind.Object)
                    buckets[id] = item.Value;

        var legacy = Property(limitsResult, "rateLimits");
        var legacyId = Clean(Text(legacy, "limitId"));
        var windows = new List<PlanQuotaWindow>();
        foreach (var (id, bucket) in buckets)
            AddWindows(id, bucket);
        if (windows.Count == 0 || (legacyId != null && !windows.Any(w => w.Bucket.Equals(legacyId, StringComparison.OrdinalIgnoreCase))))
            AddWindows(legacyId ?? "codex", legacy);
        if (windows.Count == 0)
            throw new AssistantException("Codex 暂未返回可用的会员额度，请稍后刷新。");

        var main = buckets.GetValueOrDefault("codex");
        var plan = Clean(Text(main, "planType")) ?? Clean(Text(account, "planType")) ?? Clean(Text(legacy, "planType"));
        var resetSummary = Property(limitsResult, "rateLimitResetCredits");
        var count = Property(resetSummary, "availableCount");
        int? resets = count.ValueKind == JsonValueKind.Number && count.TryGetInt32(out var total) && total >= 0
            ? total : null;
        return new PlanQuotaSnapshot(email, PlanName(plan), now,
            windows.Distinct().OrderByDescending(w => w.Bucket == "codex").ToArray(), resets, Credits(main) ?? Credits(legacy))
        {
            CodexAccount = true,
            LastCreditExpiry = ResetExpiry(Property(resetSummary, "credits")),
            WorkspaceName = Text(account, "workspaceName")
        };

        void AddWindows(string id, JsonElement bucket)
        {
            if (id.Equals("codex", StringComparison.OrdinalIgnoreCase)) id = "codex";
            var label = id == "codex" ? "" : Clean(Text(bucket, "limitName")) ?? id.Replace('_', ' ');
            foreach (var key in new[] { "primary", "secondary" })
            {
                var value = Property(bucket, key);
                var percent = Property(value, "usedPercent");
                if (percent.ValueKind != JsonValueKind.Number || !percent.TryGetDouble(out var used) ||
                    used is not (>= 0 and <= 100)) continue;
                var minutes = (int?)ApiPricing.Number(value, "windowDurationMins");
                var reset = Property(value, "resetsAt");
                DateTimeOffset? at = reset.ValueKind == JsonValueKind.Number && reset.TryGetInt64(out var epoch) &&
                    epoch is > 0 and < 253402300800 ? DateTimeOffset.FromUnixTimeSeconds(epoch) : null;
                windows.Add(new PlanQuotaWindow(id, label, used, minutes > 0 ? minutes : null, at));
            }
        }
    }

    private static long? ResetExpiry(JsonElement credits)
    {
        // availableCount is authoritative. Detail rows may be omitted or capped.
        // When rows are supplied, don't submit if every reported credit has expired.
        if (credits.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null) return null;
        if (credits.ValueKind != JsonValueKind.Array) return 0;
        long latest = 0;
        foreach (var credit in credits.EnumerateArray())
        {
            if (Text(credit, "resetType") != "codexRateLimits" || Text(credit, "status") != "available") continue;
            var expiry = Property(credit, "expiresAt");
            if (expiry.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null) return null;
            if (expiry.ValueKind == JsonValueKind.Number && expiry.TryGetInt64(out var seconds))
                latest = Math.Max(latest, seconds);
        }
        return latest;
    }

    private static string? Clean(string? text) =>
        text?.Trim() is { Length: > 0 and <= 80 } value && !value.Any(char.IsControl) ? value : null;

    private static string PlanName(string? plan) => plan?.ToLowerInvariant() switch
    {
        null or "unknown" => "ChatGPT",
        "edu" => "Edu",
        "go" => "Go",
        "prolite" or "pro_lite" => "Pro Lite",
        _ => CultureInfo.InvariantCulture.TextInfo.ToTitleCase(plan.Replace('_', ' '))
    };

    private static string? Credits(JsonElement bucket)
    {
        var credits = Property(bucket, "credits");
        if (Property(credits, "unlimited").ValueKind == JsonValueKind.True) return "不限量";
        var balance = Property(credits, "balance");
        if (balance.ValueKind == JsonValueKind.Number && balance.TryGetDecimal(out var number))
            return number.ToString(CultureInfo.InvariantCulture);
        return decimal.TryParse(Text(credits, "balance"), NumberStyles.AllowDecimalPoint | NumberStyles.AllowLeadingSign,
            CultureInfo.InvariantCulture, out var amount) ? amount.ToString(CultureInfo.InvariantCulture) : null;
    }
}
