using System.Collections.ObjectModel;
using System.Collections.Specialized;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;

namespace LeysenaAI;

internal sealed class WorkspaceSession : ObservableModel, IDisposable
{
    private enum Page { Workbench, Tasks, Artifacts, Library, Schedules }

    private readonly WorkspaceStore _store;
    private readonly ModelClient _model = new();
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

    public WorkspaceSession(WorkspaceStore store)
    {
        _store = store;
        _current = _newConversation;
        WatchDraft(_current);

        var unreadable = new List<string>();
        var tasks = new List<TaskEntry>();
        foreach (var conversation in _store.LoadHistory(unreadable))
        {
            History.Add(conversation);
            foreach (var reply in conversation.Messages.Where(message => !message.IsUser))
            {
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
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        {
            Notice = "模型配置无法读取，请在模型中心检查连接。";
        }

        Library = new KnowledgeLibrary(store);
        Automation = new ScheduledTasks(store, ExecuteScheduledAsync, RecoverScheduledRun);
    }

    public ObservableCollection<Conversation> History { get; } = [];
    public ObservableCollection<TaskEntry> Tasks { get; } = [];
    public KnowledgeLibrary Library { get; }
    public ScheduledTasks Automation { get; }
    public Conversation Current => _current;
    public ModelSettings Settings => _profiles.Get(Current.ModelId is { } id && id != Guid.Empty ? id : _profiles.DefaultId);
    public IReadOnlyList<ModelSettings> ConfiguredModels => _profiles.Items;
    public IReadOnlyList<ModelSettings> ModelChoices => _profiles.Items;
    public bool NeedsModel => Settings.Id == Guid.Empty;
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
        _ => ShowWelcome ? "工作台" : Current.Title
    };
    public string HistoryQuery
    {
        get => _historyQuery;
        set
        {
            if (!Set(ref _historyQuery, value))
                return;
            Notify(nameof(VisibleHistory));
            Notify(nameof(HasVisibleHistory));
        }
    }
    public IEnumerable<Conversation> VisibleHistory => History.Where(item => item.Title.Contains(HistoryQuery.Trim(), StringComparison.OrdinalIgnoreCase));
    public bool HasVisibleHistory => VisibleHistory.Any();
    public string HistoryEmptyText => HasHistory ? "没有匹配的会话" : "还没有会话记录";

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
    public bool IsTaskMode => Current.DraftWorkflow.HasValue;
    public bool IsChatMode => !IsTaskMode;
    public string TemplateName => Current.DraftWorkflow is { } kind ? OfficeWorkflows.Get(kind).Title : "";
    public bool IsIdle => _runningConversation == null && !_readingFiles;
    public bool IsInputLocked => IsRunningHere || _readingFiles;
    public bool IsRunningHere => ReferenceEquals(Current, _runningConversation);
    public bool CanSend => IsRunningHere ? _runCancellation?.IsCancellationRequested == false
        : IsIdle && (!string.IsNullOrWhiteSpace(Current.Draft) || HasAttachments);
    public string SendLabel => IsRunningHere ? "停止生成" : "发送";
    public string Placeholder => IsTaskMode ? "描述任务，或粘贴要整理的素材…" : "问一个问题，或者交给我一项任务…";
    public string Notice { get => _notice; set => Set(ref _notice, value); }

    public void OpenHome() => OpenConversation(_newConversation);

    public void NewConversation()
    {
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
        Notice = "";
        RefreshNavigation();
        RefreshModel();
        RefreshDraft();
        RefreshBusy();
    }

    public void OpenTasks() => OpenPage(Page.Tasks);
    public void OpenLibrary() => OpenPage(Page.Library);
    public void OpenSchedules() => OpenPage(Page.Schedules);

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

    public void ReferenceLibraryDocument(LibraryDocument document)
    {
        if (IsInputLocked)
        {
            Notice = "请等待当前会话完成后再添加资料。";
            return;
        }

        if (AddAttachment(Current, document.ToAttachment()))
            OpenConversation(Current);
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
            AddAttachment(Current, new TextAttachment(fileName, workflow.Example));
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
                if (conversation.DraftAttachments.Count >= TextAttachments.MaxCount)
                {
                    issues.Add($"每轮最多添加 {TextAttachments.MaxCount} 个文件。");
                    break;
                }

                try
                {
                    var attachment = await TextAttachments.ReadAsync(path);
                    AddAttachment(conversation, attachment);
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

    public void SaveModel(ModelSettings settings, bool use)
    {
        var items = _profiles.Items.ToList();
        var index = items.FindIndex(profile => profile.Id == settings.Id);
        if (index == -1)
            items.Add(settings);
        else
            items[index] = settings;

        UpdateModels(new ModelProfiles(use ? settings.Id : _profiles.DefaultId, items));
        if (use)
            UseModel(settings);
    }

    public void RemoveModel(ModelSettings settings)
    {
        var items = _profiles.Items.Where(profile => profile.Id != settings.Id).ToArray();
        UpdateModels(new ModelProfiles(_profiles.DefaultId == settings.Id ? Guid.Empty : _profiles.DefaultId, items));
    }

    private void UpdateModels(ModelProfiles updated)
    {
        _store.SaveModelProfiles(updated);
        _profiles = updated;
        Notify(nameof(ConfiguredModels));
        Notify(nameof(ModelChoices));
        RefreshModel();
    }

    public void UseModel(ModelSettings settings)
    {
        if (!settings.IsAvailable)
        {
            Notice = "请先在「模型中心」配置这个模型的 API 密钥。";
            return;
        }

        Current.ModelId = settings.Id;
        RefreshModel();
        if (Current.Messages.Count > 0)
            Save(Current);
        Notice = IsRunningHere ? "模型切换将在下一轮生效。" : "";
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

        var request = new ChatMessage
        {
            IsUser = true,
            Text = Current.Draft.Trim(),
            Workflow = Current.DraftWorkflow,
            Attachments = Current.DraftAttachments.ToArray()
        };

        var settings = Settings;
        if (!ValidateRequest(request, settings))
            return;

        Current.Draft = "";
        Current.DraftAttachments.Clear();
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
            IsUser = true, Text = original.Text, Attachments = original.Attachments, Workflow = original.Workflow
        };
        var settings = Settings;
        if (ValidateRequest(request, settings))
            await RunAsync(conversation, request, settings);
    }

    public void Stop()
    {
        _runCancellation?.Cancel();
        RefreshBusy();
    }

    private bool ValidateRequest(ChatMessage request, ModelSettings settings)
    {
        var issue = RequestIssue(request, settings);
        if (issue == null)
            return true;
        Notice = issue;
        return false;
    }

    private static string? RequestIssue(ChatMessage request, ModelSettings settings)
    {
        if (settings.Id == Guid.Empty)
            return "请先到模型中心添加或选择一个模型。";
        if (!settings.IsAvailable)
            return "请在模型中心填写所选模型的 API 密钥。";
        if (request.Workflow is { } kind && !OfficeWorkflows.HasMaterial(kind, request.Text, request.Attachments))
            return "请粘贴任务素材或引用资料库中的文档。";
        if (request.Attachments.Count > TextAttachments.MaxCount ||
            request.Text.Length + request.Attachments.Sum(file => file.Text.Length) > 128_000)
            return "本轮资料太长，请减少文件数量或裁剪文本。";

        return null;
    }

    private async Task<ScheduledRun> ExecuteScheduledAsync(ScheduledJob job, ScheduledRun run)
    {
        var settings = _profiles.Get(job.ModelId);
        var references = new List<TextAttachment>();
        foreach (var documentId in job.DocumentIds)
        {
            var document = Library.Find(documentId);
            if (document == null)
                return run with { State = ReplyState.Failed, Notice = "计划引用的资料已移除，请编辑定时任务。" };
            references.Add(document.ToAttachment());
        }

        var request = new ChatMessage { IsUser = true, Text = job.Prompt, Workflow = job.Workflow, Attachments = references };
        var issue = RequestIssue(request, settings);
        if (issue != null)
            return run with { State = ReplyState.Failed, Notice = issue };

        var conversation = new Conversation { Id = run.Id, ModelId = settings.Id };
        var reply = await RunAsync(conversation, request, settings, run);
        return run with { State = reply.State, Notice = reply.Notice, ConversationId = conversation.Id };
    }

    private ScheduledRun RecoverScheduledRun(ScheduledRun run)
    {
        var conversation = History.FirstOrDefault(item => item.Id == run.Id);
        var reply = conversation?.Messages.FirstOrDefault(message => message.ScheduledRunId == run.Id);
        return reply == null
            ? run with { State = ReplyState.Canceled, Notice = "上次退出时任务尚未完成。" }
            : run with { State = reply.State, Notice = reply.Notice, ConversationId = conversation!.Id };
    }

    private async Task<ChatMessage> RunAsync(Conversation conversation, ChatMessage request, ModelSettings settings, ScheduledRun? schedule = null)
    {
        using var cancellation = new CancellationTokenSource();
        _runningConversation = conversation;
        _runCancellation = cancellation;
        conversation.ModelId = settings.Id;
        var history = conversation.Messages.ToArray();
        var workflow = request.Workflow is { } kind ? OfficeWorkflows.Get(kind) : null;
        var reply = new ChatMessage
        {
            ModelLabel = settings.Model,
            ScheduledRunId = schedule?.Id,
            Workflow = request.Workflow,
            State = ReplyState.Running,
            Notice = "正在生成回复…",
            Steps = workflow == null ? [] :
            [new() { Label = "准备任务素材" }, new() { Label = workflow.Title }, new() { Label = "保存 Markdown 文档" }]
        };

        if (conversation.Messages.Count == 0)
        {
            conversation.Title = schedule?.JobName ?? workflow?.Title ?? BuildTitle(request);
            if (ReferenceEquals(conversation, _newConversation))
                _newConversation = new Conversation();
        }

        conversation.Messages.Add(request);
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

            var text = await _model.ReplyAsync(settings, history, request, AddDelta, cancellation.Token);

            cancellation.Token.ThrowIfCancellationRequested();
            reply.Text = text;
            if (workflow != null)
            {
                reply.Steps[1].State = StepState.Complete;
                reply.Steps[2].State = StepState.Running;
                reply.Notice = "正在保存文档…";
                reply.Artifact = await _store.SaveArtifactAsync(workflow.FileName, text, cancellation.Token);
                reply.Steps[2].State = StepState.Complete;
            }

            reply.Notice = "";
            reply.State = ReplyState.Complete;
        }
        catch (OperationCanceledException)
        {
            FinishInterrupted(reply, ReplyState.Canceled, "生成已停止。");
        }
        catch (AssistantException error)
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
            RefreshBusy();
        }

        return reply;

        void AddDelta(string delta)
        {
            streamText.Append(delta);
            if (reply.Text.Length > 0 && paintTimer.ElapsedMilliseconds < 40)
                return;

            reply.Notice = "";
            reply.Text = streamText.ToString();
            paintTimer.Restart();
        }
    }

