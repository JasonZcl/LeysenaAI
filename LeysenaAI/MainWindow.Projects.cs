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

    private void OpenProject_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: WorkspaceProject project })
            _workspace.OpenProject(project);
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
                if (_workspace.MoveConversation(conversation, id) && ReferenceEquals(conversation, _workspace.Current))
                {
                    SetCodePanelVisibility(false);
                    CodePanel.ResetProject(conversation.Id);
                }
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
