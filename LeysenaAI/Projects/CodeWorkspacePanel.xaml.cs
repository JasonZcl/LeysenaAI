using System.IO;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;

namespace LeysenaAI;

public partial class CodeWorkspacePanel : UserControl
{
    internal sealed class FileChoice(string path) : ObservableModel
    {
        private bool _selected;
        public string Path { get; } = path;
        public bool Selected { get => _selected; set => Set(ref _selected, value); }
    }

    internal sealed class ProjectSession(CodeProject project, FileChoice[] files)
    {
        public CodeProject Project { get; } = project;
        public FileChoice[] Files { get; } = files;
        public CodeRunResult? Result { get; set; }
        public CodeProposal? Proposal => Result?.Proposal;
        public HashSet<string>? AppliedFiles => Result?.AppliedFiles;
    }

    private readonly Dictionary<Guid, ProjectSession> _projects = [];
    private Guid _conversationId;
    private Guid? _loadingConversation;
    private CancellationTokenSource? _loadCancellation;
    private bool _isGenerating;

    public CodeWorkspacePanel() => InitializeComponent();
    internal event Action? Dismiss;
    internal ProjectSession? CurrentProject => _projects.GetValueOrDefault(_conversationId);
    private bool IsLoadingHere => _loadingConversation == _conversationId && _loadCancellation != null;

    internal void ShowConversation(Guid id)
    {
        _conversationId = id;
        FileSearch.Clear();
        Status.Text = "";
        Refresh();
    }

    internal void SetGenerating(bool generating)
    {
        _isGenerating = generating;
        Refresh();
    }

    internal void ResetProject(Guid conversationId)
    {
        _projects.Remove(conversationId);
        if (_loadingConversation == conversationId)
            _loadCancellation?.Cancel();
        if (_conversationId == conversationId)
            Refresh();
    }

    internal void ShowResult(Guid conversationId, CodeRunResult result)
    {
        var previous = _projects.GetValueOrDefault(conversationId);
        var sameRoot = previous != null && string.Equals(previous.Project.Root, result.Project.Root, StringComparison.OrdinalIgnoreCase);
        ProjectSession session;
        if (sameRoot && previous!.Project.Files.SequenceEqual(result.Project.Files, StringComparer.Ordinal))
            session = previous;
        else
        {
            var selected = sameRoot
                ? previous!.Files.Where(file => file.Selected).Select(file => file.Path).ToHashSet(StringComparer.Ordinal)
                : new HashSet<string>(StringComparer.Ordinal);
            session = CreateSession(result.Project, selected);
            _projects[conversationId] = session;
        }
        session.Result = result;
        if (_conversationId == conversationId)
            Refresh();
    }

    private async void Browse_Click(object sender, RoutedEventArgs e)
    {
        if (_isGenerating || IsLoadingHere)
            return;
        var picker = new OpenFolderDialog { Title = "打开本地代码项目" };
        if (CurrentProject is { } session)
            picker.InitialDirectory = session.Project.Root;
        if (picker.ShowDialog(Window.GetWindow(this)) != true)
            return;
        await OpenProjectAsync(picker.FolderName);
    }

    internal async Task OpenProjectAsync(string folder)
    {
        if (IsLoadingHere && _loadCancellation is { IsCancellationRequested: false })
            return;
        var id = _conversationId;
        _loadCancellation?.Cancel();
        using var cancellation = new CancellationTokenSource();
        _loadCancellation = cancellation;
        _loadingConversation = id;
        Status.Text = "正在读取项目文件列表…";
        Refresh();
        try
        {
            var project = await Task.Run(() => CodeProject.Open(folder, cancellation.Token), cancellation.Token);
            cancellation.Token.ThrowIfCancellationRequested();
            _projects[id] = CreateSession(project, selected: null);
            if (_conversationId != id)
                return;
            FileSearch.Clear();
            Status.Text = project.Truncated ? "已显示最多 2,000 个源文件。可打开更小的子目录。" : "";
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
        catch (InvalidDataException error)
        {
            if (_conversationId == id)
                Status.Text = error.Message;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            if (_conversationId == id)
                Status.Text = "无法读取项目目录，请检查文件夹权限。";
        }
        finally
        {
            if (ReferenceEquals(_loadCancellation, cancellation))
            {
                _loadCancellation = null;
                _loadingConversation = null;
                Refresh();
            }
        }
    }

    private ProjectSession CreateSession(CodeProject project, HashSet<string>? selected)
    {
        var files = project.Files.Select(path => new FileChoice(path) { Selected = selected?.Contains(path) == true }).ToArray();
        foreach (var file in files)
            file.PropertyChanged += (_, _) => RefreshSelection();
        return new ProjectSession(project, files);
    }

    private void Refresh()
    {
        var session = CurrentProject;
        FolderName.Text = session == null ? "打开本地项目" : Path.GetFileName(session.Project.Root.TrimEnd('\\', '/'));
        if (string.IsNullOrEmpty(FolderName.Text) && session != null)
            FolderName.Text = session.Project.Root;
        FolderName.ToolTip = session?.Project.Root;
        BrowseButton.IsEnabled = !IsLoadingHere && !_isGenerating;
        FileSearch.IsEnabled = session != null;
        FileList.IsEnabled = !_isGenerating && !IsLoadingHere;
        var changes = session?.Proposal?.Changes.Count ?? 0;
        ProposalActions.Visibility = changes > 0 ? Visibility.Visible : Visibility.Collapsed;
        ProposalActions.IsEnabled = !_isGenerating && !IsLoadingHere;
        ProposalLabel.Text = session is { AppliedFiles.Count: > 0 }
            ? $"已应用 {session.AppliedFiles.Count} / {changes} 个文件" : $"{changes} 个文件待查看";
        RefreshSelection();
        Search_Changed(this, null);
    }

    private void RefreshSelection()
    {
        var session = CurrentProject;
        if (session == null)
        {
            SelectionLabel.Text = "打开文件夹后选择要修改的源文件。";
            return;
        }
        var count = session.Files.Count(file => file.Selected);
        SelectionLabel.Text = session.Files.Length == 0 ? "此目录没有可编辑的源文件。"
            : count > CodeProject.MaxSelection ? $"已选 {count} 个文件，每轮最多 {CodeProject.MaxSelection} 个。"
            : count == 0 ? "发送请求后，将从项目目录选择相关源文件。"
            : $"已选 {count} 个文件。发送时，所选代码会发给当前模型。";
    }

    private void Search_Changed(object sender, TextChangedEventArgs? e)
    {
        if (FileList == null)
            return;
        var term = FileSearch.Text.Trim();
        FileList.ItemsSource = CurrentProject?.Files.Where(file => file.Path.Contains(term, StringComparison.OrdinalIgnoreCase)).ToArray();
    }

    private void Review_Click(object sender, RoutedEventArgs e)
    {
        if (CurrentProject?.Result is { } result)
            OpenReview(result);
    }

    internal void OpenReview(CodeRunResult result, bool readOnly = false)
    {
        var window = new CodeReviewWindow(result.Project, result.Proposal, result.AppliedFiles) { Owner = Window.GetWindow(this) };
        if (readOnly)
            window.MakeReadOnly();
        window.ShowDialog();
        Refresh();
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Dismiss?.Invoke();
}
