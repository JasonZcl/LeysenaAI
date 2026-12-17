using System.ComponentModel;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace LeysenaAI;

public partial class ArtifactPage : UserControl
{
    public static readonly DependencyProperty BatchVisibilityProperty = DependencyProperty.Register(nameof(BatchVisibility),
        typeof(Visibility), typeof(ArtifactPage), new PropertyMetadata(Visibility.Collapsed));
    public Visibility BatchVisibility
    {
        get => (Visibility)GetValue(BatchVisibilityProperty);
        private set => SetValue(BatchVisibilityProperty, value);
    }

    private sealed record Option(string Key, string Label);
    private sealed record Draft(int Version, string Body);
    private readonly Dictionary<string, Draft> _drafts = [];
    private WorkspaceSession? _workspace;
    private IReadOnlyList<ArtifactItem> _all = [];
    private ArtifactItem? _item;
    private CancellationTokenSource? _read;
    private string? _body;
    private bool _shown, _updating, _editing, _working;
    private int _version;

    private bool Batch => BatchVisibility == Visibility.Visible;
    private bool Trash => KeyOf(FolderFilter) == "trash";
    private string Folder => KeyOf(FolderFilter) is ['f', ':', ..] key ? key[2..] : "";
    private static string KeyOf(ComboBox box) => (box.SelectedItem as Option)?.Key ?? "";
    private static Visibility Show(bool condition) => condition ? Visibility.Visible : Visibility.Collapsed;

    public ArtifactPage()
    {
        InitializeComponent();
        DataContextChanged += (_, e) => Attach(e.NewValue as WorkspaceSession);
        Loaded += (_, _) => Attach(DataContext as WorkspaceSession);
        Unloaded += (_, _) => Attach(null);
    }

    private void Attach(WorkspaceSession? session)
    {
        if (ReferenceEquals(session, _workspace)) return;
        if (_workspace != null)
        {
            _workspace.PropertyChanged -= WorkspaceChanged;
            _workspace.ArtworkChanged -= ShelfChanged;
        }
        _workspace = session;
        if (session != null)
        {
            session.PropertyChanged += WorkspaceChanged;
            session.ArtworkChanged += ShelfChanged;
        }
        Navigate();
    }

    private void WorkspaceChanged(object? sender, PropertyChangedEventArgs e)
    {
        // Reply progress also raises the navigation properties. Only a real page
        // change should reset filters, the selected version or an open action.
        if (e.PropertyName == nameof(WorkspaceSession.ShowArtifacts) && _shown != (_workspace?.ShowArtifacts == true))
            Navigate();
        if (e.PropertyName == nameof(WorkspaceSession.IsIdle)) RefreshActions();
    }

    private void Navigate()
    {
        _shown = _workspace?.ShowArtifacts == true;
        if (!_working) Say("");
        if (_workspace?.ShowArtifacts == true)
        {
            var requested = _workspace.RequestedArtifactId;
            Rebuild(requested, clear: requested != null);
            if (_workspace.Catalog.Warning.Length > 0) Say(_workspace.Catalog.Warning);
            return;
        }
        _read?.Cancel();
        ReleaseViewer();
        SetExpanded(false);
        Dismiss();
        _updating = true;
        _all = [];
        Items.ItemsSource = null;
        _updating = false;
        _editing = false;
        _body = null;
        Markdown.ContentText = Editor.Text = "";
        Picture.Source = null;
        SetBatch(false);
    }

    private void ShelfChanged()
    {
        if (_workspace?.ShowArtifacts == true && !_working && !_editing) Rebuild();
    }

    private static void Populate(ComboBox box, IEnumerable<Option> options, string? key = null)
    {
        key ??= KeyOf(box);
        var values = options.ToArray();
        box.ItemsSource = values;
        box.SelectedItem = values.FirstOrDefault(o => o.Key == key) ?? values.FirstOrDefault();
    }

