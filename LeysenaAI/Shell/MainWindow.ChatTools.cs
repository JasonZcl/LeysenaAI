using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;

namespace LeysenaAI;

public partial class MainWindow
{
    private enum ComposerAction { File, Library, Document, Workflow, Conversation, Schedule, Code, Tool, Voice }

    private sealed record ComposerChoice(string Label, string Detail, ComposerAction Action,
        WorkflowKind? Workflow = null, LibraryDocument? Document = null, ChatTool Tool = ChatTool.None)
    {
        public object? Icon => Application.Current.TryFindResource(Action switch
        {
            ComposerAction.File => "IconAttach", ComposerAction.Library => "IconLibrary", ComposerAction.Schedule => "IconSchedule",
            ComposerAction.Code => "IconArchive", ComposerAction.Conversation => "IconChat", ComposerAction.Voice => "IconVoice",
            ComposerAction.Tool when Tool == ChatTool.Search => "IconGlobe",
            ComposerAction.Tool when Tool == ChatTool.Image => "IconPicture",
            ComposerAction.Tool when Tool == ChatTool.Analyze => "IconUsage",
            ComposerAction.Tool => "IconMagic",
            _ => "IconFile"
        });
    }
    private ComposerChoice[] ToolChoices => new[] { ChatTool.Auto, ChatTool.Search, ChatTool.Analyze, ChatTool.Image, ChatTool.Voice }
        .Select(tool => new ComposerChoice(tool.Label(), _workspace.ToolDescription(tool),
            tool == ChatTool.Voice ? ComposerAction.Voice : ComposerAction.Tool, Tool: tool)).ToArray();

    private void ToolSettings_Click(object sender, RoutedEventArgs e)
    {
        CloseComposerMenu();
        _workspace.OpenToolSettings();
    }
    private sealed record ComposerToken(int Start, int End, bool Command, string Query);
    private sealed record FollowUp(string Label, string Prompt);

    private static readonly ComposerChoice[] ContextChoices =
    [
        new("添加文件", "从电脑选取文件", ComposerAction.File),
        new("引用资料库", "搜索并选择多份资料", ComposerAction.Library),
        new("创建定时任务", "按聊天中的内容和时间保存", ComposerAction.Schedule)
    ];

    private static readonly ComposerChoice[] AppToolChoices =
    [
        ContextChoices[0] with { Label = "文件" },
        ContextChoices[1] with { Label = "资料库" },
        new("代码", "打开代码工作区", ComposerAction.Code),
        ContextChoices[2] with { Label = "定时任务" }
    ];

