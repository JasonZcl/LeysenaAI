using System.IO;
using System.Text.Json;

namespace LeysenaAI;

internal sealed class ProjectSidebarSection(WorkspaceProject project) : SidebarSection
{
    private const int RecentCount = 5;
    private WorkspaceProject _project = project;
    private bool _isActive;
    private bool _showAll;
    private string _moreLabel = "";

    public WorkspaceProject Project { get => _project; internal set => Set(ref _project, value); }
    public bool IsActive { get => _isActive; internal set => Set(ref _isActive, value); }
    public IReadOnlyList<Conversation> SidebarChats { get; private set; } = [];
    public string MoreLabel { get => _moreLabel; private set => Set(ref _moreLabel, value); }

    internal void ToggleAll()
    {
        _showAll = !_showAll;
        RefreshPreview();
    }

    internal void RefreshPreview()
    {
        // Pinned rows don't consume a recent slot. Keep a selected older search result visible too.
        var limit = Conversations.TakeWhile(c => c.IsPinned).Count() + RecentCount;
        var selected = Conversations.Skip(limit).FirstOrDefault(c => c.IsSelected);
        var hasMore = Conversations.Count > limit + (selected == null ? 0 : 1);
        if (!hasMore) _showAll = false;
        MoreLabel = !hasMore ? "" : _showAll ? "收起更多对话" : $"展开全部 {Conversations.Count} 条对话";
        IReadOnlyList<Conversation> visible = Conversations;
        if (hasMore && !_showAll)
        {
            var preview = Conversations.Take(limit).ToList();
            if (selected != null) preview.Add(selected);
            visible = preview;
        }
        if (SidebarChats.SequenceEqual(visible)) return;
        SidebarChats = visible;
        Notify(nameof(SidebarChats));
    }
}

internal sealed partial class WorkspaceSession
{
    public IReadOnlyList<ProjectSidebarSection> SidebarProjects { get; private set; } = [];
    private HashSet<Guid> _initiallyExpanded = [];

    private void LoadProjectSidebar()
    {
        SyncProjectSections();
        HashSet<Guid>? expanded = null;
        try { expanded = _store.LoadExpandedProjects(); }
        catch (Exception error) when (WorkspaceStore.IsReadError(error)) { }
        if (expanded == null)
        {
            // Give existing workspaces a useful first view without opening every project.
            var latest = History.FirstOrDefault(chat => FindProject(chat.ProjectId) != null);
            expanded = latest?.ProjectId is { } id ? [id] : [];
        }
        foreach (var section in SidebarProjects)
            section.IsExpanded = expanded.Contains(section.Project.Id);
        _initiallyExpanded = expanded;
    }

    private void SaveProjectSidebar()
    {
        if (!_canSaveProjects) return;
        var expanded = SidebarProjects.Where(s => s.IsExpanded).Select(s => s.Project.Id).ToArray();
        if (_initiallyExpanded.SetEquals(expanded)) return;
        try { _store.SaveExpandedProjects(expanded); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // Failure to remember presentation state must never block saving conversations on exit.
        }
    }

    private void SyncProjectSections()
    {
        var previous = SidebarProjects.ToDictionary(s => s.Project.Id);
        var sections = Projects.Select(project =>
        {
            if (!previous.TryGetValue(project.Id, out var section))
                return new ProjectSidebarSection(project);
            section.Project = project;
            return section;
        }).ToArray();
        if (SidebarProjects.SequenceEqual(sections)) return;
        SidebarProjects = sections;
        Notify(nameof(SidebarProjects));
    }

    private bool ExpandProjectSection(Guid? id)
    {
        if (id == null || SidebarProjects.FirstOrDefault(s => s.Project.Id == id) is not { } section)
            return false;
        section.IsExpanded = true;
        return true;
    }

    private void RefreshSidebarConversations()
    {
        // History is already newest-first. Stable ordering keeps pinned conversations first
        // without changing the stored project or the user's optional group membership.
        var ordered = History.OrderByDescending(c => c.IsPinned).ToArray();
        var byProject = ordered.Where(c => c.ProjectId.HasValue).ToLookup(c => c.ProjectId!.Value);
        var byGroup = ordered.Where(c => _groupByConversation.ContainsKey(c.Id)).ToLookup(c => _groupByConversation[c.Id]);
        foreach (var section in SidebarProjects)
        {
            section.UpdateConversations(byProject[section.Project.Id].ToArray());
            section.RefreshPreview();
        }
        foreach (var section in ConversationGroups)
            section.UpdateConversations(byGroup[section.Group.Id].ToArray());

        var projects = Projects.ToDictionary(p => p.Id, p => p.Name);
        var groups = ConversationGroups.ToDictionary(g => g.Group.Id, g => g.Group.Name);
        foreach (var chat in ordered)
        {
            var project = chat.ProjectId is { } id ? projects.GetValueOrDefault(id) : null;
            var group = _groupByConversation.TryGetValue(chat.Id, out var groupId) ? groups.GetValueOrDefault(groupId) : null;
            chat.SidebarLocation = (project, group) switch
            {
                (not null, not null) => $"项目 · {project}{Environment.NewLine}分组 · {group}",
                (not null, null) => $"项目 · {project}",
                (null, not null) => $"分组 · {group}",
                _ => "独立对话"
            };
        }
        NotifyVisibleHistory();
        Notify(nameof(ProjectChats));
    }
}

internal sealed partial class WorkspaceStore
{
    private string ExpandedProjectsPath => Path.Combine(_root, "expanded-projects.json");
    internal HashSet<Guid>? LoadExpandedProjects() =>
        File.Exists(ExpandedProjectsPath) ? ReadJson<HashSet<Guid>>(ExpandedProjectsPath) : null;
    internal void SaveExpandedProjects(Guid[] ids) =>
        WriteText(ExpandedProjectsPath, JsonSerializer.Serialize(ids, JsonOptions));
}
