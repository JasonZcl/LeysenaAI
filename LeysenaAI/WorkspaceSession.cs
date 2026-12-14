using System.Collections.ObjectModel;
using System.Collections.Specialized;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Windows.Media.Imaging;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession : ObservableModel, IDisposable
{
    private enum Page { Workbench, Tasks, Artifacts, Library, Schedules, Projects }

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
        Appearance = store.LoadAppearance();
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
        LoadProjects();
        Automation = new ScheduledTasks(store, ExecuteScheduledAsync, RecoverScheduledRun);
    }

    public ObservableCollection<Conversation> History { get; } = [];
    internal event Action<Conversation>? ScheduledMessageAdded;
    public ObservableCollection<TaskEntry> Tasks { get; } = [];
    public KnowledgeLibrary Library { get; }
    public ScheduledTasks Automation { get; }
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
        _ => ShowWelcome ? ActiveProject?.Name ?? "工作台" : Current.Title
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
            Notify(nameof(HistoryHeading));
            Notify(nameof(HistoryEmptyText));
        }
    }
    public IEnumerable<Conversation> VisibleHistory
    {
        get
        {
            var query = HistoryQuery.Trim();
            var active = ActiveProject?.Id;
            var filtered = query.Length == 0
                ? History.Where(item => active.HasValue ? item.ProjectId == active : FindProject(item.ProjectId) == null)
                : History.Where(item =>
                item.Title.Contains(query, StringComparison.OrdinalIgnoreCase) ||
                item.Messages.Any(message => message.Text.Contains(query, StringComparison.OrdinalIgnoreCase)));
            return filtered.OrderByDescending(item => item.IsPinned);
        }
    }
    public bool HasVisibleHistory => VisibleHistory.Any();
    public string HistoryEmptyText => !string.IsNullOrWhiteSpace(HistoryQuery) ? "没有匹配的会话"
        : HasActiveProject ? "项目还没有对话" : "还没有独立对话";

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
        if (!string.IsNullOrWhiteSpace(HistoryQuery))
        {
            Notify(nameof(VisibleHistory));
            Notify(nameof(HasVisibleHistory));
        }
        return true;
    }

    public void ToggleConversationPin(Conversation conversation)
    {
        if (!History.Contains(conversation))
            return;

        conversation.IsPinned = !conversation.IsPinned;
        if (!Save(conversation))
            conversation.IsPinned = !conversation.IsPinned;
        Notify(nameof(VisibleHistory));
        Notify(nameof(ProjectChats));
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
    public bool IsIdle => _runningConversation == null && !_readingFiles;
    public bool IsInputLocked => IsRunningHere || _readingFiles;
    public bool IsRunningHere => ReferenceEquals(Current, _runningConversation);
    public bool CanSend => IsRunningHere ? _runCancellation?.IsCancellationRequested == false
        : IsIdle && (!string.IsNullOrWhiteSpace(Current.Draft) || HasAttachments || HasImages);
    public string SendLabel => IsRunningHere ? "停止生成" : "发送";
    public string Placeholder => IsTaskMode ? "描述要生成的文档，或粘贴素材…" : "发消息… @ 引用资料，/ 使用指令";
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
        Notice = "";
        RefreshNavigation();
        RefreshModel();
        RefreshDraft();
        RefreshBusy();
    }

    public void OpenTasks() => OpenPage(Page.Tasks);
    public void OpenLibrary() => OpenPage(Page.Library);
    public void OpenSchedules() => OpenPage(Page.Schedules);

    public bool TryScheduleFromChat(bool requested = false, ChatMessage? source = null)
    {
        var conversation = Current;
        var input = (source?.Text ?? conversation.Draft).Trim();
        var explicitIntent = ScheduleRequest.IsCreationRequest(input);
        var create = requested || explicitIntent;
        var isTimingReply = ScheduleRequest.IsTimingReply(input);
        var pending = explicitIntent || source != null ? null : conversation.PendingSchedule;
        var cancel = pending != null && input.TrimEnd('。', '！', '!') is ("取消" or "取消定时" or "取消创建" or "算了");
        if (!create && (pending == null || (!cancel && !isTimingReply)))
            return false;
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
            conversation.Draft = "";
            RecordScheduleMessage(submitted, new ChatMessage { Text = "已取消创建定时任务。", IsScheduleNote = true }, conversation.Title);
            return true;
        }

        if (pending == null)
        {
            var references = (source?.Attachments ?? (IEnumerable<TextAttachment>)conversation.DraftAttachments).ToHashSet();
            var ids = Library.Documents.Where(document => references.Contains(document.ToAttachment())).Select(document => document.Id).ToArray();
            pending = new PendingScheduleDraft(input, null, source?.Workflow ?? conversation.DraftWorkflow ?? WorkflowKind.Document, ids);
        }
        else
        {
            pending = pending with { Timing = pending.Timing == null ? input : pending.Timing + "\n" + input };
        }

        var now = DateTimeOffset.Now;
        var draft = ScheduleRequest.Parse(pending.Prompt, pending.Timing, now.DateTime, out var issue);
        var next = draft == null ? null : ScheduleTime.NextAfter(draft, now);
        if (next == null)
        {
            conversation.PendingSchedule = pending;
            if (source == null)
                conversation.Draft = "";
            var question = draft == null ? issue : "这个时间已过。请告诉我新的执行时间。";
            RecordScheduleMessage(submitted, new ChatMessage { Text = question, IsScheduleNote = true }, "新建定时任务");
            return true;
        }

        var model = Settings.IsValid ? Settings : ConfiguredModels.FirstOrDefault(item => item.IsAvailable);
        if (model is not { IsAvailable: true } && !StockBriefing.Matches(pending.Prompt))
        {
            Notice = "请先在模型中心配置执行模型，再发送这条定时指令。";
            return true;
        }

        var job = draft! with
        {
            ProjectId = ActiveProject?.Id,
            ModelId = model?.Id ?? Guid.Empty,
            ModelSelection = model is { } selected && Settings.Id == selected.Id ? CurrentModelSelection : null,
            Workflow = pending.Workflow,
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
            conversation.Draft = "";
        RecordScheduleMessage(submitted, new ChatMessage
        {
            ScheduledJobId = job.Id,
            Text = $"已保存定时任务「{job.Name}」。\n{job.RepeatLabel} · 首次运行 {next.Value.ToLocalTime():yyyy-MM-dd HH:mm}"
        }, job.Name, model?.Id, job.ModelSelection);
        return true;
    }

    private void RecordScheduleMessage(ChatMessage? submitted, ChatMessage reply, string title, Guid? modelId = null,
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
        Save(conversation);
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
        _profiles = updated;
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

        var request = new ChatMessage
        {
            IsUser = true,
            Text = Current.Draft.Trim(),
            Workflow = Current.DraftWorkflow,
            Attachments = Current.DraftAttachments.ToArray(),
            Images = Current.DraftImages.ToArray()
        };

        var settings = Settings;
        if (!ValidateRequest(request, settings))
            return;

        Current.Draft = "";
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
            IsUser = true, Text = original.Text, Attachments = original.Attachments, Workflow = original.Workflow, Images = original.Images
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
        if (request.Images.Count > ImageAttachment.MaxPerTurn || request.Images.Any(image => !image.IsValid))
            return $"每轮最多添加 {ImageAttachment.MaxPerTurn} 张可读取的截图。";
        if (request.Workflow is { } kind && request.Images.Count == 0 &&
            !OfficeWorkflows.HasMaterial(kind, request.Text, request.Attachments) &&
            (FindProject(projectId) is not { } project || !project.SourceIds.Any(id => Library.Find(id) != null)))
            return "请粘贴任务素材或引用资料库中的文档。";
        return TextAttachments.GetRequestLimitIssue(request.Attachments.Count,
            request.Text.Length + request.Attachments.Sum(file => (long)file.Text.Length));
    }

    private async Task<ScheduledRun> ExecuteScheduledAsync(ScheduledJob job, ScheduledRun run)
    {
        if (StockBriefing.Matches(job.Prompt))
            return await ExecuteStockBriefingAsync(job, run);

        var settings = ResolveModel(job.ModelId, job.ModelSelection);
        var references = new List<TextAttachment>();
        foreach (var documentId in job.DocumentIds)
        {
            var document = Library.Find(documentId);
            if (document == null)
                return run with { State = ReplyState.Failed, Notice = "计划引用的资料已移除，请编辑定时任务。" };
            references.Add(document.ToAttachment());
        }

        var request = new ChatMessage { IsUser = true, Text = job.Prompt, Workflow = job.Workflow, Attachments = references };
        var issue = RequestIssue(request, settings, job.ProjectId);
        if (issue != null)
            return run with { State = ReplyState.Failed, Notice = issue };

        var conversation = new Conversation
        {
            Id = run.Id, ProjectId = job.ProjectId, ModelId = settings.Id, ModelSelection = job.ModelSelection
        };
        var reply = await RunAsync(conversation, request, settings, run);
        return run with { State = reply.State, Notice = reply.Notice, ConversationId = conversation.Id };
    }

    private async Task<ScheduledRun> ExecuteStockBriefingAsync(ScheduledJob job, ScheduledRun run)
    {
        var output = await StockBriefing.RunAsync(job.Prompt, run.StartedAt, _store);
        var completed = run with { State = output.State, Notice = output.Notice };
        if (output.State == ReplyState.Skipped)
            return completed;

        var conversation = History.FirstOrDefault(item => item.Messages.Any(message =>
                message.IsScheduleConfirmation && message.ScheduledJobId == job.Id))
            ?? History.FirstOrDefault(item => item.Id == job.Id)
            ?? new Conversation { Id = job.Id, Title = job.Name, ProjectId = job.ProjectId, ModelId = job.ModelId };
        conversation.Messages.Add(new ChatMessage
        {
            ModelLabel = "定时播报",
            ScheduledRunId = run.Id,
            IsScheduleNote = true,
            Text = output.Text,
            Notice = output.State == ReplyState.Failed ? "" : output.Notice,
            State = output.State
        });
        UpdateHistory(conversation);
        if (ReferenceEquals(Current, conversation))
            RefreshNavigation();
        Save(conversation);
        ScheduledMessageAdded?.Invoke(conversation);
        return completed with { ConversationId = conversation.Id };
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
        ScheduledRun? schedule = null, int? historyEnd = null, CodeTurn? code = null)
    {
        using var cancellation = new CancellationTokenSource();
        _runningConversation = conversation;
        _runCancellation = cancellation;
        if (ReferenceEquals(conversation, Current) && !HasSelectedConnection)
            conversation.ModelSelection = CurrentModelSelection;
        conversation.ModelId = settings.Id;
        var history = conversation.Messages.Take(historyEnd ?? conversation.Messages.Count)
            .Where(message => !message.IsScheduleNote && message.ScheduledJobId == null).ToArray();
        if (code != null)
            history = history.Select(message => new ChatMessage
            {
                IsUser = message.IsUser, Text = message.Text, State = message.State
            }).ToArray();
        var workflow = request.Workflow is { } kind ? OfficeWorkflows.Get(kind) : null;
        var reply = new ChatMessage
        {
            ModelLabel = settings.Model,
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

            var input = code == null ? null : await PrepareCodeInputAsync(code, request, settings, history, reply, cancellation.Token);
            var modelRequest = input == null ? request : new ChatMessage
            {
                IsUser = true, Text = request.Text,
                Images = request.Images,
                Attachments = input.Files.Select(file => new TextAttachment(file.Path, file.Text)).Concat(request.Attachments).ToArray()
            };
            var codeInstructions = code?.Mode == CodeRequestMode.Inspect ? CodeProposal.InspectInstructions : CodeProposal.Instructions;
            var text = await _model.ReplyAsync(settings, history, modelRequest, AddDelta, cancellation.Token, schedule?.StartedAt,
                code == null ? null : codeInstructions, ProjectContextFor(conversation, request));

            cancellation.Token.ThrowIfCancellationRequested();
            if (code is { Mode: not CodeRequestMode.Inspect } && input != null)
                await ApplyCodeResponseAsync(code, input, text, reply, cancellation.Token);
            else
            {
                reply.Text = text;
                reply.Notice = "";
            }
            if (workflow != null)
            {
                reply.Steps[1].State = StepState.Complete;
                reply.Steps[2].State = StepState.Running;
                reply.Notice = "正在保存文档…";
                reply.Artifact = await _store.SaveArtifactAsync(workflow.FileName, text, cancellation.Token);
                reply.Steps[2].State = StepState.Complete;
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
            if (!string.IsNullOrWhiteSpace(HistoryQuery))
            {
                Notify(nameof(VisibleHistory));
                Notify(nameof(HasVisibleHistory));
            }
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
            History.Insert(0, conversation);
        else if (index > 0)
            History.Move(index, 0);

        Notify(nameof(HasHistory));
        Notify(nameof(VisibleHistory));
        Notify(nameof(HasVisibleHistory));
        Notify(nameof(HistoryEmptyText));
        Notify(nameof(ProjectChats));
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
        Notify(nameof(ShowTasks));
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
        Notify(nameof(Settings));
        Notify(nameof(NeedsModel));
    }

    public void Dispose()
    {
        Library.Documents.CollectionChanged -= ProjectLibrary_Changed;
        foreach (var conversation in _unsaved.ToArray())
            Save(conversation);
        _store.Dispose();
    }
}
