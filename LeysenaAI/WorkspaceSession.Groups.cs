using System.IO;
using System.Text.Json;

namespace LeysenaAI;

internal sealed record ConversationGroup(Guid Id, string Name, IReadOnlyList<Guid> ConversationIds)
{
    public const int MaxNameLength = 60;

    public static bool IsValidName(string? name) => !string.IsNullOrWhiteSpace(name) &&
        name.Length <= MaxNameLength && !name.Any(char.IsControl);
}

internal sealed class ConversationGroupSection(ConversationGroup group) : ObservableModel
{
    private ConversationGroup _group = group;
    private IReadOnlyList<Conversation> _conversations = [];
    private bool _isExpanded;

    public ConversationGroup Group { get => _group; set => Set(ref _group, value); }
    public IReadOnlyList<Conversation> Conversations => _conversations;
    public bool HasConversations => _conversations.Count > 0;
    public bool IsExpanded { get => _isExpanded; set => Set(ref _isExpanded, value); }
    internal Conversation? Draft { get; set; }

    internal void UpdateConversations(IReadOnlyList<Conversation> conversations)
    {
        if (_conversations.SequenceEqual(conversations))
            return;
        _conversations = conversations;
        Notify(nameof(Conversations));
        Notify(nameof(HasConversations));
    }
}

internal sealed partial class WorkspaceSession
{
    private Dictionary<Guid, Guid> _groupByConversation = [];
    private bool _canSaveConversationGroups = true;
    private string _conversationGroupError = "";

    public IReadOnlyList<ConversationGroupSection> ConversationGroups { get; private set; } = [];
    public string ConversationGroupError
    {
        get => _conversationGroupError;
        private set => Set(ref _conversationGroupError, value);
    }

    private string? GroupDraftTitle => FindDraftGroup(Current) is { } section ? $"新建对话 · {section.Group.Name}" : null;

    public void StartGroupChat(Guid groupId)
    {
        if (ConversationGroups.FirstOrDefault(item => item.Group.Id == groupId) is not { } section)
            return;
        section.IsExpanded = true;
        OpenConversation(section.Draft ??= new Conversation());
    }

    private ConversationGroupSection? FindDraftGroup(Conversation conversation) =>
        ConversationGroups.FirstOrDefault(section => ReferenceEquals(section.Draft, conversation));

    private void AssignGroupDraft(Conversation conversation)
    {
        if (FindDraftGroup(conversation) is not { } section)
            return;
        section.Draft = null;
        MoveConversationToGroup(conversation, section.Group.Id);
    }

    private void LoadConversationGroups()
    {
        try { SetConversationGroups(_store.LoadConversationGroups()); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or JsonException)
        {
            _canSaveConversationGroups = false;
            ConversationGroupError = "无法读取分组配置，请检查工作区后重启应用。";
        }
    }

    public Guid? GetConversationGroupId(Conversation conversation) =>
        _groupByConversation.TryGetValue(conversation.Id, out var groupId) ? groupId : null;

    public string? SaveConversationGroup(string name, Guid? groupId, Conversation? conversation)
    {
        name = name.Trim();
        if (!ConversationGroup.IsValidName(name))
            return $"请输入 1 至 {ConversationGroup.MaxNameLength} 个字符的分组名称。";
        if (ConversationGroups.Any(section => section.Group.Id != groupId &&
            string.Equals(section.Group.Name, name, StringComparison.OrdinalIgnoreCase)))
            return "已有同名分组，请输入其他名称。";
        if (conversation != null && !History.Contains(conversation))
            return "找不到要分组的会话。";

        var groups = ConversationGroups.Select(section => section.Group).ToList();
        if (groupId.HasValue)
        {
            var index = groups.FindIndex(group => group.Id == groupId.Value);
            if (index < 0)
                return "找不到此分组。";
            groups[index] = groups[index] with { Name = name };
        }
        else
        {
            groupId = Guid.NewGuid();
            groups.Insert(0, new ConversationGroup(groupId.Value, name, []));
        }

        var updated = conversation == null ? groups.ToArray() : AssignConversationGroup(groups, conversation.Id, groupId);
        return CommitConversationGroups(updated, conversation == null ? null : groupId);
    }

