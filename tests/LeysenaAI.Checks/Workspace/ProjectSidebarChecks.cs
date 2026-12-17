using System.IO;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using LeysenaAI;

internal static partial class Checks
{
    private static async Task ProjectSidebarChecks(string root, ModelSettings localModel)
    {
        var folder = Path.Combine(root, "project-sidebar");
        var product = new WorkspaceProject { Name = "LeysenaAI" };
        var research = new WorkspaceProject { Name = "产品调研" };
        var groupId = Guid.NewGuid();
        var now = DateTimeOffset.Now;
        Conversation Chat(string title, Guid? project, int daysAgo, bool pinned = false) => new()
        {
            Title = title, ProjectId = project, UpdatedAt = now.AddDays(-daysAgo), IsPinned = pinned,
            Messages =
            [
                new ChatMessage { IsUser = true, Text = "帮我整理一下本次内测的重点。" },
                new ChatMessage { Text = "本次内测重点关注三个场景。\n\n- 在项目里继续上次讨论\n- 从搜索结果定位历史会话\n- 切换项目时保留各自的草稿" }
            ]
        };
        var recent = Chat("内测反馈汇总", product.Id, 0);
        var pinned = Chat("下一版发布计划", product.Id, 3, true);
        var survey = Chat("用户访谈提纲", research.Id, 1);
        var standalone = Chat("周末出行安排", null, 2);
        using (var store = new WorkspaceStore(folder))
        {
            store.SaveAppearance(Appearance.Standard);
            store.SaveProjects([product, research]);
            store.SaveConversationGroups([new ConversationGroup(groupId, "本周重点", [pinned.Id])]);
            foreach (var chat in new[] { recent, pinned, survey, standalone }) store.Save(chat);
        }

        static IEnumerable<DependencyObject> Children(DependencyObject parent)
        {
            for (var index = 0; index < VisualTreeHelper.GetChildrenCount(parent); index++)
            {
                var child = VisualTreeHelper.GetChild(parent, index);
                yield return child;
                foreach (var nested in Children(child)) yield return nested;
            }
        }
        static void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        var window = Open(folder);
        try
        {
            var session = (WorkspaceSession)window.DataContext;
            var first = session.SidebarProjects.Single(s => s.Project.Id == product.Id);
            var second = session.SidebarProjects.Single(s => s.Project.Id == research.Id);
            var latest = session.History.Single(c => c.Id == recent.Id);
            var plan = session.History.Single(c => c.Id == pinned.Id);
            var other = session.History.Single(c => c.Id == survey.Id);
            var personal = session.History.Single(c => c.Id == standalone.Id);
            bool OnlyPersonal() => session.VisibleHistory.SequenceEqual([personal]);
            Verify(first.IsExpanded && first.Conversations.SequenceEqual([plan, latest]) &&
                second.Conversations.SequenceEqual([other]) && OnlyPersonal(),
                "the most recent project opens with pinned chats first and independent history stays separate");
            Verify(session.ConversationGroups.Single().Conversations.SequenceEqual([plan]) &&
                session.GetConversationGroupId(plan) == groupId, "an explicit group remains a second entry to the same project chat");

            var list = window.SidebarProjectList;
            Button[] Buttons()
            {
                window.UpdateLayout();
                var row = list.ItemContainerGenerator.ContainerFromItem(first) ?? throw new InvalidOperationException("missing project row");
                return Children(row).OfType<Button>().Where(b => b.IsVisible).ToArray();
            }
            Button Action(string name) => Buttons().Single(button => AutomationProperties.GetName(button) == name);
            Click(Action("展开或折叠项目"));
            Verify(!first.IsExpanded && !session.HasActiveProject && OnlyPersonal(), "collapsing a folder never navigates away");
            Click(Action(product.Name));
            Verify(session.ShowProjects && first.IsActive && first.IsExpanded &&
                session.ProjectChats.SequenceEqual(first.Conversations) && OnlyPersonal(),
                "project name opens its overview with the same chats as the sidebar");
            await Dispatcher.Yield(DispatcherPriority.Loaded);
            Click(Action(latest.Title));
            Verify(session.Current == latest && first.IsActive && latest.IsSelected && OnlyPersonal(),
                "nested chat opens in its own project without replacing ungrouped history");
            await Task.Delay(80);
            Capture((FrameworkElement)window.Content, Path.Combine(root, "project-sidebar.png"));
            window.AppearanceButton.ContextMenu.Items.OfType<MenuItem>().Single(i => i.Tag is Appearance.Dark)
                .RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
            await Task.Delay(80);
            Capture((FrameworkElement)window.Content, Path.Combine(root, "project-sidebar-dark.png"));

            var more = Action("项目操作");
            Click(more);
            var menu = more.ContextMenu;
            menu.UpdateLayout();
            Verify(menu.IsOpen && menu.PlacementTarget == more, "project actions open on the selected row");
            menu.Items.OfType<MenuItem>().Single(i => Equals(i.Header, "新建对话"))
                .RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
            menu.IsOpen = false;
            Verify(session.Current.ProjectId == product.Id && session.Current.Messages.Count == 0 &&
                first.Conversations.Count == 2 && OnlyPersonal(), "project menu opens a draft without adding an empty history item");
            session.Current.Draft = "继续上次讨论";
            session.OpenConversation(other);
            Verify(second.IsExpanded && second.IsActive && !first.IsActive, "opening an existing chat reveals its parent project");
            session.StartProjectChat(product);
            Verify(session.Current.Draft == "继续上次讨论", "project drafts survive navigation");
            session.OpenConversation(latest);
            session.HistoryQuery = product.Name;
            await Task.Delay(70);
            Verify(!list.IsVisible && !window.SidebarConversationGroups.IsVisible &&
                session.VisibleHistory.SequenceEqual([plan, latest]), "project name search shows flat, deduplicated results");
            Capture((FrameworkElement)window.Content, Path.Combine(root, "project-search.png"));
            session.HistoryQuery = "访谈提纲";
            Verify(session.VisibleHistory.SequenceEqual([other]), "title search crosses project boundaries");
            second.IsExpanded = false;
            window.UpdateLayout();
            Click(Children(window.SidebarHistoryList).OfType<Button>().Single(b => AutomationProperties.GetName(b) == other.Title));
            await Dispatcher.Yield(DispatcherPriority.Loaded);
            Verify(!session.IsSearchingHistory && session.Current == other && list.IsVisible && second.IsExpanded &&
                second.IsActive && OnlyPersonal(), "choosing a search result restores the tree and reveals its project");
            session.OpenConversation(latest);
            session.HistoryQuery = "本周重点";
            Verify(session.VisibleHistory.SequenceEqual([plan]), "manually grouped project chats are searchable by group");
            session.HistoryQuery = "";
            session.ToggleConversationPin(plan);
            Verify(first.Conversations.SequenceEqual([latest, plan]), "unpinning restores recent-first order");
            session.ToggleConversationPin(plan);
            Verify(session.RenameConversation(latest, "内测行动清单") && first.Conversations.Last().Title == "内测行动清单",
                "renaming a conversation updates its project row");
            Verify(session.SaveProject(product with { Name = "研发工作台" }) && first.Project.Name == "研发工作台" &&
                first.IsExpanded && latest.SidebarLocation.Contains(first.Project.Name), "project rename keeps its section and updates search location");
            second.IsExpanded = false;
            Verify(session.MoveConversation(latest, research.Id) && second.IsExpanded && second.IsActive &&
                first.Conversations.SequenceEqual([plan]) && second.Conversations.SequenceEqual([latest, other]) && OnlyPersonal(),
                "move changes the active folder and its contents without duplicating the chat");
            Verify(session.MoveConversation(other, null) && session.VisibleHistory.SequenceEqual([other, personal]),
                "moving a chat out of a project restores it to independent history");
            var temporary = new WorkspaceProject { Name = "短期项目" };
            Verify(session.SaveProject(temporary) && !session.SidebarProjects.Single(s => s.Project.Id == temporary.Id).HasConversations &&
                session.MoveConversation(other, temporary.Id) && OnlyPersonal() && session.RemoveProject(temporary) &&
                session.VisibleHistory.Contains(other) && session.SidebarProjects.Count == 2,
                "deleting a project leaves its ungrouped chats reachable");
            first.IsExpanded = false;
            second.IsExpanded = true;
        }
        finally { window.Close(); }

        var reopened = Open(folder);
        try
        {
            var session = (WorkspaceSession)reopened.DataContext;
            var first = session.SidebarProjects.Single(s => s.Project.Id == product.Id);
            var second = session.SidebarProjects.Single(s => s.Project.Id == research.Id);
            Verify(!first.IsExpanded && second.IsExpanded && first.Project.Name == "研发工作台" &&
                first.Conversations.Single().Id == pinned.Id && second.Conversations.Single().Id == recent.Id &&
                session.ConversationGroups.Single().Conversations.Single() == first.Conversations.Single() &&
                session.VisibleHistory.Select(c => c.Id).ToHashSet().SetEquals([survey.Id, standalone.Id]),
                "restart restores the folder state, project membership, personal group and independent conversations");
        }
        finally { reopened.Close(); }

        using (var store = new WorkspaceStore(folder))
        {
            for (var index = 1; index <= 12; index++)
                store.Save(Chat($"第 {index} 版交互稿", product.Id, 10 + index));
        }
        var longList = Open(folder);
        try
        {
            var session = (WorkspaceSession)longList.DataContext;
            var section = session.SidebarProjects.Single(s => s.Project.Id == product.Id);
            session.OpenProject(section.Project);
            await Dispatcher.Yield(DispatcherPriority.Loaded);
            Verify(section.SidebarChats.Count == 6 && section.SidebarChats[0].IsPinned &&
                session.ProjectChats.Count == 13, "sidebar preview keeps pins and five recent chats, with all chats on the project page");
            Button More()
            {
                longList.UpdateLayout();
                return Children(longList.SidebarProjectList).OfType<Button>().Single(button =>
                    button.DataContext == section && AutomationProperties.GetName(button) == section.MoreLabel);
            }
            Click(More());
            Verify(section.SidebarChats.Count == 13, "show all expands in place");
            Click(More());
            var oldest = section.Conversations.Last();
            section.IsExpanded = false;
            session.HistoryQuery = oldest.Title;
            longList.UpdateLayout();
            Click(Children(longList.SidebarHistoryList).OfType<Button>().Single(b => AutomationProperties.GetName(b) == oldest.Title));
            await Task.Delay(90);
            Verify(section.IsExpanded && section.SidebarChats.Count == 7 && section.SidebarChats.Last() == oldest &&
                session.Current == oldest && !session.IsSearchingHistory, "a past result remains visible in the compact sidebar");
            var target = Children(longList.SidebarProjectList).OfType<Button>().Single(button =>
                button.DataContext == oldest && AutomationProperties.GetName(button) == oldest.Title);
            var scroller = longList.SidebarConversationsScroll;
            var top = target.TranslatePoint(new Point(), scroller).Y;
            Verify(top >= -1 && top + target.ActualHeight <= scroller.ActualHeight + 1,
                "the opened search result is actually scrolled into view");
            Capture((FrameworkElement)longList.Content, Path.Combine(root, "project-sidebar-long.png"));
            var empty = new WorkspaceProject { Name = "新项目" };
            Verify(session.SaveProject(empty), "create empty project");
            session.OpenProject(empty);
            longList.UpdateLayout();
            var parent = session.SidebarProjects.Single(s => s.Project.Id == empty.Id);
            Click(Children(longList.SidebarProjectList).OfType<Button>().Single(b =>
                b.DataContext == parent && b.IsVisible && AutomationProperties.GetName(b) == "新建项目对话"));
            session.SaveModel(localModel, true);
            var draft = session.Current;
            draft.Draft = "整理项目计划";
            await session.SendAsync();
            Verify(draft.ProjectId == empty.Id && draft.Messages.Last().State == ReplyState.Complete &&
                parent.SidebarChats.Single() == draft && session.ProjectChats.Single() == draft && !session.VisibleHistory.Contains(draft),
                "sending a first message through the loopback provider automatically places it in the selected project");
        }
        finally { longList.Close(); }
        using (var store = new WorkspaceStore(folder))
        {
            var projectId = store.LoadProjects().Single(p => p.Name == "新项目").Id;
            Verify(store.LoadHistory([]).Single(c => c.ProjectId == projectId).Messages.Last().Text == "ok",
                "a real send persists the new project association");
        }
        Console.WriteLine("Verified project sidebar navigation, chat actions, search, grouping and persistence.");
    }
}
