using System.Windows;
using Microsoft.Win32;

namespace LeysenaAI;

public partial class ProjectEditorWindow : Window
{
    private readonly WorkspaceSession _workspace;
    private readonly WorkspaceProject _project;

    internal ProjectEditorWindow(WorkspaceSession workspace, WorkspaceProject? project = null)
    {
        _workspace = workspace;
        _project = project ?? new WorkspaceProject();
        InitializeComponent();
        NameBox.MaxLength = WorkspaceProject.MaxNameLength;
        InstructionsBox.MaxLength = WorkspaceProject.MaxInstructionsLength;
        Heading.Text = project == null ? "新建项目" : "项目设置";
        SaveButton.Content = project == null ? "创建项目" : "保存项目";
        NameBox.Text = _project.Name;
        InstructionsBox.Text = _project.Instructions;
        FolderBox.Text = _project.CodeFolder;
        UseRecentBox.IsChecked = _project.UseRecentChats;
        RemoveButton.Visibility = project == null ? Visibility.Collapsed : Visibility.Visible;
        Loaded += (_, _) => NameBox.Focus();
    }

    internal WorkspaceProject? SavedProject { get; private set; }
    internal bool Removed { get; private set; }

    private void PickFolder_Click(object sender, RoutedEventArgs e)
    {
        var picker = new OpenFolderDialog { Title = "选择项目的代码目录" };
        if (FolderBox.Text.Length > 0)
            picker.InitialDirectory = FolderBox.Text;
        if (picker.ShowDialog(this) == true)
            FolderBox.Text = picker.FolderName;
    }

    private void ClearFolder_Click(object sender, RoutedEventArgs e) => FolderBox.Clear();

    private void Save_Click(object sender, RoutedEventArgs e)
    {
        var current = _workspace.FindProject(_project.Id) ?? _project;
        var edited = current with
        {
            Name = NameBox.Text.Trim(),
            Instructions = InstructionsBox.Text.Trim(),
            CodeFolder = FolderBox.Text.Trim(),
            UseRecentChats = UseRecentBox.IsChecked == true
        };
        if (!_workspace.SaveProject(edited))
        {
            ErrorText.Text = _workspace.Notice;
            return;
        }
        SavedProject = _workspace.FindProject(edited.Id);
        DialogResult = true;
    }

    private void Remove_Click(object sender, RoutedEventArgs e)
    {
        if (MessageBox.Show(this, $"移除「{_project.Name}」？已有对话和手动分组会保留，其余对话将列为独立对话。资料仍可在资料库查看。",
                "移除项目", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes)
            return;
        if (!_workspace.RemoveProject(_project))
        {
            ErrorText.Text = _workspace.Notice;
            return;
        }
        Removed = true;
        DialogResult = true;
    }
}
