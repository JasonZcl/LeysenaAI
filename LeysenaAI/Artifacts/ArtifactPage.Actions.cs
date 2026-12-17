using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media.Imaging;

namespace LeysenaAI;

public partial class ArtifactPage
{
    private string _action = "";
    private ModelSettings? _revisionModel;
    private ArtifactItem[] _targets = [];
    private ArtifactItem[] Checked => Items.Items.OfType<ArtifactItem>().Where(x => x.Selected).ToArray();

    private void Action_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace == null || _working || sender is not FrameworkElement { Tag: string action }) return;
        var batch = sender == BatchRemove || sender == BatchMove || sender == BatchRename;
        _targets = batch ? Checked : _item == null ? [] : [_item];
        if (action is "Rename" or "Move" or "Remove" or "AI" && _targets.Length == 0) return;
        _action = action;
        var multiple = _targets.Length > 1;
        var count = _targets.Length;
        var (label, initial, hint, confirm) = action switch
        {
            "CreateFolder" => ("新建文件夹", "", "文件夹用于整理成果，不会移动原文件。", "创建"),
            "RenameFolder" => ("重命名文件夹", Folder, "", "保存"),
            "DeleteFolder" => ("移除文件夹", "", $"移除「{Folder}」后，里面的成果会回到未分类。", "移除"),
            "Rename" when multiple => ("批量重命名", "", $"共 {count} 项，按列表顺序添加序号，保留各自的扩展名。", "保存"),
            "Rename" => ("重命名", Path.GetFileNameWithoutExtension(_targets[0].Name),
                $"文件类型保持不变  {_targets[0].Extension}", "保存"),
            "Move" => ("移动到", "", $"将 {count} 项成果移入所选文件夹。", "移动"),
            "Remove" => ("移到回收站", "", $"将 {count} 项成果移到回收站，原会话、项目文件和版本仍会保留。", "确认移入"),
            _ => ("AI 修改", "", AiHint(_targets[0]), "开始修改")
        };
        ActionLabel.Text = label;
        ActionHint.Text = hint;
        ActionHint.Visibility = Show(hint.Length != 0);
        ApplyAction.Content = confirm;
        ActionBar.Visibility = Visibility.Visible;
        ActionInput.Visibility = Show(action is not ("Move" or "Remove" or "DeleteFolder"));
        ActionInput.MaxLength = action == "AI" ? 5000 : 160;
        ActionInput.AcceptsReturn = action == "AI";
        ActionInput.Text = initial;
        Destination.Visibility = Show(action == "Move");
        if (action == "Move")
        {
            Populate(Destination, new[] { new Option("", "未分类") }.Concat(
                _workspace.Catalog.Folders.Select(name => new Option(name, name))), _targets[0].Folder);
            Destination.Focus();
        }
        else if (ActionInput.Visibility == Visibility.Visible)
        {
            ActionInput.Focus();
            ActionInput.SelectAll();
        }
        else ApplyAction.Focus();
    }

    private string AiHint(ArtifactItem item)
    {
        var model = _revisionModel = _workspace!.ArtifactModel(item);
        if (item.Picture) return "输入图片修改要求。原图保留，编辑结果会作为新图保存到原会话和成果库。";
        var target = model.IsAvailable ? model.Model : "原会话所选模型";
        return $"将 V{_version} 正文和要求发送给 {target}，结果保存为新版本，并保留在原对话。";
    }

    private void Dismiss()
    {
        _action = "";
        _revisionModel = null;
        _targets = [];
        ActionBar.Visibility = Visibility.Collapsed;
        ActionInput.Clear();
    }

    private void Dismiss_Click(object sender, RoutedEventArgs e) => Dismiss();

    private void ActionInput_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter || Keyboard.Modifiers == ModifierKeys.Shift) return;
        e.Handled = true;
        Apply_Click(ApplyAction, new RoutedEventArgs());
    }

    private void Page_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.S && Keyboard.Modifiers == ModifierKeys.Control && _editing)
        {
            e.Handled = true;
            Save_Click(Save, new RoutedEventArgs());
        }
        else if (e.Key == Key.Escape && _action.Length != 0)
        {
            Dismiss();
            e.Handled = true;
        }
        else if (e.Key == Key.Escape && _expanded)
        {
            SetExpanded(false);
            e.Handled = true;
        }
    }

    private async void Apply_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace == null || _working || _action.Length == 0) return;
        var catalog = _workspace.Catalog;
        var input = ActionInput.Text.Trim();
        var targets = _targets;
        var ids = targets.Select(i => i.Id).ToArray();
        var current = _item?.Id;
        string? folderKey = null;
        string done;
        try
        {
            switch (_action)
            {
                case "CreateFolder":
                    catalog.CreateFolder(input);
                    done = $"已创建「{input}」。选中成果后可使用「移动到文件夹」。";
                    break;
                case "RenameFolder":
                    catalog.RenameFolder(Folder, input);
                    folderKey = "f:" + input.Normalize();
                    done = "文件夹已重命名。";
                    break;
                case "DeleteFolder":
                    catalog.DeleteFolder(Folder);
                    folderKey = "";
                    done = "文件夹已移除，原有成果已移回未分类。";
                    break;
                case "Rename":
                    if (input.Length == 0) throw new AssistantException("请输入成果名称。");
                    var names = new Dictionary<string, string>();
                    for (var n = 0; n < targets.Length; n++)
                    {
                        var extension = targets[n].Extension;
                        var basename = extension.Length > 0 && input.EndsWith(extension, StringComparison.OrdinalIgnoreCase)
                            ? input[..^extension.Length] : input;
                        if (string.IsNullOrWhiteSpace(basename)) throw new AssistantException("请输入成果名称。");
                        names[ids[n]] = basename + (ids.Length > 1 ? $" {n + 1:D2}" : "") + extension;
                    }
                    catalog.RenameMany(names);
                    done = $"已重命名 {ids.Length} 项成果。";
                    break;
                case "Move":
                    var destination = KeyOf(Destination);
                    catalog.Move(ids, destination);
                    folderKey = destination.Length == 0 ? "unfiled" : "f:" + destination;
                    done = $"已移动 {ids.Length} 项成果。";
                    break;
                case "Remove":
                    catalog.Remove(ids);
                    done = $"已将 {ids.Length} 项成果移到回收站，可在回收站还原。";
                    break;
                case "AI":
                    if (input.Length == 0) throw new AssistantException("请输入修改要求。");
                    if (targets[0] != _item || (_body == null && Picture.Source == null)) return;
                    if (_revisionModel != _workspace.ArtifactModel(targets[0]))
                    {
                        ActionHint.Text = AiHint(targets[0]);
                        Say("原对话的模型已变化，请核对后重新提交。");
                        return;
                    }
                    _working = true;
                    ApplyAction.IsEnabled = false;
                    ApplyAction.Content = "修改中…";
                    DismissAction.Content = "收起";
                    ActionInput.IsReadOnly = true;
                    RefreshActions();
                    Say("正在修改，可在任务中心查看进度或停止。");
                    try
                    {
                        await _workspace.ReviseArtifactAsync(targets[0], _body ?? "", input, Picture.Source as BitmapSource);
                    }
                    finally
                    {
                        _working = false;
                        ApplyAction.IsEnabled = true;
                        ApplyAction.Content = "开始修改";
                        DismissAction.Content = "取消";
                        ActionInput.IsReadOnly = false;
                        RefreshActions();
                    }
                    if (_workspace?.ShowArtifacts != true) { Say(""); return; }
                    Rebuild(_item?.Id);
                    Say(targets[0].Picture ? "已保存新图片。" : $"《{targets[0].Name}》的 AI 修改已保存为新版本。");
                    return;
                default: return;
            }
            Dismiss();
            SetBatch(false);
            _workspace.NotifyArtifactChanges(targets);
            Rebuild(current, folderKey: folderKey);
            Say(done);
        }
        catch (Exception error) when (ArtifactErrors.Expected(error))
        {
            var message = ArtifactErrors.Describe(error);
            if (_workspace?.ShowArtifacts == true) Say(message);
            else if (_workspace != null) _workspace.Notice = message;
        }
    }

    private void Change(Action<ArtifactCatalog> operation, ArtifactItem[] affected, string notice)
    {
        if (_workspace == null || _working) return;
        try
        {
            operation(_workspace.Catalog);
            SetBatch(false);
            _workspace.NotifyArtifactChanges(affected);
            Say(notice);
        }
        catch (Exception error) when (ArtifactErrors.Expected(error)) { Say(ArtifactErrors.Describe(error)); }
    }

    private void Favorite_Click(object sender, RoutedEventArgs e)
    {
        if (_item is not { } item) return;
        Change(c => c.SetFavorite(item.Id, !item.Favorite), [item], item.Favorite ? "已取消收藏。" : "已加入我的收藏。");
    }

    private void Undelete_Click(object sender, RoutedEventArgs e)
    {
        var targets = Batch ? Checked : _item == null ? [] : [_item];
        if (targets.Length == 0) return;
        Change(c => c.Restore(targets.Select(x => x.Id).ToArray()), targets, $"已还原 {targets.Length} 项成果。");
    }

    private void SetBatch(bool active)
    {
        BatchVisibility = Show(active);
        BatchBar.Visibility = Show(active);
        BatchToggle.Content = active ? "完成" : "批量管理";
        if (!active) foreach (var item in _all) item.Selected = false;
        UpdateBatch();
        RefreshActions();
    }

    private void Batch_Click(object sender, RoutedEventArgs e)
    {
        Dismiss();
        SetBatch(!Batch);
    }

    private void UpdateBatch()
    {
        if (!Batch) return;
        var count = Checked.Length;
        BatchCount.Text = $"已选 {count} 项";
        SelectAll.IsChecked = count > 0 && count == Items.Items.Count;
        BatchActions.IsEnabled = count != 0 && !_working;
        BatchMove.Visibility = BatchRename.Visibility = BatchRemove.Visibility = Show(!Trash);
        BatchRestore.Visibility = Show(Trash);
    }

    private void SelectAll_Click(object sender, RoutedEventArgs e)
    {
        Dismiss();
        foreach (var item in Items.Items.OfType<ArtifactItem>()) item.Selected = SelectAll.IsChecked == true;
        UpdateBatch();
    }

    private void Check_Click(object sender, RoutedEventArgs e) { Dismiss(); UpdateBatch(); }

    private void BeginEdit(string text)
    {
        if (_item == null) return;
        _editing = true;
        ShowText(text, readOnly: false);
        RefreshActions();
        Editor.Focus();
        Say(_item.LocalPresentation ? "用 # 写封面标题，## 开始新一页。Ctrl+S 保存新版本并预览幻灯片。"
            : _item.LocalOfficeFile ? "Ctrl+S 保存新版本并预览排版。原文件和历史版本会保留。"
            : _item.Kind is ArtifactKind.Word or ArtifactKind.Pdf or ArtifactKind.Presentation or ArtifactKind.Sheet
            ? "编辑提取的正文。导出新版本会重建排版，V1 原文件保持不变。" : "编辑保存在成果库中，原对话和项目源文件保持不变。Ctrl+S 保存新版本。");
    }

    private void Editor_Changed(object sender, TextChangedEventArgs e)
    {
        if (!_editing || _item == null) return;
        if (Editor.Text == _body) _drafts.Remove(_item.Id);
        else _drafts[_item.Id] = new Draft(_version, Editor.Text);
    }

    private void Edit_Click(object sender, RoutedEventArgs e)
    {
        if (_body != null) { Dismiss(); BeginEdit(_body); }
    }

    private void CancelEdit_Click(object sender, RoutedEventArgs e)
    {
        if (_item == null) return;
        _drafts.Remove(_item.Id);
        Say("");
        _ = LoadPreviewAsync();
    }

    private void Save_Click(object sender, RoutedEventArgs e)
    {
        if (!_editing || _item == null) return;
        if (Editor.Text == _body) { Say("正文没有变化。"); return; }
        SaveVersion(Editor.Text, "已保存新版本。");
    }

    private void RestoreVersion_Click(object sender, RoutedEventArgs e)
    {
        if (_item != null && _body != null && _version < _item.VersionCount)
            SaveVersion(_body, $"已从 V{_version} 恢复。更新的版本仍可在历史中查看。");
    }

    private void SaveVersion(string text, string notice)
    {
        if (_workspace == null || _item == null || _working) return;
        try
        {
            _workspace.Catalog.SaveRevision(_item.Id, text);
            _drafts.Remove(_item.Id);
            _editing = false;
            _workspace.NotifyArtifactChanges();
            Say(notice);
        }
        catch (Exception error) when (ArtifactErrors.Expected(error)) { Say(ArtifactErrors.Describe(error)); }
    }

    private void Library_Click(object sender, RoutedEventArgs e) => SaveToLibrary(false);
    private void Project_Click(object sender, RoutedEventArgs e) => SaveToLibrary(true);

    private void SaveToLibrary(bool project)
    {
        if (_workspace == null || _item == null || _body == null) return;
        var filename = _item.LocalOfficeFile ? Path.ChangeExtension(_item.Name, _item.Extension == ".csv" ? ".csv" : ".md") :
            _item.Kind is ArtifactKind.Document or ArtifactKind.Bookmark or ArtifactKind.Code
                ? _item.Name : Path.GetFileNameWithoutExtension(_item.Name) + ".txt";
        var message = new ChatMessage { Text = _body, Artifact = new WorkArtifact(Guid.NewGuid(), filename) };
        var document = _workspace.Library.SaveArtifact(message, out var notice);
        if (project && document != null && _workspace.FindProject(_item.Entry.Conversation.ProjectId) is { } owner)
        {
            _workspace.AddProjectSources(owner, [document]);
            notice = _workspace.Notice;
        }
        Say(notice);
    }
}
