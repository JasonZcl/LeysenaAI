using System.IO;
using System.Windows;
using Microsoft.Win32;

namespace LeysenaAI;

public partial class ArtifactPage
{
    private FileActivity? _export;
    internal bool IsExporting => _export != null;
    internal event Action? ExportFinished;
    internal void StopExport() => _export?.Stop();

    private async void Export_Click(object sender, RoutedEventArgs e)
    {
        if (_workspace == null || _item is not { } item || _working) return;
        var version = _version;
        var formats = ArtifactExport.Extensions(item, version);
        if (item.LegacyDocument)
            formats = formats.OrderByDescending(format => format == KeyOf(ViewFormat)).ToArray();
        var names = formats.Select(ext => ArtifactExport.DefaultName(item, ext)).ToArray();
        var picker = new SaveFileDialog
        {
            Title = $"导出 V{version}", AddExtension = true, OverwritePrompt = true,
            FileName = Path.GetFileNameWithoutExtension(names[0]),
            Filter = string.Join("|", formats.Select((ext, index) =>
                ArtifactExport.FilterEntry(ext, Path.GetExtension(names[index]))))
        };
        if (picker.ShowDialog(Window.GetWindow(this)) != true) return;
        var index = picker.FilterIndex - 1;
        var format = formats[index];
        var suffix = Path.GetExtension(picker.FileName);
        if (!suffix.Equals(Path.GetExtension(names[index]), StringComparison.OrdinalIgnoreCase))
        {
            var match = Array.FindIndex(names, n => Path.GetExtension(n).Equals(suffix, StringComparison.OrdinalIgnoreCase));
            if (match < 0) { Say("请使用导出列表中的文件扩展名。"); return; }
            format = formats[match];
        }
        await RunExportAsync(picker.FileName, item, async activity =>
        {
            var bytes = await ArtifactExport.BytesAsync(_workspace, item, version, format, activity.Token);
            await WorkspaceStore.ExportFileAsync(picker.FileName, bytes, activity.Token);
            return (ReplyState.Complete, $"已导出 {Path.GetFileName(picker.FileName)}。");
        });
    }

    private async void BatchDownload_Click(object sender, RoutedEventArgs e)
    {
        var items = Checked;
        if (_workspace == null || _working || items.Length == 0) return;
        var picker = new OpenFolderDialog { Title = "选择下载目录 · 同名文件自动编号", Multiselect = false };
        if (picker.ShowDialog(Window.GetWindow(this)) != true) return;
        await RunExportAsync($"批量下载 {items.Length} 项成果", null, async activity =>
        {
            var (saved, error) = await ArtifactExport.BatchAsync(_workspace, items, picker.FolderName, activity);
            if (saved == items.Length) return (ReplyState.Complete, $"已下载 {saved} 项成果，同名文件已自动编号。");
            return (saved == 0 ? ReplyState.Failed : ReplyState.Partial, $"已下载 {saved}/{items.Length} 项。{error}");
        });
    }

    private async Task RunExportAsync(string name, ArtifactItem? source, Func<FileActivity, Task<(ReplyState State, string Message)>> run)
    {
        if (_workspace == null || _working) return;
        _working = true;
        using var activity = _workspace.Transfers.Start(name, "导出成果", "正在导出成果…", source?.Entry.Reply, source?.Remote);
        _export = activity;
        RefreshActions();
        UpdateBatch();
        Say("正在导出，可在任务中心查看进度或停止。");
        try
        {
            var outcome = await run(activity);
            activity.Finish(outcome.State, outcome.Message);
        }
        catch (OperationCanceledException)
        {
            activity.Finish(activity.Token.IsCancellationRequested ? ReplyState.Canceled : ReplyState.Failed,
                activity.Token.IsCancellationRequested ? "已停止导出，已下载的文件会保留。" : "下载超时，请重试。");
        }
        catch (Exception error) when (ArtifactErrors.Expected(error))
        {
            activity.Finish(ReplyState.Failed, ArtifactErrors.Describe(error));
        }
        finally
        {
            _working = false;
            _export = null;
            Say(activity.Notice);
            UpdateBatch();
            RefreshActions();
            ExportFinished?.Invoke();
        }
    }
}
