using System.ComponentModel;
using System.Globalization;
using System.IO;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    public bool HasHistory => History.Count > 0;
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
    private (string Heading, string EmptyText) HistoryLabels => (IsSearchingHistory, ConversationGroups.Count) switch
    {
        (true, _) => ("搜索结果", "没有匹配的会话"),
        (_, > 0) => ("未分组", "暂无未分组会话"),
        _ => ("独立对话", "还没有独立对话")
    };
    public string HistoryHeading => HistoryLabels.Heading;

    public IEnumerable<Conversation> VisibleHistory
    {
        get
        {
            var query = HistoryQuery.Trim();
            var filtered = query.Length == 0
                ? History.Where(IsIndependentConversation)
                : History.Where(item => MatchesHistoryQuery(item, query));
            return filtered.OrderByDescending(item => item.IsPinned);
        }
    }

    private bool IsIndependentConversation(Conversation conversation) =>
        !_groupByConversation.ContainsKey(conversation.Id) && FindProject(conversation.ProjectId) == null;

    private static bool MatchesHistoryQuery(Conversation conversation, string query) =>
        conversation.Title.Contains(query, StringComparison.OrdinalIgnoreCase) ||
        conversation.SidebarLocation.Contains(query, StringComparison.OrdinalIgnoreCase) ||
        conversation.Messages.Any(message => message.Text.Contains(query, StringComparison.OrdinalIgnoreCase));

    public bool HasVisibleHistory => VisibleHistory.Any();
    public string HistoryEmptyText => HistoryLabels.EmptyText;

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

    private void RestoreHistory()
    {
        var unreadable = new List<string>();
        var tasks = new List<TaskEntry>();
        foreach (var conversation in _store.LoadHistory(unreadable))
        {
            History.Add(conversation);
            foreach (var reply in conversation.Messages.Where(message => !message.IsUser))
            {
                if (reply.Usage.Count != 0) reply.FormatUsage(Usage.Money);
                if (reply.PictureId is { } id && File.Exists(_store.ImagePath(id)))
                    reply.PicturePath = _store.ImagePath(id);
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
    }

    private static string BuildTitle(ChatMessage request)
    {
        var firstLine = request.Text.Split('\n', 2)[0].Trim();
        if (firstLine.Length == 0)
            return request.Attachments.FirstOrDefault()?.Name ?? request.Images.FirstOrDefault()?.Name ?? "新对话";

        var characters = new StringInfo(firstLine);
        return characters.LengthInTextElements <= 26 ? firstLine : characters.SubstringByTextElements(0, 26) + "…";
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

    public bool HasTasks => Tasks.Count > 0;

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
}