    public void MoveConversationToGroup(Conversation conversation, Guid? groupId)
    {
        if (!History.Contains(conversation) || (groupId.HasValue && ConversationGroups.All(section => section.Group.Id != groupId)))
        {
            ConversationGroupError = "找不到要移动的会话或分组。";
            return;
        }
        if (GetConversationGroupId(conversation) == groupId)
            return;

        var groups = ConversationGroups.Select(section => section.Group);
        ConversationGroupError = CommitConversationGroups(AssignConversationGroup(groups, conversation.Id, groupId), groupId) ?? "";
    }

    public void RemoveConversationGroup(Guid groupId)
    {
        var remaining = ConversationGroups.Select(section => section.Group).Where(group => group.Id != groupId).ToArray();
        if (remaining.Length != ConversationGroups.Count)
            ConversationGroupError = CommitConversationGroups(remaining) ?? "";
    }

    private static ConversationGroup[] AssignConversationGroup(IEnumerable<ConversationGroup> groups, Guid conversationId, Guid? groupId) =>
        groups.Select(group =>
        {
            var containsConversation = group.ConversationIds.Contains(conversationId);
            if (group.Id == groupId && !containsConversation)
                return group with { ConversationIds = [.. group.ConversationIds, conversationId] };
            if (group.Id != groupId && containsConversation)
                return group with { ConversationIds = group.ConversationIds.Where(id => id != conversationId).ToArray() };
            return group;
        }).ToArray();

    private string? CommitConversationGroups(IReadOnlyList<ConversationGroup> groups, Guid? expand = null)
    {
        if (!_canSaveConversationGroups)
            return "无法读取分组配置，请检查工作区后重启应用。";
        try { _store.SaveConversationGroups(groups); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return "无法保存分组，请检查磁盘空间和工作区权限。";
        }
        SetConversationGroups(groups);
        ExpandConversationGroup(expand);
        ConversationGroupError = "";
        return null;
    }

    private void SetConversationGroups(IReadOnlyList<ConversationGroup> groups)
    {
        var existing = ConversationGroups.ToDictionary(section => section.Group.Id);
        var sections = groups.Select(group =>
        {
            if (!existing.TryGetValue(group.Id, out var section))
                return new ConversationGroupSection(group);
            section.Group = group;
            return section;
        }).ToArray();
        _groupByConversation = groups.SelectMany(group => group.ConversationIds.Select(id => (ConversationId: id, GroupId: group.Id)))
            .ToDictionary(membership => membership.ConversationId, membership => membership.GroupId);
        RefreshGroupedConversations(sections);
        if (!ConversationGroups.SequenceEqual(sections))
        {
            ConversationGroups = sections;
            Notify(nameof(ConversationGroups));
        }
        NotifyVisibleHistory();
        Notify(nameof(PageTitle));
    }

    private void RefreshGroupedConversations(IReadOnlyList<ConversationGroupSection> sections)
    {
        if (sections.Count == 0)
            return;
        var grouped = History.Where(conversation => _groupByConversation.ContainsKey(conversation.Id))
            .OrderByDescending(conversation => conversation.IsPinned)
            .ToLookup(conversation => _groupByConversation[conversation.Id]);
        foreach (var section in sections)
            section.UpdateConversations(grouped[section.Group.Id].ToArray());
    }

    private void ExpandConversationGroup(Guid? groupId)
    {
        if (groupId.HasValue && ConversationGroups.FirstOrDefault(section => section.Group.Id == groupId.Value) is { } section)
            section.IsExpanded = true;
    }
}
