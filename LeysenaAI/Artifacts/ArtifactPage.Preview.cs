using System.IO;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;

namespace LeysenaAI;

public partial class ArtifactPage
{
    private bool _expanded;
    private bool _filtersVisible;

    private void SetExpanded(bool expanded)
    {
        if (_expanded == expanded) return;
        _expanded = expanded;
        if (expanded) _filtersVisible = Filters.IsVisible;
        ShelfHeading.Visibility = ShelfFilters.Visibility = ListPane.Visibility = Show(!expanded);
        Filters.Visibility = Show(!expanded && _filtersVisible);
        Grid.SetColumn(PreviewPane, expanded ? 0 : 2);
        Grid.SetColumnSpan(PreviewPane, expanded ? 3 : 1);
        ExpandIcon.SetResourceReference(ContentControl.ContentProperty, expanded ? "ShrinkShape" : "ExpandShape");
        Expand.ToolTip = expanded ? "退出放大（Esc）" : "放大预览";
        AutomationProperties.SetName(Expand, (string)Expand.ToolTip);
    }

    private void Expand_Click(object sender, RoutedEventArgs e) => SetExpanded(!_expanded);

    private void OpenOriginal_Click(object sender, RoutedEventArgs e)
    {
        if (_item is { LocalOfficeFile: true, Entry.Reply.Artifact: { } original } && _version == 1 && !_editing)
            (Window.GetWindow(this) as MainWindow)?.OpenOfficeOriginal(original);
    }

    private void ViewFormat_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (_updating || _editing || _item?.LegacyDocument != true) return;
        Dismiss();
        _ = LoadPreviewAsync();
    }

    private string? PreviewExtension(ArtifactItem item)
    {
        var extension = item.LegacyDocument ? KeyOf(ViewFormat) : ArtifactExport.Extensions(item, _version)[0];
        return extension is ".docx" or ".xlsx" or ".csv" or ".tsv" or ".pptx" or ".pdf" ? extension : null;
    }

    private void ReleaseViewer()
    {
        FilePreview.Visibility = Visibility.Collapsed;
        if (FilePreview.Content is IDisposable viewer) viewer.Dispose();
        FilePreview.Content = null;
    }

    private async Task ShowFileAsync(WorkspaceSession workspace, ArtifactItem item, int version, string extension,
        CancellationToken token)
    {
        // The editor works on the text source. The viewer uses the same bytes as
        // export, including the original V1 package and regenerated revisions.
        if (version > 1 || item.OriginalText != null)
        {
            var source = await workspace.ReadArtifactTextAsync(item, version, token);
            token.ThrowIfCancellationRequested();
            _body = source;
        }
        var data = await ArtifactExport.BytesAsync(workspace, item, version, extension, token, _body);
        token.ThrowIfCancellationRequested();
        if (_body == null)
        {
            // Remote scans and image-only decks may have no editable text at all.
            try
            {
                var source = await Task.Run(() => ArtifactFormats.Preview(item.OriginalName, data), token);
                token.ThrowIfCancellationRequested();
                _body = source;
            }
            catch (InvalidDataException) { }
        }
        token.ThrowIfCancellationRequested();
        if (_body != null && !item.Info.Removed && _drafts.TryGetValue(item.Id, out var draft) && draft.Version == version)
        {
            BeginEdit(draft.Body);
            return;
        }

        UserControl viewer = extension switch
        {
            ".docx" => new WordViewer(),
            ".pptx" => new SlideViewer(),
            ".pdf" => new PdfViewer(),
            ".xlsx" or ".csv" or ".tsv" => new SpreadsheetViewer(),
            _ => throw new InvalidDataException("此文件格式暂时无法预览。")
        };
        try
        {
            await (viewer switch
            {
                WordViewer word => word.LoadAsync(data, token),
                SlideViewer slides => slides.LoadAsync(data, token),
                PdfViewer pdf => pdf.LoadAsync(data, token),
                SpreadsheetViewer grid => grid.LoadAsync(data, extension, token),
                _ => throw new InvalidOperationException()
            });
            token.ThrowIfCancellationRequested();
            FilePreview.Content = viewer;
            FilePreview.Visibility = Visibility.Visible;
        }
        catch
        {
            (viewer as IDisposable)?.Dispose();
            throw;
        }
    }
}
