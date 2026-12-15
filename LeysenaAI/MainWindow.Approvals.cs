using System.Windows;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class MainWindow
{
    private void OperationApprovalMenu_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { ContextMenu: { } menu } button)
            return;
        CloseComposerMenu(dismiss: true);
        ModelPickerPopup.IsOpen = false;
        foreach (var item in menu.Items.OfType<MenuItem>())
            item.IsChecked = item.Tag is OperationApprovalMode mode && mode == _workspace.ApprovalMode;
        menu.PlacementTarget = button;
        menu.IsOpen = true;
    }

    private void SetApprovalMode_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not MenuItem { Tag: OperationApprovalMode mode })
            return;
        ApprovalModeButton.ContextMenu.IsOpen = false;
        _workspace.SetApprovalMode(mode);
        FocusDraft();
    }

    private void AllowOperation_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: OperationApproval approval })
            approval.Decide(allow: true);
    }

    private void DeclineOperation_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: OperationApproval approval })
            approval.Decide(allow: false);
    }

    private void ChatApprovalDiff_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatMessage { IsAwaitingApproval: true, CodeResult: { } result } })
            CodePanel.OpenReview(result, readOnly: true);
    }
}
