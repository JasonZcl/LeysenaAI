using System.IO;
using System.Text;
using System.Windows.Controls;
using LeysenaAI;

internal static partial class Checks
{
    internal static void SpreadsheetViewerChecks()
    {
        const string body = "【工作表 · 采购】\n物料编号\t名称\t折扣率\n0012\t文件夹\t12.5%\n\n【工作表 · 汇总】\n类型\t总计\n耗材\t3.50";
        var bytes = ArtifactFormats.FromText("采购.xlsx", body);
        var sheets = ArtifactFormats.ReadGrid(bytes, ".xlsx", default);
        Verify(sheets.Count == 2 && sheets[0].Name == "采购" && sheets[1].Name == "汇总" &&
            sheets[0].Rows[1][0] == "0012" && sheets[0].Rows[1][2] == "12.5%", "workbook native cells and sheet names");
        var viewer = new SpreadsheetViewer();
        viewer.SetSheets(sheets);
        Verify(viewer.Cells.IsReadOnly && viewer.Cells.SelectionUnit == DataGridSelectionUnit.Cell &&
            viewer.Cells.Columns.Count == 3 && viewer.Cells.Items.Count == 1 &&
            viewer.Cells.Items[0] is SheetRow { Number: 2 } first && first[1] == "文件夹",
            "native Excel preview pins the header and presents selectable data cells");
        viewer.Tabs.SelectedIndex = 1;
        Verify(viewer.Cells.Columns.Count == 2 && viewer.Cells.Items[0] is SheetRow other && other[0] == "耗材",
            "switching worksheets refreshes the grid");
        var csv = ArtifactFormats.ReadGrid(Encoding.UTF8.GetBytes("ID,备注\n0012,\"中文,备注\n第二行\""), ".csv", default);
        Verify(csv.Single().Rows.Count == 2 && csv[0].Rows[1][1].ReplaceLineEndings("\n") == "中文,备注\n第二行",
            "multiline CSV remains a single grid cell");
        var tsv = ArtifactFormats.ReadGrid(Encoding.UTF8.GetBytes("名称\t数量\n文件夹\t42"), ".tsv", default);
        Verify(tsv.Single().Rows[1][1] == "42", "tab-delimited sheet uses its actual separator");
        try
        {
            ArtifactFormats.ReadGrid([1, 2, 3], ".xlsx", default);
            throw new InvalidOperationException("Invalid spreadsheet accepted for preview.");
        }
        catch (InvalidDataException) { }
        Console.WriteLine("Verified spreadsheet grid, workbook tabs, row headers, CSV/TSV and invalid file handling.");
    }
}
