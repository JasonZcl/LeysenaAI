using System.Windows;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class MainWindow
{
    private void Projects_Click(object sender, RoutedEventArgs e) => _workspace.OpenProjects();
    private void NewProject_Click(object sender, RoutedEventArgs e) => ShowNewProjectEditor();

    internal void ShowNewProjectEditor()
    {
        var editor = new ProjectEditorWindow(_workspace) { Owner = this };
        if (editor.ShowDialog() == true && editor.SavedProject is { } project)
            _workspace.OpenProject(project);
    }

    private WorkspaceProject? SidebarProjectFrom(object sender)
    {
        if (sender is not FrameworkElement { DataContext: ProjectSidebarSection section }) return null;
        if (sender is MenuItem item && ItemsControl.ItemsControlFromItemContainer(item) is ContextMenu menu)
            menu.IsOpen = false;
        return _workspace.FindProject(section.Project.Id);
    }

    private void ToggleProject_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ProjectSidebarSection section })
            section.IsExpanded = !section.IsExpanded;
    }

    private void ToggleAllProjectChats_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ProjectSidebarSection section })
            section.ToggleAll();
    }

    private void OpenProject_Click(object sender, RoutedEventArgs e)
    {
        if (SidebarProjectFrom(sender) is { } project)
            _workspace.OpenProject(project);
    }

    private void NewProjectChat_Click(object sender, RoutedEventArgs e)
    {
        if (SidebarProjectFrom(sender) is { } project)
            StartChatInProject(project);
    }

    private void SidebarProjectSettings_Click(object sender, RoutedEventArgs e)
    {
        if (SidebarProjectFrom(sender) is { } project)
            ShowProjectSettings(project);
    }

    internal void ShowProjectSettings(WorkspaceProject project)
    {
        var viewingDetails = _workspace.ShowProjects && _workspace.ActiveProject?.Id == project.Id;
        var editor = new ProjectEditorWindow(_workspace, project) { Owner = this };
        if (editor.ShowDialog() != true) return;
        if (editor.Removed || !string.Equals(editor.SavedProject?.CodeFolder, project.CodeFolder, StringComparison.OrdinalIgnoreCase))
        {
            foreach (var chat in _workspace.History.Append(_workspace.Current).Distinct().Where(c => c.ProjectId == project.Id))
                ResetConversationCode(chat);
        }
        if (editor.Removed && viewingDetails)
            _workspace.OpenProjects();
    }

    private void ResetConversationCode(Conversation conversation)
    {
        if (ReferenceEquals(conversation, _workspace.Current))
            SetCodePanelVisibility(false);
        CodePanel.ResetProject(conversation.Id);
    }

    private void ActiveProject_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace.ActiveProject is { } project)
            _workspace.OpenProject(project);
    }

    internal void StartChatInProject(WorkspaceProject project, bool openCode = false)
    {
        _workspace.StartProjectChat(project);
        if (openCode)
        {
            if (CodePanel.CurrentProject is { } session &&
                !string.Equals(session.Project.Root, project.CodeFolder, StringComparison.OrdinalIgnoreCase))
                CodePanel.ResetProject(_workspace.Current.Id);
            SetCodePanelVisibility(true);
        }
        FocusDraft();
    }

    internal void OpenProjectConversation(Conversation conversation)
    {
        _workspace.OpenConversation(conversation);
        ShowLastMessage();
    }

    private void ProjectMoveMenu_Opened(object sender, RoutedEventArgs e)
    {
        if (sender is not MenuItem { DataContext: Conversation conversation } menu)
            return;
        menu.Items.Clear();
        foreach (var project in _workspace.Projects.Where(project => project.Id != conversation.ProjectId))
            AddDestination(project.Name, project.Id);
        if (_workspace.FindProject(conversation.ProjectId) != null)
            AddDestination("独立对话", null);
        if (menu.Items.Count == 0)
            menu.Items.Add(new MenuItem { Header = "暂无其他项目", IsEnabled = false });

        void AddDestination(string name, Guid? id)
        {
            var destination = new MenuItem { Header = name, IsEnabled = _workspace.IsIdle };
            destination.Click += (_, _) =>
            {
                if (_workspace.MoveConversation(conversation, id))
                    ResetConversationCode(conversation);
            };
            menu.Items.Add(destination);
        }
    }

    private void SaveArtifactToProject_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace.ActiveProject is not { } project || sender is not Button { DataContext: ChatMessage message })
            return;
        if (_workspace.Library.SaveArtifact(message, out var notice) is { } document)
            _workspace.AddProjectSources(project, [document]);
        else
            _workspace.Notice = notice;
    }
}
