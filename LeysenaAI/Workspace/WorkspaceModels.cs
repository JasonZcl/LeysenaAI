using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Text.Json.Serialization;

namespace LeysenaAI;

public abstract class ObservableModel : INotifyPropertyChanged
{
    public event PropertyChangedEventHandler? PropertyChanged;

    protected bool Set<T>(ref T field, T value, [CallerMemberName] string? property = null)
    {
        if (EqualityComparer<T>.Default.Equals(field, value))
            return false;

        field = value;
        Notify(property);
        return true;
    }

    protected void Notify([CallerMemberName] string? property = null) =>
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(property));
}

// Persisted as integers in conversations and schedules. Append new workflows at the end.
public enum WorkflowKind { Document, Meeting, Summary, Weekly, Presentation, Word, Excel, Pdf, Csv }

public enum ReplyState { Complete, Running, Failed, Canceled, Skipped, Partial }

public enum StepState { Waiting, Running, Complete, Failed, Canceled }

public sealed record TextAttachment(string Name, string Text);

public sealed record WorkArtifact(Guid Id, string FileName)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public int SlideCount { get; init; }
    [JsonIgnore] internal OfficeFileType? Format => OfficeFileType.ForName(FileName);
    [JsonIgnore] public bool IsOfficeFile => Format != null;
    [JsonIgnore] public string FormatBadge => Format?.Badge ?? "";
    [JsonIgnore] public string OpenLabel => $"打开 {Format?.AppName}";
    [JsonIgnore] public string PreviewLabel => Format?.Kind switch
    {
        ArtifactKind.Sheet => "查看表格", ArtifactKind.Presentation => "预览幻灯片",
        ArtifactKind.Pdf => "预览 PDF", _ => "预览文档"
    };
    [JsonIgnore] public string FileInfo => Format?.Kind == ArtifactKind.Presentation && SlideCount > 0
        ? $"PowerPoint  ·  {SlideCount} 页" : Format?.Label ?? "";
    [JsonIgnore] internal string LibraryName => IsOfficeFile && Format?.Extension != ".csv"
        ? System.IO.Path.ChangeExtension(FileName, ".md") : FileName;
}

public sealed class WorkStep : ObservableModel
{
    private StepState _state;

    public required string Label { get; init; }

    public StepState State
    {
        get => _state;
        set
        {
            if (Set(ref _state, value))
                Notify(nameof(StateLabel));
        }
    }

    [JsonIgnore]
    public string StateLabel => State switch
    {
        StepState.Running => "进行中",
        StepState.Complete => "已完成",
        StepState.Failed => "失败",
        StepState.Canceled => "已停止",
        _ => "等待中"
    };
}

