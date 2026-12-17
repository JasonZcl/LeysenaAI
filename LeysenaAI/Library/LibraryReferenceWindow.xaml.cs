using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;

namespace LeysenaAI;

public partial class LibraryReferenceWindow : Window
{
    private sealed class Choice(LibraryDocument document, bool alreadyAttached) : ObservableModel
    {
        private bool _isPicked;
        private bool _canPick;

        public LibraryDocument Document { get; } = document;
        public bool AlreadyAttached { get; } = alreadyAttached;
        public bool IsPicked { get => _isPicked; set => Set(ref _isPicked, value); }
        public bool CanPick { get => _canPick; set => Set(ref _canPick, value); }
    }

    private readonly Choice[] _choices;
    private readonly ListCollectionView _results;
    private readonly int _draftCount;
    private readonly long _draftLength;
    private string _term = "";

    internal LibraryReferenceWindow(IEnumerable<LibraryDocument> documents, Conversation draft)
    {
        _draftCount = draft.DraftAttachments.Count;
        _draftLength = draft.Draft.Trim().Length + draft.DraftAttachments.Sum(attachment => (long)attachment.Text.Length);
        var attached = draft.DraftAttachments;
        _choices = documents.Select(document => new Choice(document, attached.Any(attachment =>
            attachment.Name == document.Name && attachment.Text == document.Text))).ToArray();

        InitializeComponent();
        _results = new ListCollectionView(_choices)
        {
            Filter = item => item is Choice choice && choice.Document.Matches(_term)
        };
        DocumentsList.ItemsSource = _results;
        DocumentsList.SelectedIndex = 0;
        DocumentsList.SelectionChanged += (_, _) => PreviewScroll.ScrollToTop();
        SearchBox.TextChanged += Search_Changed;
        Loaded += (_, _) => SearchBox.Focus();

        foreach (var choice in _choices)
        {
            choice.PropertyChanged += (_, change) =>
            {
                if (change.PropertyName == nameof(Choice.IsPicked))
                {
                    if (choice.IsPicked && _results.Contains(choice))
                        DocumentsList.SelectedItem = choice;
                    RefreshSelection();
                }
            };
        }
        RefreshSelection();
    }

    internal IReadOnlyList<LibraryDocument> SelectedDocuments { get; private set; } = [];

    private void Search_Changed(object sender, TextChangedEventArgs e)
    {
        _term = SearchBox.Text.Trim();
        var preview = DocumentsList.SelectedItem;
        _results.Refresh();
        if (preview != null && _results.Contains(preview))
            DocumentsList.SelectedItem = preview;
        else
            DocumentsList.SelectedIndex = _results.IsEmpty ? -1 : 0;
    }

    private void RefreshSelection()
    {
        var picked = _choices.Where(choice => choice.IsPicked).ToArray();
        var remaining = TextAttachments.MaxCount - _draftCount - picked.Length;
        foreach (var choice in _choices)
            choice.CanPick = !choice.AlreadyAttached && (choice.IsPicked || remaining > 0);

        var issue = TextAttachments.GetRequestLimitIssue(_draftCount + picked.Length,
            _draftLength + picked.Sum(choice => (long)choice.Document.Text.Length));
        SelectionStatus.Text = issue ?? (remaining == 0 && picked.Length == 0
            ? "本轮资料已满，请先在输入框移除一份资料。"
            : $"已选 {picked.Length} 份 · 还可选 {remaining} 份");
        SelectionStatus.SetResourceReference(TextBlock.ForegroundProperty, issue == null ? "MutedBrush" : "ErrorBrush");
        AddButton.IsEnabled = picked.Length > 0 && issue == null;
    }

    private void Add_Click(object sender, RoutedEventArgs e)
    {
        SelectedDocuments = _choices.Where(choice => choice.IsPicked).Select(choice => choice.Document).ToArray();
        DialogResult = true;
    }
}
