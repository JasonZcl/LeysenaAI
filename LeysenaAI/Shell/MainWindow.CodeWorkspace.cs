using System.Windows;

namespace LeysenaAI;

public partial class MainWindow
{
    private void CodeWorkspace_Click(object sender, RoutedEventArgs e) =>
        SetCodePanelVisibility(CodePanel.Visibility != Visibility.Visible);

    private void SetCodePanelVisibility(bool visible)
    {
        if (visible)
        {
            CloseVoicePanel();
            _workspace.SelectTool(ChatTool.None);
            CloseChatRuns();
            ChatAssetsPanel.Visibility = Visibility.Collapsed;
            _workspace.UseWorkflow(null);
        }
        CodePanel.Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
        if (visible && CodePanel.CurrentProject == null && _workspace.ActiveProject is { HasCodeFolder: true } project)
            _ = CodePanel.OpenProjectAsync(project.CodeFolder);
    }

    private CodeRequestMode GetCodeMode(Conversation conversation, out string? folder)
    {
        var project = _workspace.ActiveProject;
        var boundFolder = project is { HasCodeFolder: true } ? project.CodeFolder : null;
        var selectedFolder = CodePanel.CurrentProject?.Project.Root;
        var panelOpen = CodePanel.Visibility == Visibility.Visible;
        folder = panelOpen ? selectedFolder ?? boundFolder : boundFolder ?? (project != null ? selectedFolder : null);
        var hasProjectFolder = folder != null &&
            ((project != null && (boundFolder == null || string.Equals(folder, boundFolder, StringComparison.OrdinalIgnoreCase))) ||
             (panelOpen && _workspace.ApprovalMode == OperationApprovalMode.FullAccess));
        var previousMode = conversation.Messages.LastOrDefault(message => !message.IsUser && !message.IsScheduleNote &&
            message.ScheduledJobId == null)?.CodeMode ?? CodeRequestMode.Chat;
        if (previousMode == CodeRequestMode.Chat && hasProjectFolder &&
            conversation.Messages.LastOrDefault(message => message.IsUser && !message.IsScheduleNote)
            is { } previous)
            previousMode = CodeRequest.Detect(previous.Text, panelOpen: false, hasProjectFolder: true, previousMode: CodeRequestMode.Chat);
        return CodeRequest.Detect(conversation.Draft, panelOpen, hasProjectFolder, previousMode);
    }

    private async Task SendCodeFromComposerAsync(Conversation conversation, string? folder, CodeRequestMode mode)
    {
        if (string.IsNullOrEmpty(folder))
        {
            _workspace.Notice = "请先为项目设置本地目录，或在代码工作区选择文件夹。";
            return;
        }

        var session = CodePanel.CurrentProject;
        var paths = session != null && string.Equals(session.Project.Root, folder, StringComparison.OrdinalIgnoreCase)
            ? session.Files.Where(file => file.Selected).Select(file => file.Path).ToArray() : [];
        CodePanel.SetGenerating(true);
        try
        {
            var sending = _workspace.SendCodeAsync(folder, paths, mode, result => CodePanel.ShowResult(conversation.Id, result));
            ShowLastMessage();
            await sending;
        }
        finally
        {
            CodePanel.SetGenerating(false);
            if (ReferenceEquals(conversation, _workspace.Current) && _workspace.IsWorkbench)
            {
                ShowLastMessage();
                FocusDraft();
            }
        }
    }

    private void ChatCodeReview_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace.IsIdle && sender is FrameworkElement { DataContext: ChatMessage { CodeResult: { } result } })
            CodePanel.OpenReview(result);
    }
}