public sealed class ChatMessage : ObservableModel
{
    private string _text = "";
    private string _notice = "";
    private ReplyState _state;
    private bool _isOpenAiCreditIssue;
    private bool _isPlanError;
    private WorkArtifact? _artifact;
    private CodeRunResult? _codeResult;
    private OperationApproval? _pendingApproval;
    private IReadOnlyList<ApiUsage> _usage = [];
    private IReadOnlyList<WebCitation> _sources = [];
    private IReadOnlyList<SandboxFile> _downloads = [];
    private string? _picturePath;

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public ChatTool Tool { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ToolBinding? SearchService { get; init; }
    [JsonIgnore] public string ToolLabel => Tool.Label();

    public IReadOnlyList<ApiUsage> Usage
    {
        get => _usage;
        set
        {
            if (!Set(ref _usage, value?.Where(call => call != null).ToArray() ?? [])) return;
            Notify(nameof(UsageLabel));
            Notify(nameof(UsageDetail));
        }
    }
    private Func<decimal, string> _formatCost = ApiUsage.Money;
    internal void FormatUsage(Func<decimal, string> format)
    {
        _formatCost = format;
        Notify(nameof(UsageLabel));
        Notify(nameof(UsageDetail));
    }
    [JsonIgnore] public string UsageLabel => ApiUsage.Describe(Usage, _formatCost);
    [JsonIgnore] public string UsageDetail => string.Join("\n", Usage.Select(call => call.DescribeDetail(_formatCost)));
    public IReadOnlyList<WebCitation> Sources { get => _sources; set => Set(ref _sources, value ?? []); }
    public IReadOnlyList<SandboxFile> Downloads { get => _downloads; set => Set(ref _downloads, value ?? []); }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid? PictureId { get; set; }
    [JsonIgnore] public string? PicturePath
    {
        get => _picturePath;
        internal set { if (Set(ref _picturePath, value)) Notify(nameof(HasPicture)); }
    }
    [JsonIgnore] public bool HasPicture => PicturePath != null;

    public bool IsUser { get; init; }
    public string ModelLabel { get; init; } = "";
    public Guid? ScheduledRunId { get; init; }
    public Guid? ScheduledJobId { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid[]? ScheduleBatchIds { get; init; }
    private IReadOnlyList<ChatScheduleCard> _scheduleCards = [];
    private string? _scheduleDisplayText;
    [JsonIgnore] public IReadOnlyList<ChatScheduleCard> ScheduleCards
    {
        get => _scheduleCards;
        internal set => Set(ref _scheduleCards, value);
    }
    [JsonIgnore] public string ScheduleDisplayText
    {
        get => _scheduleDisplayText ?? Text;
        internal set => Set(ref _scheduleDisplayText, value);
    }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ScheduleBindingChoice[]? ScheduleChoices { get; init; }
    [JsonIgnore] public bool HasScheduleChoices => ScheduleChoices is { Length: > 0 };
    private bool _scheduleChoicesExpired;
    [JsonIgnore] public bool ScheduleChoicesExpired
    {
        get => _scheduleChoicesExpired;
        internal set => Set(ref _scheduleChoicesExpired, value);
    }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool AwaitingScheduleChoice { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool IsScheduleNote { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool IsCodeSuggestion { get; init; }

    [JsonInclude, JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    internal ArtifactSnippet[]? CodeArtifacts { get; set; }

    [JsonInclude, JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    internal string? ArtifactEditId { get; init; }

    private bool _isBookmarked;
    [JsonIgnore] public bool IsBookmarked
    {
        get => _isBookmarked;
        internal set { if (Set(ref _isBookmarked, value)) Notify(nameof(BookmarkLabel)); }
    }
    [JsonIgnore] public string BookmarkLabel => IsBookmarked ? "已收藏" : "收藏";
    [JsonIgnore] public bool CanBookmark => !IsUser && State == ReplyState.Complete && !IsScheduleConfirmation &&
        (!IsScheduleNote || ScheduledRunId.HasValue) && (!string.IsNullOrWhiteSpace(Text) || PictureId.HasValue);

    [JsonInclude, JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    internal CodeRequestMode CodeMode { get; init; }

    [JsonIgnore]
    public bool CanCreateSchedule => IsUser && !IsScheduleNote && ScheduledJobId == null && !ScheduleRemovalRequest.TryParse(Text, out _) &&
        (Text.Contains("定时", StringComparison.Ordinal) || ScheduleRequest.IsCreationRequest(Text) || ScheduleBindingRequest.IsRequest(Text));
    [JsonIgnore] public string ScheduleActionLabel => ScheduleBindingRequest.IsRequest(Text) ? "绑定已有任务" :
        ScheduleBindingRequest.IsListRequest(Text) ? "查看定时任务" : "设为定时任务";

    [JsonIgnore]
    public bool IsScheduleConfirmation => !IsUser && (ScheduledJobId.HasValue || ScheduleBatchIds is { Length: > 0 });
    public DateTimeOffset CreatedAt { get; init; } = DateTimeOffset.Now;
    [JsonInclude, JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? ElapsedMilliseconds { get; internal set; }
    [JsonInclude, JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool ReadsWebPages { get; internal set; }
    public WorkflowKind? Workflow { get; init; }
    public IReadOnlyList<TextAttachment> Attachments { get; init; } = [];
    public IReadOnlyList<ImageAttachment> Images { get; init; } = [];
    public IReadOnlyList<WorkStep> Steps { get; init; } = [];

    public string Text { get => _text; set => Set(ref _text, value); }
    public string Notice { get => _notice; set => Set(ref _notice, value); }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool IsOpenAiCreditIssue { get => _isOpenAiCreditIssue; set => Set(ref _isOpenAiCreditIssue, value); }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool IsPlanError { get => _isPlanError; set => Set(ref _isPlanError, value); }

    // Older saved replies only contain a localized notice, without a provider or error code.
    [JsonIgnore]
    public bool IsLegacyCreditNotice => !IsUser && State == ReplyState.Failed && Tool == ChatTool.None &&
        Notice is LegacyCreditNotice or "HTTP 429 · " + LegacyCreditNotice;
    private const string LegacyCreditNotice = "API 额度已用完。请在「用量与预算」打开官方账单，核对密钥所属组织和赠金有效期。";
    public WorkArtifact? Artifact { get => _artifact; set => Set(ref _artifact, value); }

    [JsonIgnore]
    public OperationApproval? PendingApproval
    {
        get => _pendingApproval;
        internal set
        {
            if (Set(ref _pendingApproval, value))
                Notify(nameof(IsAwaitingApproval));
        }
    }

    [JsonIgnore]
    public bool IsAwaitingApproval => PendingApproval != null;

    [JsonIgnore]
    public bool HasCodeChanges => _codeResult?.Proposal.Changes.Count > 0;

    internal CodeRunResult? CodeResult
    {
        get => _codeResult;
        set
        {
            if (Set(ref _codeResult, value))
                Notify(nameof(HasCodeChanges));
        }
    }

    public ReplyState State
    {
        get => _state;
        set
        {
            if (!Set(ref _state, value))
                return;

            Notify(nameof(StateLabel));
            Notify(nameof(CanRetry));
            Notify(nameof(CanBookmark));
        }
    }

    [JsonIgnore]
    public bool CanRetry => !IsScheduleNote && ScheduledRunId == null && !IsCodeSuggestion && ArtifactEditId == null &&
        State is (ReplyState.Failed or ReplyState.Canceled);

    [JsonIgnore]
    public string DisplayModel => ModelLabel == "本地演示" ? "历史结果" : ModelLabel;

    [JsonIgnore]
    public string StateLabel => LabelFor(State);

    internal static string LabelFor(ReplyState state) => state switch
    {
        ReplyState.Running => "进行中",
        ReplyState.Failed => "失败",
        ReplyState.Canceled => "已停止",
        ReplyState.Skipped => "已跳过",
        ReplyState.Partial => "部分完成",
        _ => "已完成"
    };
}

public sealed class Conversation : ObservableModel
{
    private string _title = "新对话";
    private string _draft = "";
    private WorkflowKind? _draftWorkflow;
    private ChatTool _draftTool;

    [JsonIgnore]
    public ChatTool DraftTool { get => _draftTool; set => Set(ref _draftTool, value); }
    private bool _isSelected;
    private bool _isPinned;
    private string _sidebarLocation = "";

    public Guid Id { get; init; } = Guid.NewGuid();
    public string Title { get => _title; set => Set(ref _title, value); }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool IsPinned { get => _isPinned; set => Set(ref _isPinned, value); }
    public DateTimeOffset UpdatedAt { get; set; } = DateTimeOffset.Now;
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid? ProjectId { get; set; }
    [JsonIgnore] public string SidebarLocation { get => _sidebarLocation; internal set => Set(ref _sidebarLocation, value); }
    public Guid? ModelId { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ModelSelection? ModelSelection { get; set; }
    public ObservableCollection<ChatMessage> Messages { get; init; } = [];

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public PendingScheduleDraft? PendingSchedule { get; set; }

    [JsonIgnore]
    public string Draft { get => _draft; set => Set(ref _draft, value); }

    [JsonIgnore]
    public WorkflowKind? DraftWorkflow { get => _draftWorkflow; set => Set(ref _draftWorkflow, value); }

    [JsonIgnore]
    public ObservableCollection<TextAttachment> DraftAttachments { get; } = [];

    [JsonIgnore]
    public ObservableCollection<ImageAttachment> DraftImages { get; } = [];

    [JsonIgnore]
    public bool IsSelected { get => _isSelected; set => Set(ref _isSelected, value); }
}

public sealed record PendingScheduleDraft(string Prompt, string? Timing, WorkflowKind Workflow, IReadOnlyList<Guid> DocumentIds,
    bool WebSearch = false);

public sealed record TaskEntry(Conversation Conversation, ChatMessage Reply)
{
    public string Title => OfficeWorkflows.Get(Reply.Workflow ?? WorkflowKind.Document).Title;
}
