using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace LeysenaAI;

public partial class UsagePage : UserControl
{
    public UsagePage() => InitializeComponent();
    private UsageLedger Ledger => ((WorkspaceSession)DataContext).Usage;
    private void Previous_Click(object sender, RoutedEventArgs e) => Ledger.MoveMonth(-1);
    private void Next_Click(object sender, RoutedEventArgs e) => Ledger.MoveMonth(1);
    private void Current_Click(object sender, RoutedEventArgs e) => Ledger.MoveMonth(0);
    private void Budget_Click(object sender, RoutedEventArgs e) => Ledger.SaveBudget();
    private void ToolSettings_Click(object sender, RoutedEventArgs e) => ((WorkspaceSession)DataContext).OpenToolSettings();

    private void Amount_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        e.Handled = true;
        Ledger.SaveBudget();
    }

    private void Platform_Click(object sender, RoutedEventArgs e)
    {
        if (!OpenAiPlatform.TryOpen(((Button)sender).Tag as string))
            Ledger.Warning = "无法打开默认浏览器。";
    }
}
