using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using Microsoft.Win32;

namespace LeysenaAI;

public partial class LibraryPage : System.Windows.Controls.UserControl
{
    public LibraryPage() => InitializeComponent();

    private void Document_Changed(object sender, SelectionChangedEventArgs e)
    {
        PreviewScroll?.ScrollToTop();
        if (RenamePanel != null)
            RenamePanel.Visibility = Visibility.Collapsed;
    }

    private void Rename_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is not WorkspaceSession { Library.Selected: { } document })
            return;
        RenameBox.Text = Path.GetFileNameWithoutExtension(document.Name);
        RenamePanel.Visibility = Visibility.Visible;
        RenameBox.Focus();
        RenameBox.SelectAll();
    }

    private void CancelRename_Click(object sender, RoutedEventArgs e) => RenamePanel.Visibility = Visibility.Collapsed;

    private void SaveName_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession { Library.Selected: { } document } workspace &&
            workspace.Library.Rename(document, RenameBox.Text))
            RenamePanel.Visibility = Visibility.Collapsed;
    }

    private void RenameBox_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
            SaveName_Click(sender, e);
        else if (e.Key == Key.Escape)
            CancelRename_Click(sender, e);
        else
            return;
        e.Handled = true;
    }

    private async void Import_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is not WorkspaceSession workspace)
            return;

        var picker = new OpenFileDialog
        {
            Title = "导入到资料库",
            Filter = TextAttachments.FileFilter,
            Multiselect = true,
            CheckFileExists = true
        };
        if (picker.ShowDialog(Window.GetWindow(this)) == true)
            await workspace.Library.ImportAsync(picker.FileNames);
    }

    private void Reference_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession workspace && workspace.Library.Selected is { } document)
            workspace.ReferenceLibraryDocuments([document]);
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