    private void Rebuild(string? select = null, bool clear = false, string? folderKey = null)
    {
        if (_workspace == null || !_workspace.ShowArtifacts) return;
        var selection = _all.Where(x => x.Selected).Select(x => x.Id).ToHashSet();
        _all = _workspace.BrowseArtifacts();
        foreach (var item in _all) item.Selected = selection.Contains(item.Id);
        _updating = true;
        var normal = _all.Where(x => !x.Info.Removed).ToArray();
        if (clear)
        {
            Query.Clear();
            folderKey = _all.Any(i => i.Id == select && i.Info.Removed) ? "trash" : "";
        }
        var folders = new List<Option> { new("", $"全部成果  {normal.Length}"),
            new("star", $"我的收藏  {normal.Count(i => i.Favorite)}"), new("unfiled", "未分类") };
        folders.AddRange(_workspace.Catalog.Folders.Select(name => new Option("f:" + name, name)));
        folders.Add(new Option("trash", $"回收站  {_all.Count - normal.Length}"));
        Populate(FolderFilter, folders, folderKey);
        var initial = clear ? "" : null;
        Populate(KindFilter, [new("", "全部类型"), new("Document", "文档"), new("Word", "Word"),
            new("Sheet", "Excel / 表格"), new("Presentation", "PPT / 演示"), new("Pdf", "PDF"), new("Picture", "图片"),
            new("Code", "代码"), new("Bookmark", "收藏回复"), new("File", "其他文件")], initial);
        Populate(ProjectFilter, new[] { new Option("", "全部项目"), new("none", "未关联项目") }.Concat(
            _workspace.Projects.Select(p => new Option(p.Id.ToString(), p.Name))), initial);
        Populate(ChatFilter, new[] { new Option("", "全部会话") }.Concat(_all.Select(x => x.Entry.Conversation)
            .DistinctBy(c => c.Id).Select(c => new Option(c.Id.ToString(), c.Title))), initial);
        Populate(ModelFilter, new[] { new Option("", "全部模型") }.Concat(_all.Select(i => i.Model)
            .Where(m => !string.IsNullOrEmpty(m)).Distinct(StringComparer.OrdinalIgnoreCase).Order().Select(m => new Option(m, m))), initial);
        Populate(DateFilter, [new("", "全部日期"), new("1", "今天"), new("7", "最近 7 天"), new("30", "最近 30 天"),
            new("90", "最近 90 天"), .. _all.Select(i => i.CreatedAt.LocalDateTime.ToString("yyyy-MM")).Distinct()
                .OrderDescending().Select(month => new Option(month, month))], initial);
        _updating = false;
        ApplyFilter(select ?? _item?.Id);
    }

    private void Filter_Changed(object sender, SelectionChangedEventArgs e) => ApplyFilter();

    private void Query_Changed(object sender, TextChangedEventArgs e)
    {
        ClearQuery.Visibility = Show(Query.Text.Length > 0);
        QueryHint.Visibility = Show(Query.Text.Length == 0);
        ApplyFilter();
    }

    private void ApplyFilter(string? select = null)
    {
        if (_updating || _workspace?.ShowArtifacts != true) return;
        Dismiss();
        var keyword = Query.Text.Trim();
        var folder = KeyOf(FolderFilter);
        var kind = KeyOf(KindFilter);
        var project = KeyOf(ProjectFilter);
        var chat = KeyOf(ChatFilter);
        var model = KeyOf(ModelFilter);
        var date = KeyOf(DateFilter);
        var advanced = new[] { project, chat, model, date }.Count(f => f.Length != 0);
        var filtered = advanced > 0 || keyword.Length != 0 || folder.Length != 0 || kind.Length != 0;
        bool Matches(ArtifactItem item)
        {
            if (item.Info.Removed != Trash || !item.Matches(keyword)) return false;
            if (folder == "star" && !item.Favorite || folder == "unfiled" && item.Folder != "" ||
                folder.StartsWith("f:", StringComparison.Ordinal) && item.Folder != Folder) return false;
            if (kind != "" && kind != item.Kind.ToString()) return false;
            var owner = item.Entry.Conversation;
            if (project != "" && project != (item.Project.Length == 0 ? "none" : owner.ProjectId.ToString())) return false;
            if (chat != "" && chat != owner.Id.ToString()) return false;
            if (model != "" && !model.Equals(item.Model, StringComparison.OrdinalIgnoreCase)) return false;
            if (date.Length == 0) return true;
            var day = item.CreatedAt.LocalDateTime.Date;
            return int.TryParse(date, out var days) ? day >= DateTime.Today.AddDays(1 - days) && day <= DateTime.Today :
                day.ToString("yyyy-MM") == date;
        }

        var matches = _all.Where(Matches).ToArray();
        FilterCaption.Text = advanced == 0 ? "筛选" : $"筛选 {advanced}";
        Reset.Visibility = Show(filtered);
        RenameFolder.IsEnabled = DeleteFolder.IsEnabled = Folder.Length != 0;
        Counter.Text = $"{matches.Length} 项";
        Empty.Visibility = Show(matches.Length == 0);
        ContentArea.Visibility = Show(matches.Length != 0);
        EmptyTitle.Text = filtered ? Trash ? "回收站里没有匹配的成果" : "没有匹配的成果" : "在这里找到你的第一份成果";
        EmptyTip.Text = filtered ? "试试其他关键词或清除筛选。" : "生成的文档、图片、代码和分析文件会自动收录。点击回复下方的「收藏」也能保存重要内容。";
        EmptyAction.Content = filtered ? "清除筛选" : "生成文档";
        _updating = true;
        Items.ItemsSource = matches;
        Items.SelectedItem = matches.FirstOrDefault(x => x.Id == (select ?? _item?.Id)) ?? matches.FirstOrDefault();
        _updating = false;
        if (Items.SelectedItem != null) Items.ScrollIntoView(Items.SelectedItem);
        UpdateBatch();
        SelectItem(Items.SelectedItem as ArtifactItem);
    }

