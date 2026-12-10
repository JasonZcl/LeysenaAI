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

public enum WorkflowKind { Document, Meeting, Summary, Weekly }

public enum ReplyState { Complete, Running, Failed, Canceled }

public enum StepState { Waiting, Running, Complete, Failed, Canceled }

public sealed record TextAttachment(string Name, string Text);

public sealed record WorkArtifact(Guid Id, string FileName);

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
    private WorkArtifact? _artifact;

    public bool IsUser { get; init; }
    public string ModelLabel { get; init; } = "";
    public Guid? ScheduledRunId { get; init; }
    public DateTimeOffset CreatedAt { get; init; } = DateTimeOffset.Now;
    public WorkflowKind? Workflow { get; init; }
    public IReadOnlyList<TextAttachment> Attachments { get; init; } = [];
    public IReadOnlyList<WorkStep> Steps { get; init; } = [];

    public string Text { get => _text; set => Set(ref _text, value); }
    public string Notice { get => _notice; set => Set(ref _notice, value); }
    public WorkArtifact? Artifact { get => _artifact; set => Set(ref _artifact, value); }

    public ReplyState State
    {
        get => _state;
        set
        {
            if (!Set(ref _state, value))
                return;

            Notify(nameof(StateLabel));
            Notify(nameof(CanRetry));
        }
    }

    [JsonIgnore]
    public bool CanRetry => State is ReplyState.Failed or ReplyState.Canceled;

    [JsonIgnore]
    public string DisplayModel => ModelLabel == "本地演示" ? "历史结果" : ModelLabel;

    [JsonIgnore]
    public string StateLabel => State switch
    {
        ReplyState.Running => "进行中",
        ReplyState.Failed => "失败",
        ReplyState.Canceled => "已停止",
        _ => "已完成"
    };
}

public sealed class Conversation : ObservableModel
{
    private string _title = "新对话";
    private string _draft = "";
    private WorkflowKind? _draftWorkflow;
    private bool _isSelected;

    public Guid Id { get; init; } = Guid.NewGuid();
    public string Title { get => _title; set => Set(ref _title, value); }
    public DateTimeOffset UpdatedAt { get; set; } = DateTimeOffset.Now;
    public Guid? ModelId { get; set; }
    public ObservableCollection<ChatMessage> Messages { get; init; } = [];

    [JsonIgnore]
    public string Draft { get => _draft; set => Set(ref _draft, value); }

    [JsonIgnore]
    public WorkflowKind? DraftWorkflow { get => _draftWorkflow; set => Set(ref _draftWorkflow, value); }

    [JsonIgnore]
    public ObservableCollection<TextAttachment> DraftAttachments { get; } = [];

    [JsonIgnore]
    public bool IsSelected { get => _isSelected; set => Set(ref _isSelected, value); }
}

public sealed record TaskEntry(Conversation Conversation, ChatMessage Reply)
{
    public string Title => OfficeWorkflows.Get(Reply.Workflow ?? WorkflowKind.Document).Title;
}
