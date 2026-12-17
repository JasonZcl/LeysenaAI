using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;

namespace LeysenaAI;

public partial class CodeReviewWindow : Window
{
    private readonly CodeProject _project;
    private readonly HashSet<string> _applied;
    private bool _readOnly;
    private bool _writing;
    private bool _closeAfterWriting;

    internal CodeReviewWindow(CodeProject project, CodeProposal proposal, HashSet<string> applied)
    {
        _project = project;
        _applied = applied;
        InitializeComponent();
        SummaryBox.Text = proposal.Summary;
        ChangesBox.ItemsSource = proposal.Changes;
        ChangesBox.SelectedIndex = 0;
    }

    private void Change_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (ChangesBox.SelectedItem is not CodeFileChange change)
            return;
        BeforeBox.Text = change.Source.Text;
        AfterBox.Text = change.Result;
        var diff = new FlowDocument { PagePadding = new Thickness(10), LineHeight = 19 };
        foreach (var replacement in change.Replacements)
        {
            AddLine($"第 {replacement.Line} 行", "AccentBrush", 8);
            if (replacement.Before.Length > 0)
            {
                foreach (var line in replacement.Before.Split('\n'))
                    AddLine("− " + line, "ErrorBrush");
            }
            if (replacement.After.Length > 0)
            {
                foreach (var line in replacement.After.Split('\n'))
                    AddLine("+ " + line, "SuccessBrush");
            }
        }
        DiffBox.Document = diff;
        RefreshButtons(change);
        Status.Text = _applied.Contains(change.Source.Path) ? "当前文件已应用。" : "";

        void AddLine(string text, string brush, int top = 0)
        {
            var paragraph = new Paragraph(new Run(text)) { Margin = new Thickness(0, top, 0, 0) };
            paragraph.SetResourceReference(TextElement.ForegroundProperty, brush);
            diff.Blocks.Add(paragraph);
        }
    }

    private async void Apply_Click(object sender, RoutedEventArgs e) => await WriteAsync(undo: false);
    private async void Undo_Click(object sender, RoutedEventArgs e) => await WriteAsync(undo: true);

    internal void MakeReadOnly()
    {
        _readOnly = true;
        ApplyButton.Visibility = UndoButton.Visibility = Visibility.Collapsed;
    }

    private async Task WriteAsync(bool undo)
    {
        if (_readOnly || _writing || ChangesBox.SelectedItem is not CodeFileChange change || _applied.Contains(change.Source.Path) != undo)
            return;
        _writing = true;
        RefreshButtons(change);
        try
        {
            await Task.Run(() => _project.Apply(change, undo));
            if (undo)
                _applied.Remove(change.Source.Path);
            else
                _applied.Add(change.Source.Path);
            Status.Text = undo ? "已恢复当前文件。" : "已写回当前文件。";
        }
        catch (InvalidDataException error)
        {
            Status.Text = error.Message;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Status.Text = "无法写入文件，请检查文件是否被占用以及目录权限。";
        }
        finally
        {
            _writing = false;
            RefreshButtons(change);
            if (_closeAfterWriting)
                Close();
        }
    }

    private void RefreshButtons(CodeFileChange change)
    {
        var applied = _applied.Contains(change.Source.Path);
        ChangesBox.IsEnabled = !_writing;
        ApplyButton.IsEnabled = !_writing && !applied;
        UndoButton.IsEnabled = !_writing && applied;
    }

    protected override void OnClosing(System.ComponentModel.CancelEventArgs e)
    {
        base.OnClosing(e);
        if (_writing)
        {
            _closeAfterWriting = true;
            e.Cancel = true;
        }
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Close();
}
