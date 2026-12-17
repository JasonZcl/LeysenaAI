using System.Globalization;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;

namespace LeysenaAI;

internal sealed partial class SpreadsheetViewer : UserControl
{
    public SpreadsheetViewer() => InitializeComponent();

    internal async Task LoadAsync(byte[] data, string extension, CancellationToken token)
    {
        var sheets = await Task.Run(() => ArtifactFormats.ReadGrid(data, extension.ToLowerInvariant(), token), token);
        token.ThrowIfCancellationRequested();
        SetSheets(sheets);
    }

    internal void SetSheets(IReadOnlyList<SheetView> sheets)
    {
        Tabs.ItemsSource = sheets;
        Tabs.SelectedIndex = 0;
    }

    private void SheetChanged(object sender, SelectionChangedEventArgs e)
    {
        if (Tabs.SelectedItem is not SheetView sheet) return;
        Cells.ItemsSource = null;
        Cells.Columns.Clear();
        var count = sheet.Columns;
        Dimensions.Text = $"{sheet.Rows.Count:N0} 行  ×  {count} 列";
        CopySheet.IsEnabled = count > 0;
        // A column header stays pinned while the row and column presenters virtualize.
        // The original row numbers are kept even for sparse source worksheets.
        var pinned = sheet.Rows.FirstOrDefault()?.Number == 1;
        var body = pinned ? sheet.Rows.Skip(1).ToArray() : sheet.Rows.ToArray();
        for (var i = 0; i < count; i++)
        {
            var header = pinned ? sheet.Rows[0][i] : "";
            var sample = body.Take(100).Select(row => row[i]).Where(value => value.Length > 0).ToArray();
            var numeric = sample.Length > 0 && sample.All(value =>
                decimal.TryParse(value.TrimEnd('%', '％'), NumberStyles.Number, CultureInfo.InvariantCulture, out _));
            var width = sample.Append(header).Max(value => value.Take(45).Sum(ch => ch > 127 ? 14 : 8));
            var preferred = Math.Clamp(width + 24, 72, 300);
            var column = new DataGridTextColumn
            {
                Header = new { Letter = Letter(i), Value = header },
                Binding = new Binding($"[{i}]") { Mode = BindingMode.OneWay },
                ElementStyle = (Style)FindResource(numeric ? "NumberText" : "CellText"),
                Width = count <= 12 ? new DataGridLength(preferred, DataGridLengthUnitType.Star) : new DataGridLength(preferred),
                MinWidth = preferred
            };
            column.CopyingCellClipboardContent += (_, args) =>
            {
                if (args.Content is string text) args.Content = ArtifactFormats.LiteralField(text);
            };
            Cells.Columns.Add(column);
        }
        Cells.ItemsSource = body;
        if (body.Length > 0 && count > 0) Cells.ScrollIntoView(body[0], Cells.Columns[0]);
    }

    private async void CopySheet_Click(object sender, RoutedEventArgs e)
    {
        if (Tabs.SelectedItem is not SheetView sheet || sheet.Rows.Count == 0) return;
        static string Field(string text)
        {
            var value = ArtifactFormats.LiteralField(text);
            return value.AsSpan().IndexOfAny("\t\r\n\"") >= 0
                ? "\"" + value.Replace("\"", "\"\"") + "\"" : value;
        }
        var label = Dimensions.Text;
        CopySheet.IsEnabled = false;
        try
        {
            Clipboard.SetText(string.Join("\r\n", sheet.Rows.Select(row => string.Join('\t', row.Values.Select(Field)))));
            Dimensions.Text = "已复制工作表";
        }
        catch (ExternalException) { Dimensions.Text = "剪贴板正忙，请重试"; }
        await Task.Delay(1400);
        if (ReferenceEquals(Tabs.SelectedItem, sheet))
        {
            Dimensions.Text = label;
            CopySheet.IsEnabled = true;
        }
    }

    private static string Letter(int index)
    {
        var name = "";
        for (var n = index + 1; n > 0; n = (n - 1) / 26)
            name = (char)('A' + (n - 1) % 26) + name;
        return name;
    }
}
