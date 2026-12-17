namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    public bool ShowTasks => _page == Page.Tasks;
    public bool ShowArtifacts => _page == Page.Artifacts;
    public bool ShowLibrary => _page == Page.Library;
    public bool ShowSchedules => _page == Page.Schedules;
    public bool ShowWelcome => IsWorkbench && Current.Messages.Count == 0;
    public bool ShowConversation => IsWorkbench && Current.Messages.Count > 0;
    public bool IsWorkbench => _page == Page.Workbench;
    public string PageTitle => _page switch
    {
        Page.Tasks => "任务中心",
        Page.Artifacts => "成果库",
        Page.Library => "资料库",
        Page.Schedules => "定时任务",
        Page.Projects => "项目",
        Page.Usage => "用量与预算",
        Page.ToolSettings => "工具与计价",
        _ => ShowWelcome ? ActiveProject?.Name ?? GroupDraftTitle ?? "工作台" : Current.Title
    };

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

    public void OpenArtifacts(TaskEntry? source = null)
    {
        SelectedArtifact = source ?? SelectedArtifact ?? Artifacts.FirstOrDefault();
        RequestedArtifactId = source == null ? null : ArtifactItem.PrimaryId(source.Conversation, source.Reply);
        OpenPage(Page.Artifacts);
    }

    private void OpenPage(Page page)
    {
        _page = page;
        _current.IsSelected = false;
        Notice = "";
        RefreshNavigation();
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
}
