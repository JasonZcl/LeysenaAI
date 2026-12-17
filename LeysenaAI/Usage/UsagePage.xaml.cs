using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace LeysenaAI;

public partial class UsagePage : UserControl
{
    public UsagePage()
    {
        InitializeComponent();
        IsVisibleChanged += (_, _) =>
        {
            if (DataContext is WorkspaceSession session) session.Usage.SetVisible(IsVisible);
            if (IsVisible) UsageScroll.ScrollToTop();
            else _readingRate?.Cancel();
        };
    }

    private UsageLedger Ledger => ((WorkspaceSession)DataContext).Usage;
    private CancellationTokenSource? _readingRate;
    private void ClearFilter_Click(object sender, RoutedEventArgs e) => Ledger.SelectScope(null);
    private void Scope_Click(object sender, RoutedEventArgs e)
    {
        Ledger.SelectScope(((Button)sender).Tag as string);
        UsageScroll.ScrollToTop();
    }
    private void Dollar_Click(object sender, RoutedEventArgs e) => Ledger.SetCurrency(false);
    private void Yuan_Click(object sender, RoutedEventArgs e) => Ledger.SetCurrency(true);
    private void Rate_Click(object sender, RoutedEventArgs e) =>
        RatePanel.Visibility = RatePanel.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible;
    private void SaveRate_Click(object sender, RoutedEventArgs e) => Ledger.SaveRate();
    private void Rate_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        e.Handled = true;
        Ledger.SaveRate();
    }
    private async void UpdateRate_Click(object sender, RoutedEventArgs e)
    {
        if (_readingRate != null) return;
        using var request = _readingRate = new CancellationTokenSource();
        try { await Ledger.UpdateRateAsync(request.Token); }
        finally { _readingRate = null; }
    }

    private void Dashboard_Click(object sender, RoutedEventArgs e)
    {
        if (!ProviderDashboard.TryOpen(Ledger.Dashboard)) Ledger.Warning = "无法打开服务商控制台，请检查默认浏览器。";
    }
    private void Previous_Click(object sender, RoutedEventArgs e) => Ledger.MoveMonth(-1);
    private void Next_Click(object sender, RoutedEventArgs e) => Ledger.MoveMonth(1);
    private void Current_Click(object sender, RoutedEventArgs e) => Ledger.MoveMonth(0);
    private void Budget_Click(object sender, RoutedEventArgs e) => Ledger.SaveBudget();
    private void ToolSettings_Click(object sender, RoutedEventArgs e)
    {
        var session = (WorkspaceSession)DataContext;
        var connection = session.ConfiguredModels.FirstOrDefault(c => UsageLedger.ConnectionKey(c.Id) == Ledger.Scope);
        session.OpenToolSettings();
        if (connection != null && Window.GetWindow(this) is MainWindow main) main.SharedTools.ShowPrice(connection.Id);
    }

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
