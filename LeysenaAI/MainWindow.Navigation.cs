using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;

namespace LeysenaAI;

public partial class MainWindow
{
    private const double SidebarWidth = 228;
    private Conversation? _conversationBeingRenamed;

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

    private void ConversationMenu_Click(object sender, RoutedEventArgs e)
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
        _conversationBeingRenamed = conversation;
        RenameConversationPopup.PlacementTarget = anchor;
        ConversationNameBox.Text = conversation.Title;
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
        if (_conversationBeingRenamed is not { } conversation)
            return;
        if (string.IsNullOrWhiteSpace(ConversationNameBox.Text))
        {
            ConversationNameError.Text = "请输入会话名称。";
            return;
        }
        if (_workspace.RenameConversation(conversation, ConversationNameBox.Text))
            RenameConversationPopup.IsOpen = false;
        else
            ConversationNameError.Text = "无法保存名称，请检查名称或工作区权限。";
    }

    private void CancelConversationRename_Click(object sender, RoutedEventArgs e) => RenameConversationPopup.IsOpen = false;

    private void RenameConversationPopup_Closed(object? sender, EventArgs e)
    {
        _conversationBeingRenamed = null;
        RenameConversationPopup.PlacementTarget = null;
    }

    private void JumpToLatest_Click(object sender, RoutedEventArgs e) => ConversationScroll.ScrollToEnd();

    private void RefreshChatAssets()
    {
        var assets = _workspace.IsWorkbench
            ? _workspace.Current.Messages.Where(message => message.Artifact != null).Reverse().ToArray()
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
        if (sender is Button { DataContext: ChatMessage message })
            ScrollToMessage(message);
    }
}
