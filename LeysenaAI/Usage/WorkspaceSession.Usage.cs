namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    private void UpdateUsageLabels()
    {
        foreach (var reply in History.Append(Current).Distinct().SelectMany(c => c.Messages).Where(m => m.Usage.Count > 0))
            reply.FormatUsage(Usage.Money);
    }

    private void OnApiLimits(ModelSettings settings, PlanQuotaWindow[] windows, DateTimeOffset at)
    {
        var saved = _profiles.Get(settings.Id);
        if (saved.IsConnectionValid && saved.Provider == settings.Provider && saved.BaseUrl == settings.BaseUrl &&
            saved.ResolveKey() == settings.ResolveKey() && !saved.HasChatGptPlan)
            ChatQuota.Observe(settings, windows, at);
    }

    internal string UsageBrowserFolder => _store.UsageBrowserFolder(Quota.AccountId);

    internal void SelectQuotaSource(bool useCodex)
    {
        if (useCodex == Quota.UseCodex) return;
        _store.SaveQuotaSource(useCodex);
        Quota.SelectSource(useCodex);
        UpdateVisibleQuota();
    }

    private Guid ResolveQuotaAccount(ModelSettings active)
    {
        var accountId = active.HasChatGptPlan ? active.ChatGptAccountId : Guid.Empty;
        if (active.IsConnectionValid) return accountId;

        // With no active connection, only show a fallback account when it is unambiguous.
        var linked = ConfiguredModels.Where(model => model.HasChatGptPlan)
            .Select(model => model.ChatGptAccountId).Distinct().Take(2).ToArray();
        if (linked is [var single]) return single;
        if (linked.Length == 0 && ChatGpt.All.Where(account => account.Granted).Take(2).ToArray() is [var only])
            return only.Id;
        return accountId;
    }

    internal void RefreshQuotaAccount()
    {
        var active = Settings;
        ChatQuota.Select(active);
        var id = ResolveQuotaAccount(active);
        Quota.SetAccount(id, ChatGpt.Find(id));
        if (Quota.UseWebsite && ChatGpt.Reading(id) is { } reading)
            Quota.ApplyAccountReading(id, reading.Snapshot, reading.Website);
    }

    internal void UpdateVisibleQuota()
    {
        if (!IsWorkbench || _quotaStop.IsCancellationRequested) return;
        RefreshQuotaAccount();
        if (!ChatQuota.Membership)
        {
            ChatQuota.Tick();
            return;
        }
        Quota.Tick();
        if (Quota.UseWebsite && !Quota.IsBusy && ChatGpt.NeedsQuotaCheck(Quota.AccountId))
            _ = UpdateAccountQuotaAsync(Quota.AccountId);
    }

    private async Task UpdateAccountQuotaAsync(Guid id)
    {
        await ChatGpt.CheckQuotaAsync(id, _quotaStop.Token);
        if (!_quotaStop.IsCancellationRequested && Quota.AccountId == id) RefreshQuotaAccount();
    }

    internal async Task RefreshPlanAsync()
    {
        RefreshQuotaAccount();
        if (!ChatQuota.Membership) await ChatQuota.RefreshAsync();
        else if (Quota.UseWebsite) await SyncUsagePageAsync();
        else await Quota.RefreshAsync();
    }

    internal async Task ConfirmQuotaResetAsync()
    {
        RefreshQuotaAccount();
        if (!ChatQuota.Membership || !Quota.IsConfirming) return;
        await Quota.ConfirmResetAsync((expected, email, request, token) =>
            CodexQuotaReader.ResetAsync(expected, email, request, token, Proxy));
    }

    internal async Task SyncUsagePageAsync(ChatGptAccount? afterLogin = null)
    {
        RefreshQuotaAccount();
        if (!Quota.UseWebsite || _quotaStop.IsCancellationRequested) return;
        var account = afterLogin ?? ChatGpt.Find(Quota.AccountId);
        async Task<PlanQuotaSnapshot?> ReadAsync(CancellationToken token)
        {
            if (afterLogin == null && account != null && ChatGpt.CatalogHasQuota(account.Id))
            {
                var previous = ChatGpt.Reading(account.Id)?.Snapshot;
                await ChatGpt.CheckQuotaAsync(account.Id, token, manual: true);
                token.ThrowIfCancellationRequested();
                RefreshQuotaAccount();
                if (ChatGpt.Reading(account.Id)?.Snapshot == previous)
                    throw new AssistantException("账号暂未返回最新额度，可在额度卡片中查看官网。");
                return null;
            }
            if (afterLogin == null && !OpenAiPlatform.TryOpen("plan"))
                throw new AssistantException("无法打开系统浏览器，请在「更多」中导入官网额度。");
            var snapshot = await SystemUsagePageReader.ReadAsync(account?.Email ?? "", token);
            if (snapshot != null && account?.Granted == true && !token.IsCancellationRequested)
            {
                if (ChatGpt.Find(account.Id)?.SessionId != account.SessionId) return null;
                ChatGpt.RememberWebsite(account, snapshot);
            }
            return snapshot;
        }
        if (afterLogin != null && afterLogin.Id != Quota.AccountId)
        {
            // A newly authorized account may not be the active connection until the editor is saved.
            using var stop = CancellationTokenSource.CreateLinkedTokenSource(_quotaStop.Token);
            stop.CancelAfter(TimeSpan.FromSeconds(25));
            try { await ReadAsync(stop.Token).WaitAsync(stop.Token); }
            catch (OperationCanceledException) { }
            return;
        }
        await Quota.SyncWebsiteAsync(ReadAsync);
    }

    public bool ShowUsage => _page == Page.Usage;
    public void OpenUsage(string? scope = null, bool fromChat = false)
    {
        Usage.RefreshDate();
        Usage.MoveMonth(0);
        Usage.SelectScope(fromChat ? Usage.ChatScope(Settings.Id) : scope);
        OpenPage(Page.Usage);
        UpdateVisibleQuota();
    }

    internal Task<ProviderBalance> PreviewBalanceAsync(ModelSettings settings, CancellationToken token) =>
        CustomBalanceReader.ReadDetailsAsync(settings, _store, token);
}
