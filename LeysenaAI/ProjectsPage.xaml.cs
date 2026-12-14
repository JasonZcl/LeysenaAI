using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;

namespace LeysenaAI;

public partial class ProjectsPage : UserControl
{
    public ProjectsPage() => InitializeComponent();

    private void NewProject_Click(object sender, RoutedEventArgs e)
    {
        if (Window.GetWindow(this) is MainWindow window)
            window.ShowNewProjectEditor();
    }

    private void AllProjects_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession workspace)
            workspace.OpenProjects();
    }

    private void OpenProject_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession workspace && sender is Button { DataContext: WorkspaceProject project })
            workspace.OpenProject(project);
    }

    private void Settings_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is not WorkspaceSession { ActiveProject: { } project } workspace)
            return;
        var editor = new ProjectEditorWindow(workspace, project) { Owner = Window.GetWindow(this) };
        if (editor.ShowDialog() == true && editor.Removed)
            workspace.OpenProjects();
    }

    private void NewChat_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession { ActiveProject: { } project } && Window.GetWindow(this) is MainWindow window)
            window.StartChatInProject(project);
    }

    private void OpenCode_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession { ActiveProject: { } project } && Window.GetWindow(this) is MainWindow window)
            window.StartChatInProject(project, openCode: true);
    }

    private void OpenChat_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: Conversation chat } && Window.GetWindow(this) is MainWindow window)
            window.OpenProjectConversation(chat);
    }

    private async void Import_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is not WorkspaceSession { ActiveProject: { } project } workspace)
            return;
        var picker = new OpenFileDialog
        {
            Title = "导入项目资料",
            Filter = TextAttachments.FileFilter,
            CheckFileExists = true,
            Multiselect = true
        };
        if (picker.ShowDialog(Window.GetWindow(this)) != true)
            return;

        var documents = await workspace.Library.ImportAsync(picker.FileNames);
        if (documents.Count == 0)
            workspace.Notice = workspace.Library.Notice;
        else if (workspace.AddProjectSources(project, documents))
            workspace.Notice = workspace.Library.Notice + " 已将可用资料加入项目。";
    }

    private void UseLibrarySource_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession { ActiveProject: { } project } workspace &&
            LibraryBox.SelectedItem is LibraryDocument document)
            workspace.AddProjectSources(project, [document]);
    }

    private void RemoveSource_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession { ActiveProject: { } project } workspace &&
            sender is Button { DataContext: LibraryDocument document })
            workspace.RemoveProjectSource(project, document);
    }

    private void PreviewSource_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is WorkspaceSession workspace && sender is Button { DataContext: LibraryDocument document })
        {
            workspace.Library.Query = "";
            workspace.Library.Selected = document;
            workspace.OpenLibrary();
        }
    }
}