    private async void AppTool_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ComposerChoice choice })
            await AcceptComposerChoiceAsync(choice);
    }

    private static readonly ComposerChoice[] CommandChoices =
    [
        new("对话", "向当前模型发送消息", ComposerAction.Conversation),
        new("代码工作区", "打开本地项目，使用对话修改代码", ComposerAction.Code),
        new("生成文档", "生成可保存和导出的办公文档", ComposerAction.Workflow, WorkflowKind.Document),
        new("生成 Word", "制作可编辑的 Word 文档（DOCX）", ComposerAction.Workflow, WorkflowKind.Word),
        new("生成 Excel", "制作 Excel 工作簿（XLSX）", ComposerAction.Workflow, WorkflowKind.Excel),
        new("生成幻灯片", "制作可编辑的 PowerPoint 演示文稿（PPTX）", ComposerAction.Workflow, WorkflowKind.Presentation),
        new("生成 PDF", "制作适合阅读和打印的 PDF 文档", ComposerAction.Workflow, WorkflowKind.Pdf),
        new("生成 CSV", "导出逗号分隔的数据表（CSV）", ComposerAction.Workflow, WorkflowKind.Csv),
        new("整理会议纪要", "提取决定、行动项和待确认事项", ComposerAction.Workflow, WorkflowKind.Meeting),
        new("提炼资料摘要", "整理要点、风险和待确认的问题", ComposerAction.Workflow, WorkflowKind.Summary),
        new("起草工作周报", "整理项目进展、风险和计划", ComposerAction.Workflow, WorkflowKind.Weekly),
        new("创建定时任务", "在会话中填写执行内容和时间", ComposerAction.Schedule)
    ];

    private ComposerToken? _composerToken;
    private ComposerToken? _dismissedToken;
    private bool _composerMenuQueued;
    private bool _addingContext;
    private bool _showingTools;
    private Guid? _chatRunJobId;

    private void ComposerInput_Changed(object sender, RoutedEventArgs e)
    {
        if (_addingContext && e is TextChangedEventArgs)
            CloseComposerMenu();
        QueueComposerMenu();
    }

    private void QueueComposerMenu()
    {
        if (_composerMenuQueued)
            return;

        _composerMenuQueued = true;
        Dispatcher.BeginInvoke(() =>
        {
            _composerMenuQueued = false;
            if (DraftBox.IsKeyboardFocusWithin && _workspace.IsWorkbench && _workspace.IsIdle)
                UpdateComposerMenu();
            else if (!ComposerChoices.IsKeyboardFocusWithin)
                CloseComposerMenu();
        }, DispatcherPriority.Input);
    }

    private void AddContext_Click(object sender, RoutedEventArgs e)
    {
        if (_addingContext && !_showingTools && ComposerCommandPopup.IsOpen)
        {
            CloseComposerMenu(dismiss: true);
            return;
        }

        ModelPickerPopup.IsOpen = false;
        FocusDraft();
        _addingContext = true;
        _showingTools = false;
        _composerToken = null;
        ShowComposerChoices("添加上下文", ContextChoices);
    }

    private void Tools_Click(object sender, RoutedEventArgs e)
    {
        if (_showingTools && ComposerCommandPopup.IsOpen)
        {
            CloseComposerMenu(dismiss: true);
            return;
        }
        ModelPickerPopup.IsOpen = false;
        FocusDraft();
        _addingContext = _showingTools = true;
        _composerToken = null;
        AppTools.ItemsSource = AppToolChoices;
        ShowComposerChoices("模型工具  ·  按服务商费率计费", ToolChoices);
    }

    private void UpdateComposerMenu()
    {
        if (_addingContext)
            return;

        var token = DraftBox.SelectionLength == 0 ? ReadComposerToken(DraftBox.Text, DraftBox.CaretIndex) : null;
        if (_dismissedToken != token)
            _dismissedToken = null;
        if (token == null || token == _dismissedToken)
        {
            CloseComposerMenu();
            return;
        }
        if (ComposerCommandPopup.IsOpen && token == _composerToken)
            return;

        _composerToken = token;
        IEnumerable<ComposerChoice> choices = token.Command ? CommandChoices.Concat(ToolChoices) :
            ContextChoices.Take(2).Concat(_workspace.ProjectSources.Concat(_workspace.Library.Documents).DistinctBy(document => document.Id)
                .Select(document => new ComposerChoice(document.Name, "资料库", ComposerAction.Document, Document: document)));
        var matches = choices.Where(choice => choice.Label.Contains(token.Query, StringComparison.OrdinalIgnoreCase) ||
            choice.Action != ComposerAction.Document && choice.Detail.Contains(token.Query, StringComparison.OrdinalIgnoreCase))
            .Take(24).ToArray();
        ShowComposerChoices(token.Command ? "使用指令" : "引用资料", matches);
    }

    private static ComposerToken? ReadComposerToken(string text, int caret)
    {
        var start = caret;
        while (start > 0 && !char.IsWhiteSpace(text[start - 1]))
            start--;
        if (start == caret || text[start] is not ('@' or '＠' or '/' or '／'))
            return null;
        var command = text[start] is '/' or '／';
        if (command && start > 0)
        {
            var lineStart = text.LastIndexOf('\n', start - 1) + 1;
            if (!text.AsSpan(lineStart, start - lineStart).Trim().IsEmpty)
                return null;
        }

        return new ComposerToken(start, caret, command, text[(start + 1)..caret]);
    }

    private void ShowComposerChoices(string title, IReadOnlyList<ComposerChoice> choices)
    {
        ComposerMenuTitle.Text = title;
        ToolSettingsLink.Visibility = _showingTools ? Visibility.Visible : Visibility.Collapsed;
        ComposerChoices.ItemsSource = choices;
        ComposerChoices.SelectedIndex = choices.Count > 0 ? 0 : -1;
        ComposerEmpty.Visibility = choices.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        ComposerCommandPopup.IsOpen = true;
    }

    private void CloseComposerMenu(bool dismiss = false)
    {
        if (dismiss)
            _dismissedToken = DraftBox.SelectionLength == 0 ? ReadComposerToken(DraftBox.Text, DraftBox.CaretIndex) : null;
        _addingContext = false;
        _showingTools = false;
        _composerToken = null;
        ComposerCommandPopup.IsOpen = false;
    }

    private bool HandleComposerMenuKey(KeyEventArgs e)
    {
        if (!ComposerCommandPopup.IsOpen)
            return false;

        switch (e.Key)
        {
            case Key.Escape:
                CloseComposerMenu(dismiss: true);
                break;
            case Key.Down or Key.Up:
                if (ComposerChoices.Items.Count > 0)
                {
                    var index = ComposerChoices.SelectedIndex + (e.Key == Key.Down ? 1 : -1);
                    ComposerChoices.SelectedIndex = Math.Clamp(index, 0, ComposerChoices.Items.Count - 1);
                    ComposerChoices.ScrollIntoView(ComposerChoices.SelectedItem);
                }
                break;
            case Key.Enter when Keyboard.Modifiers == ModifierKeys.None:
                if (ComposerChoices.SelectedItem is ComposerChoice selected)
                    _ = AcceptComposerChoiceAsync(selected);
                break;
            default:
                return false;
        }

        e.Handled = true;
        return true;
    }

    private async void ComposerChoice_Click(object sender, MouseButtonEventArgs e)
    {
        if (ItemsControl.ContainerFromElement(ComposerChoices, (DependencyObject)e.OriginalSource)
            is ListBoxItem { DataContext: ComposerChoice choice })
            await AcceptComposerChoiceAsync(choice);
    }

    private async Task AcceptComposerChoiceAsync(ComposerChoice choice)
    {
        if (!_workspace.IsIdle || !ComposerCommandPopup.IsOpen)
            return;

        if (_composerToken is { } token)
        {
            DraftBox.Select(token.Start, token.End - token.Start);
            DraftBox.SelectedText = "";
        }
        CloseComposerMenu();
        FocusDraft();
        switch (choice.Action)
        {
            case ComposerAction.File:
                await PickFilesAsync();
                break;
            case ComposerAction.Library:
                PickLibraryDocuments();
                break;
            case ComposerAction.Document when choice.Document != null:
                _workspace.ReferenceLibraryDocuments([choice.Document]);
                break;
            case ComposerAction.Workflow or ComposerAction.Conversation:
                _workspace.UseWorkflow(choice.Workflow, usePrompt: true);
                FocusDraft(atEnd: true);
                break;
            case ComposerAction.Schedule:
                CreateScheduleFromDraft();
                break;
            case ComposerAction.Code:
                _workspace.SelectTool(ChatTool.None);
                SetCodePanelVisibility(true);
                break;
            case ComposerAction.Tool:
                try { _workspace.PlanTools(_workspace.Settings, choice.Tool); }
                catch (AssistantException) { _workspace.OpenToolSettings(); break; }
                SetCodePanelVisibility(false);
                _workspace.SelectTool(choice.Tool);
                FocusDraft(atEnd: true);
                break;
            case ComposerAction.Voice:
                OpenVoice();
                break;
        }
    }

    private void RefreshChatFollowUps()
    {
        var reply = _workspace.Current.Messages.LastOrDefault();
        if (!_workspace.IsIdle || reply is not { IsUser: false, IsScheduleNote: false, IsScheduleConfirmation: false,
                IsCodeSuggestion: false, State: ReplyState.Complete } ||
            reply.HasPicture || string.IsNullOrWhiteSpace(reply.Text))
        {
            ChatFollowUps.ItemsSource = null;
            ChatFollowUps.Visibility = Visibility.Collapsed;
            return;
        }

        ChatFollowUps.ItemsSource = reply.Artifact != null
            ? new FollowUp[]
            {
                new("提取行动项", "请从上面的文档里提取行动项，并保留文中已有的负责人和截止日期。"),
                new("整理成分享版", "请把上面的文档整理成适合分享的精简版本，保留关键事实。")
            }
            : new FollowUp[]
            {
                new("提炼要点", "请把上面的回复整理成简短的要点。"),
                new("给出下一步", "根据上面的回复，请给出具体的下一步。")
            };
        ChatFollowUps.Visibility = Visibility.Visible;
    }

    private void FollowUp_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: FollowUp followUp } || !_workspace.IsIdle)
            return;

        CloseComposerMenu();
        var draft = _workspace.Current.Draft;
        if (draft.Length + followUp.Prompt.Length + 2 > DraftBox.MaxLength)
        {
            _workspace.Notice = "输入框内容过长，请缩短后再添加。";
            return;
        }
        _workspace.Current.Draft = string.IsNullOrWhiteSpace(draft) ? followUp.Prompt : draft.TrimEnd() + "\n\n" + followUp.Prompt;
        FocusDraft(atEnd: true);
    }

    private void RefreshChatRuns()
    {
        var ids = _workspace.IsWorkbench ? _workspace.Automation.JobIdsFor(_workspace.Current) : [];
        var related = ids.Count > 0;
        ChatRunsButton.Visibility = related ? Visibility.Visible : Visibility.Collapsed;
        if (!related)
        {
            CloseChatRuns();
            return;
        }

        if (ChatRunsPanel.Visibility != Visibility.Visible)
            return;

        if (_chatRunJobId is { } selectedId && !ids.Contains(selectedId))
            _chatRunJobId = null;
        var shown = _chatRunJobId is { } id ? new HashSet<Guid> { id } : ids;
        ChatRunPlans.ItemsSource = _workspace.ChatPlans.Where(card => shown.Contains(card.Job.Id)).ToArray();
        var runs = _workspace.Automation.RunsFor(shown);
        ChatRunList.ItemsSource = runs;
        ChatRunsEmpty.Visibility = runs.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void ChatRuns_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatScheduleCard card })
        {
            if (!_workspace.CanManageSchedule(card)) return;
            _chatRunJobId = card.Job.Id;
        }
        else if (ChatRunsPanel.Visibility == Visibility.Visible)
        {
            CloseChatRuns();
            return;
        }

        ChatRunsPanel.Visibility = Visibility.Visible;
        ChatAssetsPanel.Visibility = Visibility.Collapsed;
        SetCodePanelVisibility(false);
        RefreshChatRuns();
    }

    private void CloseChatRuns_Click(object sender, RoutedEventArgs e) => CloseChatRuns();

    private void CloseChatRuns()
    {
        if (_workspace.ChatPlans.Any(card => card.Confirming))
            _workspace.CancelScheduleRemoval();
        ChatRunsPanel.Visibility = Visibility.Collapsed;
        ChatRunPlans.ItemsSource = null;
        ChatRunList.ItemsSource = null;
        _chatRunJobId = null;
    }

    private void ToggleChatPlan_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatScheduleCard card } && _workspace.CanManageSchedule(card))
            _workspace.Automation.Toggle(card.Job);
    }

    private async void RunChatPlan_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace.IsIdle && sender is Button { DataContext: ChatScheduleCard card } && _workspace.CanManageSchedule(card))
            await _workspace.Automation.RunNowAsync(card.Job);
    }

    private void RequestChatRemoval_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ChatScheduleCard card })
            _workspace.RequestScheduleRemoval(card);
    }

    private void CancelChatRemoval_Click(object sender, RoutedEventArgs e) => _workspace.CancelScheduleRemoval();

    private void ConfirmChatRemoval_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: ChatScheduleCard card }) return;
        _workspace.ConfirmScheduleRemoval(card);
        ShowLastMessage();
    }

    private void OpenChatRun_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: ScheduledRun run })
            OpenScheduledRun(run);
    }

    internal void OpenScheduledRun(ScheduledRun run)
    {
        var conversation = _workspace.History.FirstOrDefault(item => item.Id == run.ConversationId);
        if (conversation == null)
        {
            _workspace.Automation.Notice = "未找到这次运行的会话。";
            return;
        }

        _workspace.OpenConversation(conversation);
        if (conversation.Messages.FirstOrDefault(message => message.ScheduledRunId == run.Id) is { } result)
            ScrollToMessage(result);
    }
}
