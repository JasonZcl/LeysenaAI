using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;

namespace LeysenaAI;

public partial class LibraryPage : System.Windows.Controls.UserControl
{
    public LibraryPage() => InitializeComponent();

    private void Document_Changed(object sender, SelectionChangedEventArgs e) => PreviewScroll?.ScrollToTop();

    private async void Import_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is not WorkspaceSession workspace)
            return;

        var picker = new OpenFileDialog
        {
            Title = "导入到资料库",
            Filter = "文本资料 (*.txt;*.md;*.csv)|*.txt;*.md;*.csv",
            Multiselect = true,
            CheckFileExists = true
        };
        if (picker.ShowDialog(Window.GetWindow(this)) == true)
            await workspace.Library.ImportAsync(picker.FileNames);
    }

    private void Reference_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession workspace && workspace.Library.Selected is { } document)
            workspace.ReferenceLibraryDocument(document);
    }

    private void Remove_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is not WorkspaceSession workspace || workspace.Library.Selected is not { } document)
            return;

        var usage = workspace.Automation.Jobs.Count(job => job.DocumentIds.Contains(document.Id));
        var details = usage > 0 ? $"\n有 {usage} 条定时计划引用此资料，移除后可到计划中更换资料。" : "";
        if (MessageBox.Show(Window.GetWindow(this), $"从资料库移除「{document.Name}」？{details}", "移除资料",
                MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes)
            workspace.Library.Remove(document);
    }
}
