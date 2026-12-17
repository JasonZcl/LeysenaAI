using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;

namespace LeysenaAI;

public partial class MainWindow
{
    private const double SidebarWidth = 228;
    private Func<string, string?>? _saveSidebarName;

    private void Sidebar_Click(object sender, RoutedEventArgs e) => SetSidebarCollapsed(SidebarPanel.IsVisible);

    private void SetSidebarCollapsed(bool collapsed)
    {
        SidebarColumn.Width = new GridLength(collapsed ? 0 : SidebarWidth);
        SidebarPanel.Visibility = collapsed ? Visibility.Collapsed : Visibility.Visible;
        CompactNewChat.Visibility = collapsed ? Visibility.Visible : Visibility.Collapsed;
        SidebarToggle.ToolTip = collapsed ? "展开侧栏 · Ctrl+B" : "收起侧栏 · Ctrl+B";
    }

    private void FocusConversationSearch()
    {
        SetSidebarCollapsed(false);
        HistorySearchBox.Focus();
        HistorySearchBox.SelectAll();
    }

    private void ClearHistorySearch_Click(object sender, RoutedEventArgs e)
    {
        _workspace.HistoryQuery = "";
        HistorySearchBox.Focus();
    }

    private void RevealSidebarSelection()
    {
        // Wait for any newly expanded folder to create its conversation rows.
        Dispatcher.BeginInvoke(DispatcherPriority.Loaded, () =>
        {
            if (!SidebarPanel.IsVisible || _workspace.IsSearchingHistory) return;
            var current = _workspace.Current;
            if (_workspace.SidebarProjects.FirstOrDefault(s => s.IsActive) is { } project)
                RevealFolder(SidebarProjectList, project, "ProjectConversationList");
            else if (_workspace.IsWorkbench)
            {
                var groupId = _workspace.GetConversationGroupId(current);
                if (_workspace.ConversationGroups.FirstOrDefault(g => g.Group.Id == groupId) is { } group)
                    RevealFolder(SidebarConversationGroupList, group, "GroupConversationList");
                else if (SidebarHistoryList.ItemContainerGenerator.ContainerFromItem(current) is FrameworkElement row)
                    row.BringIntoView();
            }

            void RevealFolder(ItemsControl list, SidebarSection section, string rowsName)
            {
                if (list.ItemContainerGenerator.ContainerFromItem(section) is not ContentPresenter presenter ||
                    presenter.ContentTemplate != list.ItemTemplate) return;
                presenter.ApplyTemplate();
                if (_workspace.IsWorkbench && section.IsExpanded &&
                    list.ItemTemplate.FindName(rowsName, presenter) is ItemsControl rows &&
                    rows.ItemContainerGenerator.ContainerFromItem(current) is FrameworkElement row)
                    row.BringIntoView();
                else
                    presenter.BringIntoView(new Rect(0, 0, presenter.ActualWidth, 33));
            }
        });
    }

    private void SidebarMenu_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { ContextMenu: { } menu } button)
        {
            menu.PlacementTarget = button;
            menu.IsOpen = true;
        }
    }

    private void RenameConversation_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not MenuItem { DataContext: Conversation conversation } item ||
            ItemsControl.ItemsControlFromItemContainer(item) is not ContextMenu { PlacementTarget: { } anchor } menu)
            return;

        menu.IsOpen = false;
        OpenSidebarNameEditor(anchor, "重命名会话", conversation.Title, "保存", 100, name =>
        {
            if (name.Length == 0)
                return "请输入会话名称。";
            return _workspace.RenameConversation(conversation, name) ? null : "无法保存名称，请检查名称或工作区权限。";
        });
    }

    private void OpenSidebarNameEditor(UIElement anchor, string heading, string name, string action, int maxLength,
        Func<string, string?> save)
    {
        _saveSidebarName = save;
        RenameConversationPopup.PlacementTarget = anchor;
        ConversationNameHeading.Text = heading;
        ConversationNameBox.MaxLength = maxLength;
        ConversationNameBox.Text = name;
        ConversationNameSave.Content = action;
        ConversationNameError.Text = "";
        RenameConversationPopup.IsOpen = true;
        Dispatcher.BeginInvoke(() =>
        {
            if (RenameConversationPopup.IsOpen)
            {
                ConversationNameBox.Focus();
                ConversationNameBox.SelectAll();
            }
        }, DispatcherPriority.Input);
    }

    private void PinConversation_Click(object sender, RoutedEventArgs e)
    {
        if (sender is MenuItem { DataContext: Conversation conversation })
            _workspace.ToggleConversationPin(conversation);
    }

    private void ConversationName_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
            SaveConversationName();
        else if (e.Key == Key.Escape)
            RenameConversationPopup.IsOpen = false;
        else
            return;
        e.Handled = true;
    }

    private void SaveConversationRename_Click(object sender, RoutedEventArgs e) => SaveConversationName();

    private void SaveConversationName()
    {
        if (_saveSidebarName is not { } save)
            return;
        if (save(ConversationNameBox.Text.Trim()) is { } issue)
            ConversationNameError.Text = issue;
        else
            RenameConversationPopup.IsOpen = false;
    }

    private void CancelConversationRename_Click(object sender, RoutedEventArgs e) => RenameConversationPopup.IsOpen = false;

    private void RenameConversationPopup_Closed(object? sender, EventArgs e)
    {
        _saveSidebarName = null;
        RenameConversationPopup.PlacementTarget = null;
    }

    private void JumpToLatest_Click(object sender, RoutedEventArgs e) => ConversationScroll.ScrollToEnd();

    private void RefreshChatAssets()
    {
        var assets = _workspace.IsWorkbench
            ? _workspace.BrowseArtifacts(_workspace.Current).Where(item => !item.Info.Removed).ToArray()
            : [];
        ChatAssetsList.ItemsSource = assets;
        ChatAssetsButton.Visibility = assets.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (assets.Length == 0)
            ChatAssetsPanel.Visibility = Visibility.Collapsed;
    }

    private void ChatAssets_Click(object sender, RoutedEventArgs e)
    {
        if (ChatAssetsPanel.IsVisible)
        {
            ChatAssetsPanel.Visibility = Visibility.Collapsed;
            return;
        }
        CloseChatRuns();
        SetCodePanelVisibility(false);
        ChatAssetsPanel.Visibility = Visibility.Visible;
    }

    private void CloseChatAssets_Click(object sender, RoutedEventArgs e) => ChatAssetsPanel.Visibility = Visibility.Collapsed;

    private void ChatAssetJump_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ArtifactItem item })
            ScrollToMessage(item.Entry.Reply);
    }

    private void ChatAssetOpen_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ArtifactItem item }) _workspace.OpenArtifact(item.Id);
    }

    private void Bookmark_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: ChatMessage message }) return;
        try { _workspace.ToggleReplyBookmark(message); }
        catch (Exception error) when (ArtifactErrors.Expected(error)) { _workspace.Notice = ArtifactErrors.Describe(error); }
    }
}
