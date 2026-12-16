using System.Collections.ObjectModel;
using System.Collections.Specialized;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Media.Imaging;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession : ObservableModel, IDisposable
{
    private enum Page { Workbench, Tasks, Artifacts, Library, Schedules, Projects, Usage, ToolSettings }

    private readonly WorkspaceStore _store;
    private readonly ModelClient _model;
    internal ModelClient Client => _model;
    internal ChatGptAccounts ChatGpt { get; }
    internal ProxySettings Proxy => _store.Network.Settings;
    public string ProxyLabel => Proxy.Label;

    internal void SaveProxy(ProxySettings settings)
    {
        _store.SaveProxy(settings);
        Notify(nameof(ProxyLabel));
    }
    private readonly HashSet<Conversation> _unsaved = [];
    private Conversation _newConversation = new();
    private Conversation _current;
    private Conversation? _runningConversation;
    private CancellationTokenSource? _runCancellation;
    private Page _page;
    private bool _readingFiles;
    private string _notice = "";
    private string _historyQuery = "";
    private ReplyState? _taskFilter;
    private TaskEntry? _selectedArtifact;
    private ModelProfiles _profiles = ModelProfiles.Empty;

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
        try { ToolServices = store.LoadToolServices(); }
        catch (Exception e) when (WorkspaceStore.IsReadError(e))
        {
            Notice = "共享工具设置无法读取，已停用跨连接调用，请检查「工具与计价」。";
        }
        Appearance = store.LoadAppearance();
        ApprovalMode = store.LoadApprovalMode();
        _current = _newConversation;
        WatchDraft(_current);

        var unreadable = new List<string>();
        var tasks = new List<TaskEntry>();
        foreach (var conversation in _store.LoadHistory(unreadable))
        {
            History.Add(conversation);
            foreach (var reply in conversation.Messages.Where(message => !message.IsUser))
            {
                if (reply.Usage.Count != 0) reply.FormatUsage(Usage.Money);
                if (reply.PictureId is { } id && File.Exists(store.ImagePath(id)))
                    reply.PicturePath = store.ImagePath(id);
                if (reply.State == ReplyState.Running)
                {
                    FinishInterrupted(reply, ReplyState.Canceled, "上次退出时生成尚未结束，可以重新运行。");
                    _unsaved.Add(conversation);
                }

                if (reply.Workflow.HasValue)
                {
                    tasks.Add(new TaskEntry(conversation, reply));
                    reply.PropertyChanged += TaskReply_Changed;
                }
            }
        }

        foreach (var task in tasks.OrderByDescending(entry => entry.Reply.CreatedAt))
            Tasks.Add(task);

        if (unreadable.Count > 0)
            Notice = $"有 {unreadable.Count} 个会话文件无法读取，原文件已保留。";

        try
        {
            _profiles = _store.LoadModelProfiles(out var unavailableKeys);
            if (unavailableKeys > 0)
                Notice = $"有 {unavailableKeys} 个模型密钥需要在模型中心重新填写。";
        }
        catch (Exception error) when (WorkspaceStore.IsReadError(error))
        {
            Notice = "模型配置无法读取，请在模型中心检查连接。";
        }

        Usage.SetConnections(ConfiguredModels);
        RefreshQuotaAccount();
        Library = new KnowledgeLibrary(store);
        LoadProjects();
        LoadProjectSidebar();
        LoadConversationGroups();
        Automation = new ScheduledTasks(store, ExecuteScheduledAsync, RecoverScheduledRun, BindScheduleTargets);
        Automation.PropertyChanged += ScheduleOwnershipChanged;
        if (Proxy.Mode == ProxyMode.Unavailable)
            Notice = "代理设置无法读取，已暂停联网。请打开「网络代理」重新设置。";
    }

    public ObservableCollection<Conversation> History { get; } = [];
    internal event Action<Conversation>? ScheduledMessageAdded;
    public ObservableCollection<TaskEntry> Tasks { get; } = [];
    public KnowledgeLibrary Library { get; }
    public ScheduledTasks Automation { get; }
    public UsageLedger Usage { get; }
    private void UpdateUsageLabels()
    {
        foreach (var reply in History.Append(Current).Distinct().SelectMany(c => c.Messages).Where(m => m.Usage.Count > 0))
            reply.FormatUsage(Usage.Money);
    }
    public PlanQuotaMonitor Quota { get; }
    public ChatQuota ChatQuota { get; }
    private void OnApiLimits(ModelSettings settings, PlanQuotaWindow[] windows, DateTimeOffset at)
    {
        var saved = _profiles.Get(settings.Id);
        if (saved.IsConnectionValid && saved.Provider == settings.Provider && saved.BaseUrl == settings.BaseUrl &&
            saved.ResolveKey() == settings.ResolveKey() && !saved.HasChatGptPlan)
            ChatQuota.Observe(settings, windows, at);
    }
    private readonly CancellationTokenSource _quotaStop = new();
    internal string UsageBrowserFolder => _store.UsageBrowserFolder(Quota.AccountId);

    internal void SelectQuotaSource(bool useCodex)
    {
        if (useCodex == Quota.UseCodex) return;
        _store.SaveQuotaSource(useCodex);
        Quota.SelectSource(useCodex);
        UpdateVisibleQuota();
    }

    internal void RefreshQuotaAccount()
    {
        var active = Settings;
        ChatQuota.Select(active);
        var id = active.HasChatGptPlan ? active.ChatGptAccountId : Guid.Empty;
        if (!active.IsConnectionValid)
        {
            var linked = ConfiguredModels.Where(m => m.HasChatGptPlan).Select(m => m.ChatGptAccountId).Distinct().Take(2).ToArray();
            if (linked.Length == 1) id = linked[0];
            else if (linked.Length == 0 && ChatGpt.All.Where(a => a.Granted).Take(2).ToArray() is [var only]) id = only.Id;
        }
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
    public Appearance Appearance { get; private set; }

    public void SetAppearance(Appearance appearance)
    {
        if (Appearance == appearance)
            return;
        _store.SaveAppearance(appearance);
        Appearance = appearance;
    }

    public Conversation Current => _current;
    private bool HasSelectedConnection => Current.ModelId.GetValueOrDefault() != Guid.Empty;
    internal ModelSelection? CurrentModelSelection => HasSelectedConnection ? Current.ModelSelection : _profiles.DefaultSelection;
    public ModelSettings Settings => ResolveModel(HasSelectedConnection ? Current.ModelId!.Value : _profiles.DefaultId, CurrentModelSelection);
    public IReadOnlyList<ModelSettings> ConfiguredModels => _profiles.Items;
    public bool NeedsModel => !Settings.IsValid;

    internal ModelSettings ResolveModel(Guid id, ModelSelection? selection)
    {
        var connection = _profiles.Get(id);
        return selection?.ApplyTo(connection) ?? connection;
    }
    public bool HasHistory => History.Count > 0;
    public bool HasTasks => Tasks.Count > 0;
    public bool ShowTasks => _page == Page.Tasks;
    public bool ShowArtifacts => _page == Page.Artifacts;
    public bool ShowLibrary => _page == Page.Library;
    public bool ShowSchedules => _page == Page.Schedules;
    public bool ShowWelcome => IsWorkbench && Current.Messages.Count == 0;
    public bool ShowConversation => IsWorkbench && Current.Messages.Count > 0;
    public bool IsWorkbench => _page == Page.Workbench;
    public string PageTitle => _page switch
    {
        Page.Tasks => "任务记录",
        Page.Artifacts => "成果库",
        Page.Library => "资料库",
        Page.Schedules => "定时任务",
        Page.Projects => "项目",
        Page.Usage => "用量与预算",
        Page.ToolSettings => "工具与计价",
        _ => ShowWelcome ? ActiveProject?.Name ?? GroupDraftTitle ?? "工作台" : Current.Title
    };
    public string HistoryQuery
    {
        get => _historyQuery;
        set
        {
            if (!Set(ref _historyQuery, value))
                return;
            Notify(nameof(IsSearchingHistory));
            NotifyVisibleHistory();
        }
    }
    public bool IsSearchingHistory => !string.IsNullOrWhiteSpace(HistoryQuery);
    public string HistoryHeading => IsSearchingHistory ? "搜索结果" : ConversationGroups.Count > 0 ? "未分组" : "独立对话";
    public IEnumerable<Conversation> VisibleHistory
    {
        get
        {
            var query = HistoryQuery.Trim();
            var filtered = query.Length == 0
                ? History.Where(item => !_groupByConversation.ContainsKey(item.Id) && FindProject(item.ProjectId) == null)
                : History.Where(item =>
                item.Title.Contains(query, StringComparison.OrdinalIgnoreCase) ||
                item.SidebarLocation.Contains(query, StringComparison.OrdinalIgnoreCase) ||
                item.Messages.Any(message => message.Text.Contains(query, StringComparison.OrdinalIgnoreCase)));
            return filtered.OrderByDescending(item => item.IsPinned);
        }
    }
    public bool HasVisibleHistory => VisibleHistory.Any();
    public string HistoryEmptyText => IsSearchingHistory ? "没有匹配的会话"
        : ConversationGroups.Count > 0 ? "暂无未分组会话" : "还没有独立对话";

    private void NotifyVisibleHistory()
    {
        Notify(nameof(VisibleHistory));
        Notify(nameof(HasVisibleHistory));
        Notify(nameof(HistoryHeading));
        Notify(nameof(HistoryEmptyText));
    }

    public bool RenameConversation(Conversation conversation, string title)
    {
        title = title.Trim();
        if (!History.Contains(conversation) || title.Length is 0 or > 100 || title.Any(char.IsControl))
            return false;
        if (title == conversation.Title)
            return true;

        var original = conversation.Title;
        conversation.Title = title;
        if (!Save(conversation))
        {
            conversation.Title = original;
            return false;
        }
        Notify(nameof(PageTitle));
        if (IsSearchingHistory)
            NotifyVisibleHistory();
        return true;
    }

    public void ToggleConversationPin(Conversation conversation)
    {
        if (!History.Contains(conversation))
            return;

        conversation.IsPinned = !conversation.IsPinned;
        if (!Save(conversation))
            conversation.IsPinned = !conversation.IsPinned;
        RefreshSidebarConversations();
    }

    public ReplyState? TaskFilter
    {
        get => _taskFilter;
        set
        {
            if (!Set(ref _taskFilter, value))
                return;
            Notify(nameof(VisibleTasks));
            Notify(nameof(HasVisibleTasks));
        }
    }
    public IEnumerable<TaskEntry> VisibleTasks => TaskFilter is { } status ? Tasks.Where(task => task.Reply.State == status) : Tasks;
    public bool HasVisibleTasks => VisibleTasks.Any();
    public string TaskEmptyText => HasTasks ? "没有符合当前筛选的任务" : "还没有任务记录";
    public IEnumerable<TaskEntry> Artifacts => Tasks.Where(entry => entry.Reply.Artifact != null);
    public bool HasArtifacts => Artifacts.Any();
    public TaskEntry? SelectedArtifact { get => _selectedArtifact; set => Set(ref _selectedArtifact, value); }
    public bool HasAttachments => Current.DraftAttachments.Count > 0;
    public bool HasImages => Current.DraftImages.Count > 0;
    public bool IsTaskMode => Current.DraftWorkflow.HasValue;
    public bool IsChatMode => !IsTaskMode;
    public string TemplateName => Current.DraftWorkflow is { } kind ? OfficeWorkflows.Get(kind).Title : "";
    public bool IsIdle => _runningConversation == null && !_readingFiles && !_voiceRunning;
    private bool _voiceRunning;
    internal void MarkVoiceRunning(bool active)
    {
        _voiceRunning = active;
        RefreshBusy();
    }
    public bool IsInputLocked => IsRunningHere || _readingFiles;
    public bool IsRunningHere => ReferenceEquals(Current, _runningConversation);
    public bool CanSend => IsRunningHere ? _runCancellation?.IsCancellationRequested == false
        : IsIdle && (!string.IsNullOrWhiteSpace(Current.Draft) || HasAttachments || HasImages);
    public string SendLabel => IsRunningHere ? "停止生成" : "发送";
    public string Placeholder => Current.DraftTool switch
    {
        ChatTool.Image => HasImages ? "描述需要怎样修改这张图片…" : "描述要创作的画面，或粘贴图片进行编辑…",
        ChatTool.Search => "想在网上查什么？",
        ChatTool.Analyze => "添加数据文件，或直接输入要计算的问题…",
        ChatTool.Auto => "描述任务，模型可按需联网搜索或运行云端计算…",
        _ => IsTaskMode ? "描述要生成的文档，或粘贴素材…" : "发消息… @ 引用资料，/ 使用指令"
    };
    public string Notice { get => _notice; set => Set(ref _notice, value); }

    public void OpenHome() => OpenConversation(_newConversation);

    public void NewConversation()
    {
        if (ActiveProject is { } project)
        {
            StartProjectChat(project);
            return;
        }
        _newConversation = new Conversation();
        OpenHome();
    }

    public void OpenConversation(Conversation conversation)
    {
        _page = Page.Workbench;
        if (!ReferenceEquals(_current, conversation))
        {
            UnwatchDraft(_current);
            _current.IsSelected = false;
            _current = conversation;
            WatchDraft(_current);
            Notify(nameof(Current));
        }

        _current.IsSelected = History.Contains(_current);
        if (!ExpandProjectSection(_current.ProjectId))
            ExpandConversationGroup(GetConversationGroupId(_current));
        Notice = "";
        RefreshNavigation();
        RefreshModel();
        RefreshDraft();
        RefreshBusy();
    }

    public void OpenTasks() => OpenPage(Page.Tasks);
    public void OpenLibrary() => OpenPage(Page.Library);
    public void OpenSchedules() => OpenPage(Page.Schedules);

    private string? ScheduleAttachmentIssue(ChatMessage? source, string prompt, List<Guid> ids)
    {
        if ((source?.Images.Count ?? Current.DraftImages.Count) > 0)
            return "暂未创建定时任务。请先移除截图，或将截图内容整理成资料库文档。";
        foreach (var file in source?.Attachments ?? (IEnumerable<TextAttachment>)Current.DraftAttachments)
        {
            var document = Library.Documents.FirstOrDefault(item => item.Name == file.Name && item.Text == file.Text);
            if (document == null)
                return $"暂未创建定时任务。请先把「{file.Name}」导入资料库，再发送定时指令。";
            if (!ids.Contains(document.Id)) ids.Add(document.Id);
        }
        if (ids.Count > 0 && StockBriefing.Matches(prompt))
            return "行情播报只使用指令中的行情来源，请移除引用资料再创建。";

        long characters = prompt.Length;
        foreach (var id in ids)
        {
            if (Library.Find(id) is not { } document)
                return "先前引用的资料已移除。请回复「取消」，再选择资料重新创建。";
            characters += document.Text.Length;
        }
        return TextAttachments.GetRequestLimitIssue(ids.Count, characters);
    }

    public bool TryScheduleFromChat(bool requested = false, ChatMessage? source = null)
    {
        var conversation = Current;
        var input = (source?.Text ?? conversation.Draft).Trim();
        if (TryManageScheduleDelivery(input, source))
            return true;
        var explicitIntent = ScheduleRequest.IsCreationRequest(input);
        var create = requested || explicitIntent;
        var isTimingReply = ScheduleRequest.IsTimingReply(input);
        var pending = explicitIntent || source != null ? null : conversation.PendingSchedule;
        var cancel = pending != null && input.TrimEnd('。', '！', '!') is ("取消" or "取消定时" or "取消创建" or "算了");
        if (!create && (pending == null || (!cancel && !isTimingReply)))
            return false;
        var tool = source?.Tool ?? conversation.DraftTool;
        if (!cancel && tool is (ChatTool.Image or ChatTool.Analyze or ChatTool.Auto))
        {
            Notice = "定时任务支持文档与联网搜索，请先取消当前工具。";
            return true;
        }
        if (requested && !cancel && !isTimingReply)
            pending = null;
        if (!IsIdle || input.Length == 0)
        {
            Notice = IsIdle ? "输入要执行的内容和时间，例如「每隔 5 分钟生成库存简报」。" : "请等当前任务结束后再创建定时任务。";
            return true;
        }

        ChatMessage? submitted = source == null ? new ChatMessage { IsUser = true, Text = input, IsScheduleNote = true } : null;
        if (cancel)
        {
            conversation.PendingSchedule = null;
            conversation.DraftTool = ChatTool.None;
            conversation.Draft = "";
            RecordScheduleMessage(submitted, new ChatMessage { Text = "已取消创建定时任务。", IsScheduleNote = true }, conversation.Title);
            return true;
        }

        var ids = pending?.DocumentIds.ToList() ?? [];
        if (ScheduleAttachmentIssue(source, pending?.Prompt ?? input, ids) is { } referenceIssue)
        {
            Notice = referenceIssue;
            return true;
        }

        if (pending == null)
        {
            pending = new PendingScheduleDraft(input, null, source?.Workflow ?? conversation.DraftWorkflow ?? WorkflowKind.Document, ids, tool == ChatTool.Search);
        }
        else
        {
            pending = pending with { Timing = pending.Timing == null ? input : pending.Timing + "\n" + input, DocumentIds = ids };
        }

        var now = DateTimeOffset.Now;
        var draft = ScheduleRequest.Parse(pending.Prompt, pending.Timing, now.DateTime, out var issue);
        var next = draft == null ? null : ScheduleTime.NextAfter(draft, now);
        if (next == null)
        {
            conversation.PendingSchedule = pending;
            if (source == null)
            {
                conversation.Draft = "";
                conversation.DraftAttachments.Clear();
            }
            var question = draft == null ? issue : "这个时间已过。请告诉我新的执行时间。";
            if (ids.Count > 0) question += $" 已保留 {ids.Count} 份引用资料。";
            RecordScheduleMessage(submitted, new ChatMessage { Text = question, IsScheduleNote = true }, "新建定时任务");
            return true;
        }

        var model = Settings is { IsValid: true } currentModel ? currentModel : null;
        if (pending.WebSearch && WebPageReader.DeclinesBrowsing(pending.Prompt))
        {
            conversation.PendingSchedule = null;
            Notice = "指令要求不联网，请取消联网搜索后再创建。";
            return true;
        }
        ToolBinding? search = null;
        if (pending.WebSearch && model != null && !StockBriefing.Matches(pending.Prompt))
        {
            try { search = BindSearch(model); }
            catch (AssistantException e) { Notice = e.Message; return true; }
        }
        if (model is not { IsAvailable: true } && !StockBriefing.Matches(pending.Prompt))
        {
            Notice = "请先在模型中心配置执行模型，再发送这条定时指令。";
            return true;
        }

        var job = draft! with
        {
            ProjectId = ActiveProject?.Id,
            ModelId = model?.Id ?? Guid.Empty,
            ModelSelection = model != null ? CurrentModelSelection : null,
            Workflow = pending.Workflow,
            WebSearch = search != null, SearchService = search,
            DocumentIds = pending.DocumentIds,
            NextRunAt = next
        };
        if (!Automation.SaveJob(job))
        {
            Notice = Automation.Notice;
            return true;
        }

        conversation.PendingSchedule = null;
        if (source == null)
        {
            conversation.Draft = "";
            conversation.DraftAttachments.Clear();
            conversation.DraftTool = ChatTool.None;
        }
        RecordScheduleMessage(submitted, new ChatMessage
        {
            ScheduledJobId = job.Id,
            Text = $"已保存定时任务「{job.Name}」。\n{job.RepeatLabel} · 首次运行 {next.Value.ToLocalTime():yyyy-MM-dd HH:mm}" +
                (ids.Count > 0 ? $" · 引用 {ids.Count} 份资料" : "") +
                (search != null ? $" · 联网搜索 {search.Model}" + (ScheduledSearchNeedsApproval(job) ? "（当前权限下请手动执行）" : "") : "")
        }, job.Name, model?.Id, job.ModelSelection);
        return true;
    }

    private bool RecordScheduleMessage(ChatMessage? submitted, ChatMessage reply, string title, Guid? modelId = null,
        ModelSelection? selection = null)
    {
        var conversation = Current;
        if (conversation.Messages.Count == 0)
        {
            conversation.Title = title;
            RetireFirstMessageDraft(conversation);
        }

        if (conversation.ModelId.GetValueOrDefault() == Guid.Empty && modelId != null)
        {
            conversation.ModelId = modelId;
            conversation.ModelSelection = selection;
        }

        if (submitted != null)
            conversation.Messages.Add(submitted);
        conversation.Messages.Add(reply);
        conversation.IsSelected = true;
        UpdateHistory(conversation);
        RefreshNavigation();
        Notice = "";
        return Save(conversation);
    }

    public void OpenArtifacts()
    {
        SelectedArtifact ??= Artifacts.FirstOrDefault();
        OpenPage(Page.Artifacts);
    }

    private void OpenPage(Page page)
    {
        _page = page;
        _current.IsSelected = false;
        Notice = "";
        RefreshNavigation();
    }

    public void ReferenceLibraryDocuments(IEnumerable<LibraryDocument> documents)
    {
        if (IsInputLocked)
        {
            Notice = "请等待当前会话完成后再添加资料。";
            return;
        }

        var previousCount = Current.DraftAttachments.Count;
        var issue = AddAttachments(Current, documents.Select(document => document.ToAttachment()));
        if (issue != null)
        {
            Notice = issue;
            return;
        }

        var added = Current.DraftAttachments.Count - previousCount;
        OpenConversation(Current);
        if (added > 0)
            Notice = $"已引用 {added} 份资料。";
    }

    public void SaveArtifactToLibrary(ChatMessage reply)
    {
        Library.SaveArtifact(reply, out var message);
        Notice = message;
    }

    public void UseWorkflow(WorkflowKind? kind, bool usePrompt = false)
    {
        if (!IsIdle)
            return;

        var previousPrompt = Current.DraftWorkflow is { } previous ? OfficeWorkflows.Get(previous).Prompt : "";
        if (kind != null && Current.DraftTool == ChatTool.Image) Current.DraftTool = ChatTool.None;
        var untouched = string.IsNullOrWhiteSpace(Current.Draft) || Current.Draft.Trim() == previousPrompt;
        Current.DraftWorkflow = kind;
        if (untouched)
            Current.Draft = usePrompt && kind.HasValue ? OfficeWorkflows.Get(kind.Value).Prompt + "\n\n" : "";
        Notice = "";
    }

    public void AddExample()
    {
        if (IsIdle && Current.DraftWorkflow is { } kind)
        {
            var workflow = OfficeWorkflows.Get(kind);
            var fileName = Path.GetFileNameWithoutExtension(workflow.FileName) + "示例.txt";
            Notice = AddAttachments(Current, [new TextAttachment(fileName, workflow.Example)]) ?? "";
        }
    }

    public async Task AttachAsync(IEnumerable<string> paths)
    {
        if (!IsIdle)
            return;

        var conversation = Current;
        _readingFiles = true;
        RefreshBusy();
        Notice = "正在读取所选文件…";
        var issues = new List<string>();
        try
        {
            foreach (var path in paths)
            {
                if (Path.GetExtension(path).ToLowerInvariant() is ".jpg" or ".jpeg" or ".png")
                {
                    if (conversation.DraftImages.Count >= ImageAttachment.MaxPerTurn)
                    {
                        issues.Add($"每轮最多添加 {ImageAttachment.MaxPerTurn} 张图片。");
                        continue;
                    }
                    try { conversation.DraftImages.Add(await ClipboardImage.FromFileAsync(path)); }
                    catch (Exception error) when (error is IOException or InvalidDataException or FileFormatException or UnauthorizedAccessException or NotSupportedException or
                        ArgumentException or InvalidOperationException or ExternalException)
                    {
                        issues.Add($"无法添加 {Path.GetFileName(path)}，请检查图片格式和大小。");
                    }
                    continue;
                }
                if (conversation.DraftAttachments.Count >= TextAttachments.MaxCount)
                {
                    issues.Add($"每轮最多添加 {TextAttachments.MaxCount} 个文件。");
                    break;
                }

                try
                {
                    var attachment = await TextAttachments.ReadAsync(path);
                    if (AddAttachments(conversation, [attachment]) is { } issue)
                        issues.Add($"{attachment.Name} 未能添加。{issue}");
                }
                catch (InvalidDataException error) { issues.Add(error.Message); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    issues.Add($"无法读取 {Path.GetFileName(path)}，请检查文件是否可访问。");
                }
            }
        }
        finally
        {
            _readingFiles = false;
            RefreshBusy();
            if (ReferenceEquals(conversation, Current))
                Notice = string.Join("  ", issues);
        }
    }

    public async Task AttachScreenshotAsync(BitmapSource source)
    {
        if (!IsIdle)
        {
            Notice = "请等当前任务结束后再粘贴截图。";
            return;
        }

        var conversation = Current;
        if (conversation.DraftImages.Count >= ImageAttachment.MaxPerTurn)
        {
            Notice = $"每轮最多添加 {ImageAttachment.MaxPerTurn} 张截图。";
            return;
        }

        _readingFiles = true;
        RefreshBusy();
        Notice = "正在添加截图…";
        var issue = "";
        try
        {
            conversation.DraftImages.Add(await ClipboardImage.EncodeAsync(source));
        }
        catch (InvalidDataException error) { issue = error.Message; }
        catch (Exception error) when (error is IOException or FileFormatException or NotSupportedException or ArgumentException or InvalidOperationException or ExternalException)
        {
            issue = "无法读取这张截图，请重新复制后再粘贴。";
        }
        finally
        {
            _readingFiles = false;
            RefreshBusy();
            if (ReferenceEquals(conversation, Current))
                Notice = issue;
        }
    }

    public void SaveModel(ModelSettings settings, bool use)
    {
        var items = _profiles.Items.ToList();
        var index = items.FindIndex(profile => profile.Id == settings.Id);
        if (index == -1)
            items.Add(settings);
        else
            items[index] = settings;

        UpdateModels(use || _profiles.DefaultId == Guid.Empty
            ? new ModelProfiles(settings.Id, items)
            : _profiles with { Items = items });
        if (use)
            UseModel(settings);
    }

    public void RemoveModel(ModelSettings settings)
    {
        var items = _profiles.Items.Where(profile => profile.Id != settings.Id).ToArray();
        UpdateModels(_profiles.DefaultId == settings.Id
            ? new ModelProfiles(items.FirstOrDefault()?.Id ?? Guid.Empty, items)
            : _profiles with { Items = items });
    }

    private void UpdateModels(ModelProfiles updated)
    {
        _store.SaveModelProfiles(updated);
        foreach (var profile in _profiles.Items)
            if (profile != updated.Get(profile.Id)) ChatQuota.ForgetConnection(profile.Id);
        _profiles = updated;
        Usage.SetConnections(ConfiguredModels);
        Notify(nameof(ConfiguredModels));
        RefreshModel();
    }

    public bool SelectModel(Guid connectionId, string model)
    {
        var profile = _profiles.Get(connectionId);
        if (!ModelSettings.IsModelName(model))
            return false;
        var current = Settings;
        var selection = current.Id == connectionId && current.Model == model
            ? CurrentModelSelection
            : current.Id == connectionId && ModelAvailability.IdComparer.Equals(current.Model, model)
                ? new ModelSelection(model, current.ServiceTier, current.ReasoningEffort)
            : model == profile.Model ? null : new ModelSelection(model, null, null);
        return UseModel(profile, selection, remember: true);
    }

    public bool SetModelPerformance(string? tier, string? effort)
    {
        var current = Settings;
        return current.CanTunePerformance &&
            UseModel(_profiles.Get(current.Id), new ModelSelection(current.Model, tier, effort));
    }

    private bool UseModel(ModelSettings profile, ModelSelection? selection = null, bool remember = false)
    {
        if (!(selection?.ApplyTo(profile) ?? profile).IsAvailable)
        {
            Notice = "请先在「模型中心」配置这个模型的 API 密钥。";
            return false;
        }

        Current.ModelId = profile.Id;
        Current.ModelSelection = selection;
        RefreshModel();
        Notice = IsRunningHere ? "设置将在下一轮生效。" : "";
        if (remember && (_profiles.DefaultId != profile.Id || _profiles.DefaultSelection != selection))
        {
            var updated = _profiles with { DefaultId = profile.Id, DefaultSelection = selection };
            try
            {
                _store.SaveModelProfiles(updated);
                _profiles = updated;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or CryptographicException)
            {
                Notice = "模型已切换，暂时无法保存为新对话的默认选项。";
            }
        }
        if (Current.Messages.Count > 0)
            Save(Current);
        return true;
    }

    public async Task SendAsync()
    {
        if (IsRunningHere)
        {
            Stop();
            return;
        }
        if (!CanSend)
            return;
        if (TryManageScheduleDelivery(Current.Draft.Trim(), null))
            return;

        var request = new ChatMessage
        {
            IsUser = true,
            Text = Current.Draft.Trim(),
            Tool = Current.DraftTool,
            Workflow = Current.DraftWorkflow,
            Attachments = Current.DraftAttachments.ToArray(),
            Images = Current.DraftImages.ToArray()
        };

        var settings = Settings;
        if (!ValidateRequest(request, settings))
            return;

        Current.Draft = "";
        Current.DraftTool = ChatTool.None;
        Current.DraftAttachments.Clear();
        Current.DraftImages.Clear();
        await RunAsync(Current, request, settings);
    }

    public async Task RetryAsync(ChatMessage reply)
    {
        if (!IsIdle)
            return;

        var conversation = Current;
        var index = conversation.Messages.IndexOf(reply);
        if (index <= 0 || !conversation.Messages[index - 1].IsUser)
            return;

        var original = conversation.Messages[index - 1];
        var request = new ChatMessage
        {
            IsUser = true, Text = original.Text, Attachments = original.Attachments, Workflow = original.Workflow, Images = original.Images,
            Tool = original.Tool, SearchService = original.SearchService
        };
        var settings = Settings;
        if (ValidateRequest(request, settings))
            await RunAsync(conversation, request, settings, historyEnd: index - 1);
    }

    public void Stop()
    {
        _runCancellation?.Cancel();
        RefreshBusy();
    }

    private bool ValidateRequest(ChatMessage request, ModelSettings settings)
    {
        var issue = RequestIssue(request, settings, Current.ProjectId);
        if (issue == null)
            return true;
        Notice = issue;
        return false;
    }

    private string? RequestIssue(ChatMessage request, ModelSettings settings, Guid? projectId)
    {
        if (!settings.IsValid)
            return "请先在输入框下方选择模型。";
        if (!settings.IsAvailable)
            return "请在模型中心填写所选模型的 API 密钥。";
        try
        {
            var plan = PlanTools(settings, request.Tool, request.SearchService, request.Images.Count > 0);
            if (request.Tool == ChatTool.Image && plan.Steps[0].Service.ImageIssue(request.Images.Count) is { } issue)
                return issue;
        }
        catch (AssistantException e) { return e.Message; }
        if (request.Tool == ChatTool.Image && (request.Text.Length == 0 || request.Attachments.Count != 0 || request.Workflow != null))
            return "请描述画面或修改要求。绘图只接受文字和图片，请移除文档附件。";
        if (request.Tool is ChatTool.Search or ChatTool.Auto && WebPageReader.DeclinesBrowsing(request.Text))
            return "指令要求不联网，请先取消联网工具或修改指令。";
        if (request.Images.Count > ImageAttachment.MaxPerTurn || request.Images.Any(image => !image.IsValid))
            return $"每轮最多添加 {ImageAttachment.MaxPerTurn} 张可读取的截图。";
        if (request.Workflow is { } kind && request.Images.Count == 0 &&
            !OfficeWorkflows.HasMaterial(kind, request.Text, request.Attachments) &&
            (FindProject(projectId) is not { } project || !project.SourceIds.Any(id => Library.Find(id) != null)))
            return "请粘贴任务素材或引用资料库中的文档。";
        return TextAttachments.GetRequestLimitIssue(request.Attachments.Count,
            request.Text.Length + request.Attachments.Sum(file => (long)file.Text.Length));
    }

    // Capture a legacy plan once. A later profile edit must never rebind an existing plan.
    private ScheduledJob BindScheduleTargets(ScheduledJob job)
    {
        if (StockBriefing.Matches(job.Prompt) || job.ExecutionEndpoint != null && job.ModelSelection != null &&
            (!job.WebSearch || job.SearchService != null))
            return job;
        var model = ResolveModel(job.ModelId, job.ModelSelection);
        if (!model.IsValid || job.ModelSelection != null && !ModelSettings.IsModelName(job.ModelSelection.Model))
            return job;
        var endpoint = ToolBinding.Fingerprint(model);
        if (job.ExecutionEndpoint != null && job.ExecutionEndpoint != endpoint)
            return job;
        return job with
        {
            ExecutionEndpoint = endpoint,
            ModelSelection = job.ModelSelection ?? new ModelSelection(model.Model, model.ServiceTier, model.ReasoningEffort),
            SearchService = job.WebSearch ? job.SearchService ?? ToolBinding.For(model) : null
        };
    }

    private async Task<ScheduledRun> ExecuteScheduledAsync(ScheduledJob job, ScheduledRun run)
    {
        var target = job.DeliveryConversationId is { } id ? History.FirstOrDefault(c => c.Id == id) : null;
        if (job.DeliveryConversationId.HasValue && target == null)
            return run with { State = ReplyState.Failed, Notice = "绑定的会话不存在或无法读取，请重新绑定或在任务设置中更改结果去向。" };
        if (StockBriefing.Matches(job.Prompt))
            return await ExecuteStockBriefingAsync(job, run, target);

        var settings = ResolveModel(job.ModelId, job.ModelSelection);
        if (!settings.IsValid || job.ExecutionEndpoint != ToolBinding.Fingerprint(settings) ||
            !ModelSettings.IsModelName(job.ModelSelection?.Model) || job.WebSearch && job.SearchService == null)
            return ScheduleFailure(target, run, "任务执行连接已移除或地址已更改，请编辑任务并核对执行模型。");
        if (job.ProjectId.HasValue && FindProject(job.ProjectId) == null)
            return ScheduleFailure(target, run, "关联项目已移除或无法读取，请检查项目设置。");
        var references = new List<TextAttachment>();
        foreach (var documentId in job.DocumentIds)
        {
            var document = Library.Find(documentId);
            if (document == null)
                return ScheduleFailure(target, run, "计划引用的资料已移除，请编辑定时任务。");
            references.Add(document.ToAttachment());
        }

        if (!run.Manual && ScheduledSearchNeedsApproval(job))
            return run with { State = ReplyState.Skipped, Notice = "联网搜索需要批准，请点击「立即执行」确认本次联网。" };
        var request = new ChatMessage { IsUser = true, Text = job.Prompt, Workflow = job.Workflow, Attachments = references,
            Tool = job.WebSearch ? ChatTool.Search : ChatTool.None,
            SearchService = job.WebSearch ? job.SearchService : null };
        var issue = RequestIssue(request, settings, job.ProjectId);
        if (issue != null)
            return ScheduleFailure(target, run, issue);

        var conversation = target ?? new Conversation
        {
            Id = run.Id, ProjectId = job.ProjectId, ModelId = settings.Id, ModelSelection = job.ModelSelection
        };
        var reply = await RunAsync(conversation, request, settings, run, deliveryJob: target == null ? null : job);
        var completed = run with { State = reply.State, Notice = reply.Notice, ConversationId = conversation.Id };
        return target == null ? completed : ReportScheduledDelivery(target, completed);
    }

    private async Task<ScheduledRun> ExecuteStockBriefingAsync(ScheduledJob job, ScheduledRun run, Conversation? target)
    {
        var output = await StockBriefing.RunAsync(job.Prompt, run.StartedAt, _store,
            allowNetwork: run.Manual || !RequiresApproval(reason: null));
        var completed = run with { State = output.State, Notice = output.Notice };
        if (output.State == ReplyState.Skipped)
            return completed;

        var conversation = target ?? History.FirstOrDefault(item => item.Messages.Any(message =>
                message.IsScheduleConfirmation && !message.IsScheduleNote && message.ScheduledJobId == job.Id))
            ?? History.FirstOrDefault(item => item.Id == job.Id)
            ?? new Conversation { Id = job.Id, Title = job.Name, ProjectId = job.ProjectId, ModelId = job.ModelId };
        return AppendScheduledNote(conversation, completed, new ChatMessage
        {
            ModelLabel = target == null ? "定时播报" : $"定时播报 · {job.Name}",
            ScheduledRunId = run.Id,
            IsScheduleNote = true,
            Text = output.Text,
            Notice = output.State == ReplyState.Failed ? "" : output.Notice,
            State = output.State
        });
    }

    private ScheduledRun RecoverScheduledRun(ScheduledRun run)
    {
        var conversation = History.FirstOrDefault(item => item.Id == run.Id) ??
            History.FirstOrDefault(item => item.Messages.Any(message => message.ScheduledRunId == run.Id));
        var reply = conversation?.Messages.FirstOrDefault(message => message.ScheduledRunId == run.Id);
        return reply == null
            ? run with { State = ReplyState.Canceled, Notice = "上次退出时任务尚未完成。" }
            : run with { State = reply.State, Notice = reply.Notice, ConversationId = conversation!.Id };
    }

    private async Task<ChatMessage> RunAsync(Conversation conversation, ChatMessage request, ModelSettings settings,
        ScheduledRun? schedule = null, int? historyEnd = null, CodeTurn? code = null, ScheduledJob? deliveryJob = null)
    {
        var plan = PlanTools(settings, request.Tool, request.SearchService, request.Images.Count > 0);
        using var cancellation = new CancellationTokenSource();
        _runningConversation = conversation;
        _runCancellation = cancellation;
        if (deliveryJob == null)
        {
            if (ReferenceEquals(conversation, Current) && !HasSelectedConnection)
                conversation.ModelSelection = CurrentModelSelection;
            conversation.ModelId = settings.Id;
        }
        // A destination is an inbox only. Never include its transcript or change the chosen model.
        var history = schedule != null ? [] : conversation.Messages.Take(historyEnd ?? conversation.Messages.Count)
            .Where(message => !message.IsScheduleNote && message.ScheduledJobId == null).ToArray();
        if (code != null)
            history = history.Select(message => new ChatMessage
            {
                IsUser = message.IsUser, Text = message.Text, State = message.State
            }).ToArray();
        var workflow = request.Workflow is { } kind ? OfficeWorkflows.Get(kind) : null;
        var reply = new ChatMessage
        {
            ModelLabel = deliveryJob != null ? $"定时任务 · {deliveryJob.Name} · {settings.Model}" :
                request.Tool == ChatTool.Image ? plan.Steps[0].Service.Model : settings.Model,
            IsScheduleNote = deliveryJob != null,
            Tool = request.Tool,
            IsCodeSuggestion = code != null,
            CodeMode = code?.Mode ?? CodeRequestMode.Chat,
            ScheduledRunId = schedule?.Id,
            Workflow = request.Workflow,
            State = ReplyState.Running,
            Notice = code == null ? "正在生成回复…" : "正在读取项目目录…",
            Steps = workflow == null ? [] :
            [new() { Label = "准备任务素材" }, new() { Label = workflow.Title }, new() { Label = "保存 Markdown 文档" }]
        };

        if (conversation.Messages.Count == 0)
        {
            conversation.Title = schedule?.JobName ?? workflow?.Title ?? BuildTitle(request);
            RetireFirstMessageDraft(conversation);
        }

        if (deliveryJob == null) conversation.Messages.Add(request);
        conversation.Messages.Add(reply);
        conversation.IsSelected = IsWorkbench && ReferenceEquals(conversation, Current);
        UpdateHistory(conversation);
        if (workflow != null)
        {
            reply.PropertyChanged += TaskReply_Changed;
            Tasks.Insert(0, new TaskEntry(conversation, reply));
            RefreshTaskViews();
        }
        if (ReferenceEquals(conversation, Current))
            Notice = "";
        RefreshNavigation();
        RefreshBusy();
        Save(conversation);

        var streamText = new StringBuilder();
        var paintTimer = Stopwatch.StartNew();
        try
        {
            await Task.Yield();
            cancellation.Token.ThrowIfCancellationRequested();
            if (workflow != null)
            {
                reply.Steps[0].State = StepState.Complete;
                reply.Steps[1].State = StepState.Running;
                reply.Notice = "正在生成文档…";
            }

            if (request.Tool != ChatTool.None && schedule == null &&
                !await ConfirmToolAsync(conversation, request, settings, plan, reply, cancellation.Token))
            {
                FinishInterrupted(reply, ReplyState.Canceled, "已取消本次工具调用。");
                return reply;
            }
            if (request.Tool == ChatTool.Image)
            {
                await GenerateImageAsync(request, plan.Steps[0].Service, reply, cancellation.Token);
                return reply;
            }
            var pages = schedule == null && request.Tool == ChatTool.None
                ? await PrepareWebSourcesAsync(request, reply, cancellation.Token) : [];
            if (pages == null)
            {
                FinishInterrupted(reply, ReplyState.Canceled, "已取消网页读取。");
                return reply;
            }

            var input = code == null ? null : await PrepareCodeInputAsync(code, request, settings, history, reply, cancellation.Token);
            var modelRequest = request;
            if (input != null || pages.Length > 0)
            {
                var sources = input?.Files.Select(file => new TextAttachment(file.Path, file.Text)) ?? [];
                var attachments = sources.Concat(request.Attachments).Concat(pages).ToArray();
                if (pages.Length > 0 && request.Text.Length + attachments.Sum(file => (long)file.Text.Length) > TextAttachments.MaxRequestCharacters)
                    throw new AssistantException("本轮网页和资料合计过长，请减少引用后重试。");
                modelRequest = new ChatMessage
                {
                    IsUser = true, Text = request.Text, Workflow = request.Workflow, Images = request.Images, Attachments = attachments, Tool = request.Tool
                };
            }
            var codeInstructions = code?.Mode == CodeRequestMode.Inspect ? CodeProposal.InspectInstructions : CodeProposal.Instructions;
            var activity = schedule != null ? "定时任务" : code != null ? "项目代码" :
                request.Tool != ChatTool.None ? request.Tool.Label() : workflow != null ? "生成文档" : "聊天";
            var (text, toolStatus) = await RunWithToolsAsync(settings, history, modelRequest, reply, plan, AddDelta,
                schedule?.StartedAt, code == null ? null : codeInstructions,
                ProjectContextFor(deliveryJob == null ? conversation.ProjectId : deliveryJob.ProjectId, conversation.Id, request),
                pages.Length > 0, activity, cancellation.Token);
            cancellation.Token.ThrowIfCancellationRequested();
            if (code is { Mode: not CodeRequestMode.Inspect } && input != null)
                await ApplyCodeResponseAsync(code, input, text, reply, pages.Length > 0, cancellation.Token);
            else
            {
                reply.Text = text;
                reply.Notice = pages.Length > 0 ? $"已读取 {pages.Length} 个网页。" : toolStatus;
            }
            if (workflow != null)
            {
                reply.Steps[1].State = StepState.Complete;
                reply.Steps[2].State = StepState.Running;
                reply.Notice = "正在保存文档…";
                if (reply.Sources.Count > 0)
                {
                    var sources = reply.Sources.Where(source => !text.Contains(source.Url, StringComparison.Ordinal)).ToArray();
                    if (sources.Length > 0)
                        reply.Text = text += "\n\n## 参考来源\n\n" + string.Join("\n", sources.Select(source => $"- [{source.Host}]({source.Url})"));
                }
                reply.Artifact = await _store.SaveArtifactAsync(workflow.FileName, text, cancellation.Token);
                reply.Steps[2].State = StepState.Complete;
                reply.Notice = toolStatus;
            }

            if (reply.State == ReplyState.Running)
                reply.State = ReplyState.Complete;
        }
        catch (OperationCanceledException)
        {
            FinishInterrupted(reply, ReplyState.Canceled, "生成已停止。");
        }
        catch (AssistantException error)
        {
            reply.IsOpenAiCreditIssue = error.IsOpenAiCreditIssue;
            reply.IsPlanError = error.IsPlanError;
            FinishInterrupted(reply, ReplyState.Failed, error.Message);
        }
        catch (InvalidDataException error) when (code != null)
        {
            FinishInterrupted(reply, ReplyState.Failed, error.Message);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            FinishInterrupted(reply, ReplyState.Failed, "文档保存失败，请检查工作区的磁盘空间和访问权限。");
        }
        finally
        {
            if (reply.State != ReplyState.Complete && streamText.Length > reply.Text.Length)
                reply.Text = streamText.ToString();

            _runningConversation = null;
            _runCancellation = null;
            Save(conversation);
            if (IsSearchingHistory)
                NotifyVisibleHistory();
            RefreshBusy();
        }

        return reply;

        void AddDelta(string delta)
        {
            if (code is { Mode: not CodeRequestMode.Inspect })
                return;
            streamText.Append(delta);
            if (reply.Text.Length > 0 && paintTimer.ElapsedMilliseconds < 40)
                return;

            reply.Notice = "";
            reply.Text = streamText.ToString();
            paintTimer.Restart();
        }
    }

    private static string? AddAttachments(Conversation conversation, IEnumerable<TextAttachment> attachments)
    {
        var draft = conversation.DraftAttachments;
        var added = attachments.Except(draft).ToArray();
        if (added.Length == 0)
            return null;

        var characters = conversation.Draft.Trim().Length + draft.Concat(added).Sum(attachment => (long)attachment.Text.Length);
        var issue = TextAttachments.GetRequestLimitIssue(draft.Count + added.Length, characters);
        if (issue != null)
            return issue;

        foreach (var attachment in added)
            draft.Add(attachment);
        return null;
    }

    private static string BuildTitle(ChatMessage request)
    {
        var firstLine = request.Text.Split('\n', 2)[0].Trim();
        if (firstLine.Length == 0)
            return request.Attachments.FirstOrDefault()?.Name ?? request.Images.FirstOrDefault()?.Name ?? "新对话";

        var characters = new StringInfo(firstLine);
        return characters.LengthInTextElements <= 26 ? firstLine : characters.SubstringByTextElements(0, 26) + "…";
    }

    private static void FinishInterrupted(ChatMessage reply, ReplyState state, string notice)
    {
        reply.Notice = notice;
        reply.State = state;
        foreach (var step in reply.Steps.Where(step => step.State is StepState.Running or StepState.Waiting))
            step.State = step.State == StepState.Running && state == ReplyState.Failed ? StepState.Failed : StepState.Canceled;
    }

    private void UpdateHistory(Conversation conversation)
    {
        conversation.UpdatedAt = DateTimeOffset.Now;
        var index = History.IndexOf(conversation);
        if (index < 0)
        {
            History.Insert(0, conversation);
            AssignGroupDraft(conversation);
        }
        else if (index > 0)
            History.Move(index, 0);

        Notify(nameof(HasHistory));
        RefreshSidebarConversations();
        if (conversation.IsSelected) ExpandProjectSection(conversation.ProjectId);
    }

    private void TaskReply_Changed(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName is nameof(ChatMessage.State) or nameof(ChatMessage.Artifact))
            RefreshTaskViews();
    }

    private void RefreshTaskViews()
    {
        Notify(nameof(HasTasks));
        Notify(nameof(VisibleTasks));
        Notify(nameof(HasVisibleTasks));
        Notify(nameof(TaskEmptyText));
        Notify(nameof(Artifacts));
        Notify(nameof(HasArtifacts));
        if (ShowArtifacts && SelectedArtifact == null)
            SelectedArtifact = Artifacts.FirstOrDefault();
    }

    private bool Save(Conversation conversation)
    {
        try
        {
            _store.Save(conversation);
            _unsaved.Remove(conversation);
            return true;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            _unsaved.Add(conversation);
            Notice = "会话暂时只保存在此窗口中，请检查磁盘空间和工作区权限。";
            return false;
        }
    }

    private void WatchDraft(Conversation conversation)
    {
        conversation.PropertyChanged += OnDraftChanged;
        conversation.DraftAttachments.CollectionChanged += OnDraftAttachmentsChanged;
        conversation.DraftImages.CollectionChanged += OnDraftAttachmentsChanged;
    }

    private void UnwatchDraft(Conversation conversation)
    {
        conversation.PropertyChanged -= OnDraftChanged;
        conversation.DraftAttachments.CollectionChanged -= OnDraftAttachmentsChanged;
        conversation.DraftImages.CollectionChanged -= OnDraftAttachmentsChanged;
    }

    private void OnDraftChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName is nameof(Conversation.Draft) or nameof(Conversation.DraftWorkflow) or nameof(Conversation.DraftTool))
            RefreshDraft();
    }

    private void OnDraftAttachmentsChanged(object? sender, NotifyCollectionChangedEventArgs e) => RefreshDraft();

    private void RefreshDraft()
    {
        Notify(nameof(IsTaskMode));
        Notify(nameof(IsChatMode));
        Notify(nameof(TemplateName));
        Notify(nameof(HasTool));
        Notify(nameof(ActiveToolLabel));
        Notify(nameof(HasAttachments));
        Notify(nameof(HasImages));
        Notify(nameof(Placeholder));
        Notify(nameof(CanSend));
    }

    private void RefreshBusy()
    {
        Notify(nameof(IsIdle));
        Notify(nameof(IsInputLocked));
        Notify(nameof(IsRunningHere));
        Notify(nameof(CanSend));
        Notify(nameof(SendLabel));
    }

    private void RefreshNavigation()
    {
        RefreshScheduleCards();
        Notify(nameof(ShowTasks));
        Notify(nameof(ShowUsage));
        Notify(nameof(ShowToolSettings));
        Notify(nameof(ShowArtifacts));
        Notify(nameof(ShowLibrary));
        Notify(nameof(ShowSchedules));
        Notify(nameof(ShowWelcome));
        Notify(nameof(ShowConversation));
        Notify(nameof(IsWorkbench));
        NotifyProjectNavigation();
    }

    private void RefreshModel()
    {
        RefreshQuotaAccount();
        Notify(nameof(Settings));
        Notify(nameof(ActiveToolLabel));
        Notify(nameof(NeedsModel));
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
        SaveProjectSidebar();
        foreach (var conversation in _unsaved.ToArray())
            Save(conversation);
        _store.Dispose();
    }
}