    private bool AddAttachment(Conversation conversation, TextAttachment attachment)
    {
        if (conversation.DraftAttachments.Contains(attachment))
            return true;
        if (conversation.DraftAttachments.Count >= TextAttachments.MaxCount)
        {
            Notice = $"每轮最多添加 {TextAttachments.MaxCount} 个文件。";
            return false;
        }

        conversation.DraftAttachments.Add(attachment);
        Notice = "";
        return true;
    }

    private static string BuildTitle(ChatMessage request)
    {
        var firstLine = request.Text.Split('\n', 2)[0].Trim();
        if (firstLine.Length == 0)
            return request.Attachments.FirstOrDefault()?.Name ?? "新对话";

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
            History.Insert(0, conversation);
        else if (index > 0)
            History.Move(index, 0);

        Notify(nameof(HasHistory));
        Notify(nameof(VisibleHistory));
        Notify(nameof(HasVisibleHistory));
        Notify(nameof(HistoryEmptyText));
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

    private void Save(Conversation conversation)
    {
        try
        {
            _store.Save(conversation);
            _unsaved.Remove(conversation);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            _unsaved.Add(conversation);
            Notice = "会话暂时只保存在此窗口中，请检查磁盘空间和工作区权限。";
        }
    }

    private void WatchDraft(Conversation conversation)
    {
        conversation.PropertyChanged += OnDraftChanged;
        conversation.DraftAttachments.CollectionChanged += OnDraftAttachmentsChanged;
    }

    private void UnwatchDraft(Conversation conversation)
    {
        conversation.PropertyChanged -= OnDraftChanged;
        conversation.DraftAttachments.CollectionChanged -= OnDraftAttachmentsChanged;
    }

    private void OnDraftChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName is nameof(Conversation.Draft) or nameof(Conversation.DraftWorkflow))
            RefreshDraft();
    }

    private void OnDraftAttachmentsChanged(object? sender, NotifyCollectionChangedEventArgs e) => RefreshDraft();

    private void RefreshDraft()
    {
        Notify(nameof(IsTaskMode));
        Notify(nameof(IsChatMode));
        Notify(nameof(TemplateName));
        Notify(nameof(HasAttachments));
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
        Notify(nameof(ShowTasks));
        Notify(nameof(ShowArtifacts));
        Notify(nameof(ShowLibrary));
        Notify(nameof(ShowSchedules));
        Notify(nameof(ShowWelcome));
        Notify(nameof(ShowConversation));
        Notify(nameof(IsWorkbench));
        Notify(nameof(PageTitle));
    }

    private void RefreshModel()
    {
        Notify(nameof(Settings));
        Notify(nameof(NeedsModel));
    }

    public void Dispose()
    {
        foreach (var conversation in _unsaved.ToArray())
            Save(conversation);
        _store.Dispose();
    }
}
