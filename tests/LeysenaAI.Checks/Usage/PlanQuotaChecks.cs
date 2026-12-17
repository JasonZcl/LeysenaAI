using System.IO;
using System.Text.Json;
using LeysenaAI;

internal static partial class Checks
{
    // Explicit integration check only. The offline suite never starts a user's Codex.
    private static async Task<int> LocalQuotaCheck()
    {
        try
        {
            var quota = await PlanQuotaMonitor.ReadCodexAsync(new ProxySettings(), CancellationToken.None);
            Console.WriteLine($"Codex returned {quota.Windows.Length} windows. " +
                $"Account match possible: {quota.Email.Length > 0}. Reset times: {quota.Windows.Count(w => w.ResetsAt != null)}.");
            return 0;
        }
        catch (Exception ex) when (ex is AssistantException or QuotaIdentityException)
        {
            Console.Error.WriteLine(ex.Message);
            return 1;
        }
    }

    private static PlanQuotaSnapshot ExampleQuota(string email)
    {
        var now = DateTimeOffset.UtcNow;
        return new(email, "Pro", now, [
            new("codex", "", 3, 300, now.AddHours(2.4)),
            new("codex", "", 6, 10080, now.AddDays(5.8))
        ], 2, "10");
    }

    private static async Task PlanQuotaChecks()
    {
        using var commands = new StringWriter();
        using var responses = new StringReader("""
            {"id":1,"result":{}}
            {"method":"account/updated","params":{"authMode":"chatgpt"}}
            {"id":2,"result":{"account":{"type":"chatgpt","email":"test@example.org","planType":"plus"}}}
            {"id":3,"result":{"rateLimits":{"primary":{"usedPercent":87.5,"windowDurationMins":300}}}}
            """);
        var result = await CodexQuotaReader.ReadProtocolAsync(commands, responses, CancellationToken.None);
        var snapshot = PlanQuotaSnapshot.Parse(result.Account, result.Limits, DateTimeOffset.UtcNow);
        var requests = commands.ToString().Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(line => JsonSerializer.Deserialize<JsonElement>(line)).ToArray();
        Verify(requests.Select(r => r.GetProperty("method").GetString()).SequenceEqual(
            ["initialize", "initialized", "account/read", "account/rateLimits/read"]) &&
            !requests[2].GetProperty("params").GetProperty("refreshToken").GetBoolean(), "read-only quota protocol");
        using var loggedOut = new StringReader("""
            {"id":1,"result":{}}
            {"id":2,"result":{"account":null}}
            """);
        try
        {
            await CodexQuotaReader.ReadProtocolAsync(TextWriter.Null, loggedOut, CancellationToken.None);
            throw new Exception("logged out identity accepted");
        }
        catch (QuotaIdentityException) { }

        int calls = 0;
        var account = new ChatGptAccount(Guid.NewGuid(), "client", "subject", "test@example.org", "fake", "", "",
            ChatGptAuthorization.DirectScope, default, default);
        var completion = new TaskCompletionSource<PlanQuotaSnapshot>();
        using var monitor = new PlanQuotaMonitor(_ => { calls++; return completion.Task; });
        monitor.SetAccount(account.Id, account);
        monitor.Tick();
        await monitor.RefreshAsync();
        Verify(monitor.UseWebsite && calls == 0 && monitor.ImportWebsite(snapshot, account.Id, false) &&
            monitor.Summary.Contains("官网") && !monitor.Source.Contains(account.Email), "website mode never queries local Codex");
        var pendingBrowser = new TaskCompletionSource<PlanQuotaSnapshot?>();
        var sync = monitor.SyncWebsiteAsync(_ => pendingBrowser.Task);
        Verify(monitor.IsBusy, "foreground quota sync is asynchronous");
        monitor.SetAccount(Guid.Empty, null);
        pendingBrowser.SetResult(snapshot);
        await sync;
        Verify(!monitor.HasData && !monitor.ImportWebsite(snapshot, account.Id, false), "discard a website reading after an account switch");
        monitor.SetAccount(account.Id, account);
        await monitor.SyncWebsiteAsync(_ => Task.FromResult<PlanQuotaSnapshot?>(snapshot with { Email = "wrong@example.org" }));
        Verify(!monitor.HasData && monitor.HasWarning && !monitor.IsBusy, "conflicting website account cannot update quota");
        await monitor.SyncWebsiteAsync(_ => Task.FromResult<PlanQuotaSnapshot?>(snapshot));
        Verify(monitor.ShowBalance && monitor.Summary.Contains("官网") && !monitor.HasWarning, "read matching visible usage without a second login");
        var latest = DateTimeOffset.UtcNow;
        Verify(monitor.ImportWebsite(snapshot with { FetchedAt = latest, Plan = "ChatGPT Pro 100", PlanPrice = "每月 $100",
            Email = account.Email, Balance = "0" }, account.Id, false), "matched website pricing");
        monitor.ApplyAccountReading(account.Id, snapshot with { FetchedAt = latest.AddMilliseconds(1),
            Plan = "ChatGPT", Email = account.Email, Balance = null }, false);
        Verify(monitor.Plan == "ChatGPT Pro 100" && monitor.HasPrice && monitor.Credits == "未提供",
            "fresh limits keep a verified plan name but never recycle an old credit balance");
        monitor.ClearWebsite();
        Verify(!monitor.HasPrice && monitor.Plan == "ChatGPT 会员" && monitor.ShowBalance,
            "clearing website information keeps the independently reported quota");
        monitor.SetAccount(Guid.Empty, null);
        monitor.SelectSource(true);
        monitor.Tick();
        Verify(calls == 0, "unlinked users initiate sync explicitly");
        monitor.SetAccount(account.Id, account);
        monitor.Tick();
        await monitor.RefreshAsync();
        Verify(monitor.IsBusy && calls == 1, "overlapping refreshes coalesce");
        completion.SetResult(snapshot);
        await Task.Yield();
        monitor.Tick();
        Verify(monitor.HasData && !monitor.Outdated && monitor.Meters.Single().Low && calls == 1 &&
            monitor.Meters[0].Remaining == "12.5%" && !monitor.Source.Contains(account.Email), "masked live quota, throttled refresh");
        completion = new();
        completion.SetException(new AssistantException("网络暂不可用"));
        await monitor.RefreshAsync();
        Verify(monitor.HasData && monitor.Outdated && monitor.Notice.Contains("上次") &&
            !monitor.Summary.Contains('%'), "failed refresh preserves only a marked historical reading");
        completion = new();
        completion.SetResult(snapshot with { Email = "other@example.org" });
        await monitor.RefreshAsync();
        Verify(!monitor.HasData && !monitor.Notice.Contains("other@"), "never show another account's data");
        completion = new();
        var inFlight = monitor.RefreshAsync();
        monitor.SetAccount(account.Id, account.SignedOut());
        completion.SetResult(snapshot);
        await inFlight;
        Verify(!monitor.CanRefresh && !monitor.HasData && !monitor.IsBusy, "sign-out discards late results");
        var now = DateTimeOffset.UtcNow;
        var meter = new QuotaMeter(snapshot.Windows[0] with { ResetsAt = now.AddMinutes(-1) }, now);
        Verify(meter.Expired && meter.Remaining == "—", "do not infer a full allowance after reset");
        var weekly = new QuotaMeter(new("codex", "", 40, 10080, now.AddDays(3)), now, single: true);
        Verify(weekly.Title == "每周限额" && weekly.CardPeriod == "7d" && weekly.Countdown == "3天后重置",
            "weekly quota label and whole-day countdown");
        var hourly = new QuotaMeter(new("api", "请求", 20, 300, now.AddHours(1).AddMinutes(4)), now);
        Verify(hourly.Title == "请求" && hourly.CardPeriod == "请求" && hourly.Countdown == "1小时4分钟后重置",
            "API labels and mixed hour/minute countdown");
        Verify(weekly.ShowPace && weekly.Pace.Contains("20%") && weekly.Elapsed is > 57 and < 58, "daily pacing uses the remaining time");
        var empty = new QuotaMeter(new("codex", "", 100, 300, now.AddMinutes(45)), now, single: true);
        Verify(empty.Empty && empty.Remaining == "0%" && empty.Pace.Contains("已用完"), "exhausted quota is distinct from unavailable");
        Console.WriteLine("Verified read-only Codex quota transport, membership matching and stale readings.");
    }
}