    private void Item_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (!_updating) SelectItem(Items.SelectedItem as ArtifactItem);
    }

    private void SelectItem(ArtifactItem? item)
    {
        _read?.Cancel();
        Dismiss();
        var same = item != null && _item?.Id == item.Id;
        if (!same) SetExpanded(false);
        _item = item;
        _editing = false;
        _body = null;
        if (item == null)
        {
            ReleaseViewer();
            Picture.Source = null;
            Markdown.ContentText = Editor.Text = "";
            return;
        }
        Title.Text = item.DisplayName;
        Title.ToolTip = item.Name;
        SourceLabel.Text = SourceInfo(item);
        SourceLabel.ToolTip = SourceLabel.Text;
        Favorite.ToolTip = item.Favorite ? "取消收藏" : "加入收藏";
        Favorite.SetResourceReference(ForegroundProperty, item.Favorite ? "AccentBrush" : "MutedBrush");
        Favorite.SetResourceReference(BackgroundProperty, item.Favorite ? "AccentLightBrush" : "SurfaceBrush");
        _updating = true;
        if (item.LegacyDocument)
        {
            var formats = OfficeFileType.All.Select(f => new Option(f.Extension, f.AppName + " 预览"))
                .Append(new Option(item.Extension, "原文预览"));
            Populate(ViewFormat, formats, same ? KeyOf(ViewFormat) : item.DocumentPreviewFormat());
        }
        var versions = Enumerable.Range(1, item.VersionCount).Reverse().Select(number =>
        {
            var when = number == 1 ? item.CreatedAt : item.Info.Revisions[number - 2].CreatedAt;
            return new Option(number.ToString(), number == item.VersionCount ? $"V{number} · 最新" : $"V{number} · {when.LocalDateTime:MM/dd}");
        });
        var chosen = !item.Info.Removed && _drafts.TryGetValue(item.Id, out var draft) ? draft.Version : item.VersionCount;
        Populate(Versions, versions, chosen.ToString());
        _updating = false;
        _ = LoadPreviewAsync();
    }

    private static string SourceInfo(ArtifactItem item) =>
        item.Folder.Length == 0 ? item.Description : $"{item.Folder}   ·   {item.Description}";

    private void Version_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (_updating || _item == null) return;
        Dismiss();
        _ = LoadPreviewAsync();
    }

    private async Task LoadPreviewAsync(bool fetch = false)
    {
        if (_item is not { } item || _workspace == null || !int.TryParse(KeyOf(Versions), out _version)) return;
        _read?.Cancel();
        using var reading = new CancellationTokenSource();
        _read = reading;
        var token = reading.Token;
        var version = _version;
        _body = null;
        _editing = false;
        ReleaseViewer();
        Picture.Source = null;
        Markdown.ContentText = Editor.Text = "";
        PreviewScroll.Visibility = Picture.Visibility = Editor.Visibility = Fetch.Visibility = Visibility.Collapsed;
        Placeholder.Visibility = Visibility.Visible;
        PreviewHint.Text = "正在读取…";
        RefreshActions();
        try
        {
            if (!fetch && version == 1 && item.Remote != null && !_workspace.Catalog.IsCached(item.Id))
            {
                PreviewHint.Text = "这是模型生成的云端文件。首次读取会使用原连接，下载后可离线查看。";
                Fetch.Visibility = Visibility.Visible;
                return;
            }
            if (item.Picture)
            {
                var data = await _workspace.ReadOriginalAsync(item, token);
                var image = await WorkspaceSession.DecodeArtifactImageAsync(data, token);
                if (token.IsCancellationRequested) return;
                Picture.Source = image;
                Picture.Visibility = Visibility.Visible;
            }
            else if (PreviewExtension(item) is { } extension)
            {
                await ShowFileAsync(_workspace, item, version, extension, token);
                if (token.IsCancellationRequested) return;
            }
            else
            {
                var text = await _workspace.ReadArtifactTextAsync(item, version, token);
                if (token.IsCancellationRequested) return;
                _body = text;
                if (!item.Info.Removed && _drafts.TryGetValue(item.Id, out var draft) && draft.Version == version)
                    BeginEdit(draft.Body);
                else if (item.Kind is ArtifactKind.Bookmark or ArtifactKind.Document && text.Length <= 64000)
                {
                    Markdown.ContentText = text;
                    PreviewScroll.Visibility = Visibility.Visible;
                    PreviewScroll.ScrollToTop();
                }
                else ShowText(text, readOnly: true);
            }
            Placeholder.Visibility = Visibility.Collapsed;
        }
        catch (OperationCanceledException) { if (!token.IsCancellationRequested) PreviewHint.Text = "下载超时，请重试。"; }
        catch (Exception e) when (ArtifactErrors.Expected(e))
        {
            if (token.IsCancellationRequested) return;
            PreviewHint.Text = ArtifactErrors.Describe(e);
            Fetch.Visibility = Show(item.Remote != null && !_workspace.Catalog.IsCached(item.Id));
        }
        finally
        {
            if (_read == reading) { _read = null; RefreshActions(); }
        }
    }

    private void ShowText(string text, bool readOnly)
    {
        ReleaseViewer();
        PreviewScroll.Visibility = Visibility.Collapsed;
        Editor.Visibility = Visibility.Visible;
        Editor.IsReadOnly = readOnly;
        Editor.FontFamily = _item?.Kind is ArtifactKind.Code or ArtifactKind.Sheet ?
            new FontFamily("Cascadia Mono, Consolas, Microsoft YaHei UI") : FontFamily;
        Editor.Text = text;
        Editor.CaretIndex = 0;
        Editor.ScrollToHome();
    }

    private void RefreshActions()
    {
        Folders.IsEnabled = BatchToggle.IsEnabled = !_working;
        if (_item is not { } item) return;
        var mutable = !item.Info.Removed && !_editing && !Batch;
        var canEdit = mutable && _read == null && _body != null;
        Favorite.IsEnabled = More.IsEnabled = Undelete.IsEnabled = Edit.IsEnabled =
            RestoreVersion.IsEnabled = Save.IsEnabled = !_working;
        Favorite.Visibility = More.Visibility = Show(mutable);
        Expand.Visibility = Show(!Batch);
        ViewFormat.Visibility = Show(item.LegacyDocument && !_editing);
        ViewFormat.IsEnabled = !_working;
        OpenOriginal.Visibility = Show(item.LocalOfficeFile && _version == 1 && !_editing && !Batch &&
            _workspace != null && File.Exists(_workspace.OfficePath(item.Entry.Reply.Artifact!)));
        Edit.Content = item.LocalOfficeFile || item.LegacyDocument || item.Kind is ArtifactKind.Word or ArtifactKind.Sheet
            or ArtifactKind.Presentation or ArtifactKind.Pdf ? "编辑正文" : "编辑";
        Undelete.Visibility = Show(item.Info.Removed && !Batch);
        Edit.Visibility = Show(canEdit);
        Revise.Visibility = Show(canEdit || mutable && Picture.Source != null);
        Revise.IsEnabled = !_working && _workspace?.IsIdle == true;
        AddToLibrary.IsEnabled = _body != null;
        AddToProject.Visibility = Show(_body != null && _workspace?.FindProject(item.Entry.Conversation.ProjectId) != null);
        Save.Visibility = CancelEdit.Visibility = Show(_editing);
        RestoreVersion.Visibility = Show(canEdit && _version != item.VersionCount);
        Versions.IsEnabled = !_editing && !_working;
        Export.Visibility = Show(!_editing && !Batch);
        Export.IsEnabled = !_working;
    }

    private void ClearQuery_Click(object sender, RoutedEventArgs e) { Query.Clear(); Query.Focus(); }
    private void Filters_Click(object sender, RoutedEventArgs e) => Filters.Visibility = Show(Filters.Visibility != Visibility.Visible);
    private void Reset_Click(object sender, RoutedEventArgs e) => Rebuild(clear: true);
    private void Fetch_Click(object sender, RoutedEventArgs e) => _ = LoadPreviewAsync(fetch: true);

    private void Empty_Click(object sender, RoutedEventArgs e)
    {
        if (Reset.IsVisible) Rebuild(clear: true);
        else if (_workspace?.IsIdle == true)
        {
            _workspace.NewConversation();
            _workspace.UseWorkflow(WorkflowKind.Document);
            (Window.GetWindow(this) as MainWindow)?.FocusDraft();
        }
    }

    private void Menu_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { ContextMenu: { } menu } button) return;
        menu.PlacementTarget = button;
        menu.IsOpen = true;
    }

    private void Source_Click(object sender, RoutedEventArgs e)
    {
        if (_item != null && Window.GetWindow(this) is MainWindow main) main.OpenTaskConversation(_item.Entry);
    }

    private void Say(string text)
    {
        Feedback.Text = text;
        Feedback.ToolTip = text;
        Feedback.Visibility = Show(text.Length > 0);
    }
}
