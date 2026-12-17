using System.Collections.Specialized;
using System.IO;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    private IReadOnlyList<WorkspaceProject> _projects = [];
    private readonly Dictionary<Guid, Conversation> _projectDrafts = [];
    private Guid? _overviewProjectId;
    private bool _canSaveProjects = true;

    public IReadOnlyList<WorkspaceProject> Projects => _projects;
    public bool ShowProjects => _page == Page.Projects;
    public WorkspaceProject? ActiveProject =>
        FindProject(ShowProjects ? _overviewProjectId : IsWorkbench ? Current.ProjectId : null);
    public bool HasActiveProject => ActiveProject != null;
    public bool ShowProjectLink => IsWorkbench && HasActiveProject;
    public string NewChatLabel => HasActiveProject ? "新建项目对话" : "新建对话";

    public IReadOnlyList<Conversation> ProjectChats => ActiveProject is { } project
        ? SidebarProjects.FirstOrDefault(s => s.Project.Id == project.Id)?.Conversations ?? [] : [];
    public IReadOnlyList<LibraryDocument> ProjectSources => ActiveProject is { } project ? SourcesFor(project) : [];
    public IEnumerable<LibraryDocument> AvailableProjectSources => ActiveProject is { } project
        ? Library.Documents.Where(document => !project.SourceIds.Contains(document.Id)) : [];

    internal WorkspaceProject? FindProject(Guid? id) =>
        id.HasValue ? _projects.FirstOrDefault(project => project.Id == id.Value) : null;

    private void LoadProjects()
    {
        try { _projects = _store.LoadProjects(); }
        catch (Exception error) when (WorkspaceStore.IsReadError(error))
        {
            _canSaveProjects = false;
            Notice = "无法读取项目配置，原文件已保留。";
        }
        Library.Documents.CollectionChanged += ProjectLibrary_Changed;
    }

    public void OpenProject(WorkspaceProject project)
    {
        if (FindProject(project.Id) == null)
            return;
        _overviewProjectId = project.Id;
        ExpandProjectSection(project.Id);
        OpenPage(Page.Projects);
    }

    public void OpenProjects()
    {
        _overviewProjectId = null;
        OpenPage(Page.Projects);
    }

    public void StartProjectChat(WorkspaceProject project)
    {
        if (FindProject(project.Id) == null)
            return;
        if (!_projectDrafts.TryGetValue(project.Id, out var draft))
        {
            draft = new Conversation { ProjectId = project.Id };
            _projectDrafts.Add(project.Id, draft);
        }
        OpenConversation(draft);
    }

    private void RetireFirstMessageDraft(Conversation conversation)
    {
        if (ReferenceEquals(conversation, _newConversation))
            _newConversation = new Conversation();
        if (conversation.ProjectId is { } projectId && _projectDrafts.TryGetValue(projectId, out var draft) &&
            ReferenceEquals(draft, conversation))
            _projectDrafts.Remove(projectId);
    }

    public bool SaveProject(WorkspaceProject project)
    {
        var name = project.Name.Trim();
        if (name.Length is 0 or > WorkspaceProject.MaxNameLength || name.Any(char.IsControl))
        {
            Notice = $"请输入 1 至 {WorkspaceProject.MaxNameLength} 个字符的项目名称。";
            return false;
        }
        if (project.Instructions.Length > WorkspaceProject.MaxInstructionsLength)
        {
            Notice = $"项目指令最多 {WorkspaceProject.MaxInstructionsLength} 个字符。";
            return false;
        }
        if (_projects.Any(item => item.Id != project.Id && string.Equals(item.Name, name, StringComparison.OrdinalIgnoreCase)))
        {
            Notice = "已有同名项目，请输入其他名称。";
            return false;
        }

        var folder = project.CodeFolder.Trim();
        if (folder.Length > 0)
        {
            try
            {
                if (!Path.IsPathFullyQualified(folder))
                    throw new ArgumentException();
                folder = Path.TrimEndingDirectorySeparator(Path.GetFullPath(folder));
            }
            catch (Exception error) when (error is ArgumentException or NotSupportedException or IOException)
            {
                Notice = "代码目录的路径有误，请重新选择。";
                return false;
            }
        }
        project = project with { Name = name, CodeFolder = folder, SourceIds = project.SourceIds.Distinct().ToArray() };
        var items = _projects.ToList();
        var index = items.FindIndex(item => item.Id == project.Id);
        if (index >= 0)
            items[index] = project;
        else
            items.Insert(0, project);
        return CommitProjects(items.ToArray());
    }

    public bool RemoveProject(WorkspaceProject project)
    {
        if (FindProject(project.Id) == null || !CommitProjects(_projects.Where(item => item.Id != project.Id).ToArray()))
            return false;
        _projectDrafts.Remove(project.Id);
        if (_overviewProjectId == project.Id)
            _overviewProjectId = null;
        return true;
    }

    private bool CommitProjects(IReadOnlyList<WorkspaceProject> projects)
    {
        if (!_canSaveProjects)
        {
            Notice = "项目配置未能读取，请恢复项目文件后重启应用。";
            return false;
        }
        try { _store.SaveProjects(projects); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Notice = "无法保存项目，请检查工作区权限或磁盘空间。";
            return false;
        }
        _projects = projects;
        SyncProjectSections();
        RefreshSidebarConversations();
        Notify(nameof(Projects));
        NotifyProjectNavigation();
        return true;
    }

    public bool AddProjectSources(WorkspaceProject project, IEnumerable<LibraryDocument> sources)
    {
        // Use the newest project record if a picker was open while an import ran.
        if (FindProject(project.Id) is not { } current)
            return false;
        var sourceIds = current.SourceIds.Concat(sources.Select(document => document.Id)).Distinct().ToArray();
        if (sourceIds.Length == current.SourceIds.Count)
            return true;
        if (!SaveProject(current with { SourceIds = sourceIds }))
            return false;
        Notice = $"已加入 {sourceIds.Length - current.SourceIds.Count} 份项目资料。";
        return true;
    }

    public void RemoveProjectSource(WorkspaceProject project, LibraryDocument source)
    {
        if (FindProject(project.Id) is not { } current || !current.SourceIds.Contains(source.Id))
            return;
        if (SaveProject(current with { SourceIds = current.SourceIds.Where(id => id != source.Id).ToArray() }))
            Notice = "已移出项目资料。";
    }

    public bool MoveConversation(Conversation conversation, Guid? projectId)
    {
        if (!IsIdle || !History.Contains(conversation) || (projectId.HasValue && FindProject(projectId) == null))
            return false;
        var previous = conversation.ProjectId;
        if (projectId == previous)
            return true;
        conversation.ProjectId = projectId;
        if (!Save(conversation))
        {
            conversation.ProjectId = previous;
            return false;
        }
        RefreshSidebarConversations();
        if (!ExpandProjectSection(projectId))
            ExpandConversationGroup(GetConversationGroupId(conversation));
        NotifyProjectNavigation();
        Notice = FindProject(projectId) is { } destination ? $"会话已移入「{destination.Name}」。" : "会话已移出项目。";
        return true;
    }

    private IReadOnlyList<LibraryDocument> SourcesFor(WorkspaceProject project) =>
        project.SourceIds.Select(Library.Find).OfType<LibraryDocument>().ToArray();

    private ProjectPrompt? ProjectContextFor(Guid? projectId, Guid conversationId, ChatMessage request)
    {
        if (FindProject(projectId) is not { } project)
            return null;
        var attached = request.Attachments.ToHashSet();
        var sources = SourcesFor(project).Where(document => !attached.Contains(document.ToAttachment())).ToArray();
        var recent = project.UseRecentChats ? RecentProjectExcerpts(project.Id, conversationId).Take(4).ToArray() : [];
        return new ProjectPrompt(project.Instructions, sources, recent);
    }

    private IEnumerable<string> RecentProjectExcerpts(Guid projectId, Guid excluding)
    {
        foreach (var chat in History.Where(chat => chat.ProjectId == projectId && chat.Id != excluding))
        {
            for (var index = chat.Messages.Count - 1; index > 0; index--)
            {
                var reply = chat.Messages[index];
                var question = chat.Messages[index - 1];
                if (reply.IsUser || reply.IsScheduleNote || reply.IsScheduleConfirmation ||
                    reply.ArtifactEditId != null || question.ArtifactEditId != null ||
                    reply.State != ReplyState.Complete || string.IsNullOrWhiteSpace(reply.Text) ||
                    !question.IsUser || question.IsScheduleNote)
                    continue;
                yield return $"【{Clip(chat.Title, 100)}】\n提问：{Clip(question.Text, 280)}\n回复：{Clip(reply.Text, 670)}";
                break;
            }
        }
    }

    private static string Clip(string value, int length) =>
        value.Length <= length ? value : value[..(char.IsHighSurrogate(value[length - 1]) ? length - 1 : length)] + "…";

    private void ProjectLibrary_Changed(object? sender, NotifyCollectionChangedEventArgs e)
    {
        Notify(nameof(ProjectSources));
        Notify(nameof(AvailableProjectSources));
    }

    private void NotifyProjectNavigation()
    {
        var active = ActiveProject?.Id;
        foreach (var section in SidebarProjects)
        {
            if (section.IsActive || section.Project.Id == active)
                section.RefreshPreview();
            section.IsActive = section.Project.Id == active;
        }
        Notify(nameof(ShowProjects));
        Notify(nameof(ActiveProject));
        Notify(nameof(HasActiveProject));
        Notify(nameof(ShowProjectLink));
        Notify(nameof(NewChatLabel));
        Notify(nameof(ProjectChats));
        Notify(nameof(ProjectSources));
        Notify(nameof(AvailableProjectSources));
        Notify(nameof(PageTitle));
    }
}
