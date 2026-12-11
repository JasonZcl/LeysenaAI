using System.Windows;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class SchedulePage : UserControl
{
    public SchedulePage() => InitializeComponent();

    private void New_Click(object sender, RoutedEventArgs e) => ShowEditor();

    private void Edit_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ScheduledJob job })
            ShowEditor(job);
    }

    private void ShowEditor(ScheduledJob? job = null)
    {
        if (DataContext is WorkspaceSession workspace)
            new ScheduleEditorWindow(workspace, job) { Owner = Window.GetWindow(this) }.ShowDialog();
    }

    private async void Run_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession { IsIdle: true } workspace && sender is Button { DataContext: ScheduledJob job })
            await workspace.Automation.RunNowAsync(job);
    }

    private void Toggle_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession workspace && sender is Button { DataContext: ScheduledJob job })
            workspace.Automation.Toggle(job);
    }

    private void Remove_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession workspace && sender is Button { DataContext: ScheduledJob job } &&
            MessageBox.Show(Window.GetWindow(this), $"移除「{job.Name}」的执行计划？", "移除计划",
                MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes)
            workspace.Automation.Remove(job);
    }

    private void OpenRun_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ScheduledRun { CanOpen: true } run } &&
            Window.GetWindow(this) is MainWindow window)
            window.OpenScheduledRun(run);
    }
}
