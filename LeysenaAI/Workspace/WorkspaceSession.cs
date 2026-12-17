using System.Collections.ObjectModel;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession : ObservableModel, IDisposable
{
    private enum Page { Workbench, Tasks, Artifacts, Library, Schedules, Projects, Usage, ToolSettings }

    private readonly WorkspaceStore _store;
    private readonly ModelClient _model;
    private readonly HashSet<Conversation> _unsaved = [];
    private Conversation _newConversation = new();
    private Conversation _current;
    private Conversation? _runningConversation;
    private CancellationTokenSource? _runCancellation;
    private Page _page;
    private bool _readingFiles;
    private string _notice = "";
    private string _historyQuery = "";
    private TaskEntry? _selectedArtifact;
    private ModelProfiles _profiles = ModelProfiles.Empty;

    public ObservableCollection<Conversation> History { get; } = [];
    internal event Action<Conversation>? ScheduledMessageAdded;
    private readonly List<TaskEntry> _documentTasks = [];
    public KnowledgeLibrary Library { get; }
    public ScheduledTasks Automation { get; }
    public UsageLedger Usage { get; }
    public PlanQuotaMonitor Quota { get; }
    public ChatQuota ChatQuota { get; }

    private readonly CancellationTokenSource _quotaStop = new();
    private bool _voiceRunning;

    public WorkspaceSession(WorkspaceStore store, Func<CancellationToken, Task<PlanQuotaSnapshot>>? quotaReader = null)
    {
        _store = store;
        ChatGpt = new ChatGptAccounts(store);
        _model = new ModelClient(store.Network, ChatGpt);
        Usage = new UsageLedger(store);
        Quota = new PlanQuotaMonitor(quotaReader, _store.UseLocalCodex());
        ChatQuota = new ChatQuota(store, Quota);
        _model.LimitsReceived += OnApiLimits;
        Usage.PlanUsed += Quota.UsageChanged;
        Usage.CurrencyChanged += UpdateUsageLabels;

        LoadToolServices();
        Appearance = store.LoadAppearance();
        ApprovalMode = store.LoadApprovalMode();
        _current = _newConversation;
        WatchDraft(_current);

        RestoreHistory();
        LoadModelProfiles();
        Usage.SetConnections(ConfiguredModels);
        RefreshQuotaAccount();

        Library = new KnowledgeLibrary(store);
        LoadProjects();
        LoadProjectSidebar();
        LoadConversationGroups();

        Automation = new ScheduledTasks(store, ExecuteScheduledAsync, RecoverScheduledRun, BindScheduleTargets);
        Automation.PropertyChanged += ScheduleOwnershipChanged;
        Automation.PropertyChanged += ScheduleActivityChanged;
        TaskControlsChanged += NotifyTaskActivity;
        Transfers.Changed += NotifyTaskActivity;
        if (Proxy.Mode == ProxyMode.Unavailable)
            Notice = "代理设置无法读取，已暂停联网。请打开「网络代理」重新设置。";
    }

    internal ModelClient Client => _model;
    internal ChatGptAccounts ChatGpt { get; }
    internal ProxySettings Proxy => _store.Network.Settings;
    public string ProxyLabel => Proxy.Label;
    public Appearance Appearance { get; private set; }
    public Conversation Current => _current;
    public string Notice { get => _notice; set => Set(ref _notice, value); }

    private void LoadToolServices()
    {
        try { ToolServices = _store.LoadToolServices(); }
        catch (Exception e) when (WorkspaceStore.IsReadError(e))
        {
            Notice = "共享工具设置无法读取，已停用跨连接调用，请检查「工具与计价」。";
        }
    }

    internal void SaveProxy(ProxySettings settings)
    {
        _store.SaveProxy(settings);
        Notify(nameof(ProxyLabel));
    }

    public void SetAppearance(Appearance appearance)
    {
        if (Appearance == appearance)
            return;
        _store.SaveAppearance(appearance);
        Appearance = appearance;
    }

    public void Dispose()
    {
        _quotaStop.Cancel();
        _quotaStop.Dispose();
        Usage.PlanUsed -= Quota.UsageChanged;
        Usage.CurrencyChanged -= UpdateUsageLabels;
        _model.LimitsReceived -= OnApiLimits;
        ChatQuota.Dispose();
        Quota.Dispose();
        Library.Documents.CollectionChanged -= ProjectLibrary_Changed;
        Automation.PropertyChanged -= ScheduleOwnershipChanged;
        Automation.PropertyChanged -= ScheduleActivityChanged;
        TaskControlsChanged -= NotifyTaskActivity;
        Transfers.Changed -= NotifyTaskActivity;
        SaveProjectSidebar();
        foreach (var conversation in _unsaved.ToArray())
            Save(conversation);
        _store.Dispose();
    }
}
