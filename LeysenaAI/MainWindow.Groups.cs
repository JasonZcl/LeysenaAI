using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class MainWindow
{
    private void NewConversationGroup_Click(object sender, RoutedEventArgs e) =>
        OpenConversationGroupName(NewConversationGroupButton);

    private void NewChatInGroup_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not MenuItem { DataContext: ConversationGroupSection section } item)
            return;
        if (ItemsControl.ItemsControlFromItemContainer(item) is ContextMenu menu)
            menu.IsOpen = false;
        _workspace.StartGroupChat(section.Group.Id);
        FocusDraft(atEnd: true);
    }

    private void ToggleConversationGroup_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ConversationGroupSection section })
            section.IsExpanded = !section.IsExpanded;
    }

    private void RenameConversationGroup_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not MenuItem { DataContext: ConversationGroupSection section } item ||
            ItemsControl.ItemsControlFromItemContainer(item) is not ContextMenu { PlacementTarget: { } anchor } menu)
            return;
        menu.IsOpen = false;
        OpenConversationGroupName(anchor, section.Group);
    }

    private void RemoveConversationGroup_Click(object sender, RoutedEventArgs e)
    {
        if (sender is MenuItem { DataContext: ConversationGroupSection section } item)
        {
            if (ItemsControl.ItemsControlFromItemContainer(item) is ContextMenu menu)
                menu.IsOpen = false;
            _workspace.RemoveConversationGroup(section.Group.Id);
        }
    }

    private void ConversationGroupMenu_Opened(object sender, RoutedEventArgs e)
    {
        if (sender is not MenuItem { DataContext: Conversation conversation } menu)
            return;

        var currentGroup = _workspace.GetConversationGroupId(conversation);
        menu.Items.Clear();
        AddDestination("不分组", null);
        foreach (var section in _workspace.ConversationGroups)
            AddDestination(section.Group.Name, section.Group.Id);

        menu.Items.Add(new Separator());
        var create = new MenuItem { Header = "新建分组…" };
        var context = ItemsControl.ItemsControlFromItemContainer(menu) as ContextMenu;
        create.Click += (_, _) =>
        {
            var anchor = context?.PlacementTarget ?? NewConversationGroupButton;
            if (context != null)
                context.IsOpen = false;
            OpenConversationGroupName(anchor, conversation: conversation);
        };
        menu.Items.Add(create);

        void AddDestination(string name, Guid? groupId)
        {
            var selected = groupId == currentGroup;
            var destination = new MenuItem
            {
                Header = name.Replace("_", "__", StringComparison.Ordinal),
                IsCheckable = true,
                IsChecked = selected,
                IsEnabled = !selected
            };
            AutomationProperties.SetName(destination, name);
            destination.Click += (_, _) => _workspace.MoveConversationToGroup(conversation, groupId);
            menu.Items.Add(destination);
        }
    }

    private void OpenConversationGroupName(UIElement anchor, ConversationGroup? group = null, Conversation? conversation = null) =>
        OpenSidebarNameEditor(anchor, group == null ? "新建分组" : "重命名分组", group?.Name ?? "",
            group == null ? "创建" : "保存", ConversationGroup.MaxNameLength, name =>
                _workspace.SaveConversationGroup(name, group?.Id, conversation));
}
