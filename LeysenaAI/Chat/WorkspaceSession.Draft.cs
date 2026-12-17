using System.Collections.Specialized;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Media.Imaging;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    public bool HasAttachments => Current.DraftAttachments.Count > 0;
    public bool HasImages => Current.DraftImages.Count > 0;
    public bool IsTaskMode => Current.DraftWorkflow.HasValue;
    public bool IsChatMode => !IsTaskMode;
    public string TemplateName => Current.DraftWorkflow is { } kind ? OfficeWorkflows.Get(kind).Title : "";
    public bool IsIdle => _runningConversation == null && !_readingFiles && !_voiceRunning;

    internal void MarkVoiceRunning(bool active)
    {
        _voiceRunning = active;
        RefreshBusy();
    }

    public bool IsInputLocked => IsRunningHere || _readingFiles;
    public bool IsRunningHere => ReferenceEquals(Current, _runningConversation);
    public bool CanSend => IsRunningHere ? _runCancellation?.IsCancellationRequested == false
        : IsIdle && (!string.IsNullOrWhiteSpace(Current.Draft) || HasAttachments || HasImages);
    public string SendLabel => IsRunningHere ? "停止生成" : "发送";
    public string Placeholder => Current.DraftTool switch
    {
        ChatTool.Image => HasImages ? "描述需要怎样修改这张图片…" : "描述要创作的画面，或粘贴图片进行编辑…",
        ChatTool.Search => "想在网上查什么？",
        ChatTool.Analyze => "添加数据文件，或直接输入要计算的问题…",
        ChatTool.Auto => "描述任务，模型可按需联网搜索或运行云端计算…",
        _ when Current.DraftWorkflow == WorkflowKind.Presentation => "描述演示主题、受众和页数，或添加参考资料…",
        _ when Current.DraftWorkflow is WorkflowKind.Excel or WorkflowKind.Csv => "描述所需列名和数据，或粘贴表格内容…",
        _ when Current.DraftWorkflow is WorkflowKind.Word or WorkflowKind.Pdf => "描述文档主题、结构和用途，或添加参考资料…",
        _ => IsTaskMode ? "描述要生成的文档，或粘贴素材…" : "发消息… @ 引用资料，/ 使用指令"
    };

    public void ReferenceLibraryDocuments(IEnumerable<LibraryDocument> documents)
    {
        if (IsInputLocked)
        {
            Notice = "请等待当前会话完成后再添加资料。";
            return;
        }

        var previousCount = Current.DraftAttachments.Count;
        var issue = AddAttachments(Current, documents.Select(document => document.ToAttachment()));
        if (issue != null)
        {
            Notice = issue;
            return;
        }

        var added = Current.DraftAttachments.Count - previousCount;
        OpenConversation(Current);
        if (added > 0)
            Notice = $"已引用 {added} 份资料。";
    }

    public void SaveArtifactToLibrary(ChatMessage reply)
    {
        Library.SaveArtifact(reply, out var message);
        Notice = message;
    }

    public void UseWorkflow(WorkflowKind? kind, bool usePrompt = false)
    {
        if (!IsIdle)
            return;

        var previousPrompt = Current.DraftWorkflow is { } previous ? OfficeWorkflows.Get(previous).Prompt : "";
        if (kind != null && Current.DraftTool == ChatTool.Image) Current.DraftTool = ChatTool.None;
        var untouched = string.IsNullOrWhiteSpace(Current.Draft) || Current.Draft.Trim() == previousPrompt;
        Current.DraftWorkflow = kind;
        if (untouched)
            Current.Draft = usePrompt && kind.HasValue ? OfficeWorkflows.Get(kind.Value).Prompt + "\n\n" : "";
        Notice = "";
    }

    public void AddExample()
    {
        if (IsIdle && Current.DraftWorkflow is { } kind)
        {
            var workflow = OfficeWorkflows.Get(kind);
            var fileName = Path.GetFileNameWithoutExtension(workflow.FileName) + "示例.txt";
            Notice = AddAttachments(Current, [new TextAttachment(fileName, workflow.Example)]) ?? "";
        }
    }

    public async Task AttachAsync(IEnumerable<string> paths)
    {
        if (!IsIdle)
            return;

        var conversation = Current;
        _readingFiles = true;
        RefreshBusy();
        Notice = "正在读取所选文件…";
        var issues = new List<string>();
        var documentLimitReported = false;
        var imageLimitReported = false;
        try
        {
            foreach (var path in paths)
            {
                // The picker supports both formats at once. Reaching one limit must not skip the other.
                var image = Path.GetExtension(path).ToLowerInvariant() is ".jpg" or ".jpeg" or ".png";
                if (image && conversation.DraftImages.Count >= ImageAttachment.MaxPerTurn)
                {
                    if (!imageLimitReported) issues.Add($"每轮最多添加 {ImageAttachment.MaxPerTurn} 张图片。");
                    imageLimitReported = true;
                    continue;
                }

                if (!image && conversation.DraftAttachments.Count >= TextAttachments.MaxCount)
                {
                    if (!documentLimitReported) issues.Add($"每轮最多添加 {TextAttachments.MaxCount} 份文档。");
                    documentLimitReported = true;
                    continue;
                }
                var issue = image ? await AttachImageFileAsync(conversation, path) : await AttachDocumentAsync(conversation, path);
                if (issue != null) issues.Add(issue);
            }
        }
        finally
        {
            _readingFiles = false;
            RefreshBusy();
            if (ReferenceEquals(conversation, Current))
                Notice = string.Join("  ", issues);
        }
    }

    private static async Task<string?> AttachImageFileAsync(Conversation conversation, string path)
    {
        try
        {
            conversation.DraftImages.Add(await ClipboardImage.FromFileAsync(path));
            return null;
        }
        catch (Exception error) when (error is IOException or InvalidDataException or FileFormatException or
            UnauthorizedAccessException or NotSupportedException or ArgumentException or InvalidOperationException or ExternalException)
        {
            return $"无法添加 {Path.GetFileName(path)}，请检查图片格式和大小。";
        }
    }

    private static async Task<string?> AttachDocumentAsync(Conversation conversation, string path)
    {
        try
        {
            var attachment = await TextAttachments.ReadAsync(path);
            var issue = AddAttachments(conversation, [attachment]);
            return issue == null ? null : $"{attachment.Name} 未能添加。{issue}";
        }
        catch (InvalidDataException error) { return error.Message; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return $"无法读取 {Path.GetFileName(path)}，请检查文件是否可访问。";
        }
    }

    public async Task AttachScreenshotAsync(BitmapSource source)
    {
        if (!IsIdle)
        {
            Notice = "请等当前任务结束后再粘贴截图。";
            return;
        }

        var conversation = Current;
        if (conversation.DraftImages.Count >= ImageAttachment.MaxPerTurn)
        {
            Notice = $"每轮最多添加 {ImageAttachment.MaxPerTurn} 张截图。";
            return;
        }

        _readingFiles = true;
        RefreshBusy();
        Notice = "正在添加截图…";
        var issue = "";
        try
        {
            conversation.DraftImages.Add(await ClipboardImage.EncodeAsync(source));
        }
        catch (InvalidDataException error) { issue = error.Message; }
        catch (Exception error) when (error is IOException or FileFormatException or NotSupportedException or ArgumentException or InvalidOperationException or ExternalException)
        {
            issue = "无法读取这张截图，请重新复制后再粘贴。";
        }
        finally
        {
            _readingFiles = false;
            RefreshBusy();
            if (ReferenceEquals(conversation, Current))
                Notice = issue;
        }
    }

    private static string? AddAttachments(Conversation conversation, IEnumerable<TextAttachment> attachments)
    {
        var draft = conversation.DraftAttachments;
        var added = attachments.Except(draft).ToArray();
        if (added.Length == 0)
            return null;

        var characters = conversation.Draft.Trim().Length + draft.Concat(added).Sum(attachment => (long)attachment.Text.Length);
        var issue = TextAttachments.GetRequestLimitIssue(draft.Count + added.Length, characters);
        if (issue != null)
            return issue;

        foreach (var attachment in added)
            draft.Add(attachment);
        return null;
    }

    private void WatchDraft(Conversation conversation)
    {
        conversation.PropertyChanged += OnDraftChanged;
        conversation.DraftAttachments.CollectionChanged += OnDraftAttachmentsChanged;
        conversation.DraftImages.CollectionChanged += OnDraftAttachmentsChanged;
    }

    private void UnwatchDraft(Conversation conversation)
    {
        conversation.PropertyChanged -= OnDraftChanged;
        conversation.DraftAttachments.CollectionChanged -= OnDraftAttachmentsChanged;
        conversation.DraftImages.CollectionChanged -= OnDraftAttachmentsChanged;
    }

    private void OnDraftChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName is nameof(Conversation.Draft) or nameof(Conversation.DraftWorkflow) or nameof(Conversation.DraftTool))
            RefreshDraft();
    }

    private void OnDraftAttachmentsChanged(object? sender, NotifyCollectionChangedEventArgs e) => RefreshDraft();

    private void RefreshDraft()
    {
        Notify(nameof(IsTaskMode));
        Notify(nameof(IsChatMode));
        Notify(nameof(TemplateName));
        Notify(nameof(HasTool));
        Notify(nameof(ActiveToolLabel));
        Notify(nameof(HasAttachments));
        Notify(nameof(HasImages));
        Notify(nameof(Placeholder));
        Notify(nameof(CanSend));
    }

    private void RefreshBusy()
    {
        Notify(nameof(IsIdle));
        Notify(nameof(IsInputLocked));
        Notify(nameof(IsRunningHere));
        Notify(nameof(CanSend));
        Notify(nameof(SendLabel));
    }
}
