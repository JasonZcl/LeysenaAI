using System.IO;
using System.IO.Compression;
using System.Windows;
using System.Windows.Documents;
using System.Windows.Media;
using LeysenaAI;

internal static partial class Checks
{
    internal static void WordViewerChecks()
    {
        var bytes = ArtifactFormats.FromText("报价.docx",
            "# 报价明细\n4. 复核**单价**\n5. [联系供应商](https://example.org/)\n\n| 编号 | 金额 |\n| --- | ---: |\n| 0012 | 3.50 |");
        var viewer = new WordViewer();
        viewer.Render(ArtifactFormats.ReadWordLayout(bytes, default), default);
        var reader = viewer.Reader;
        var paragraphs = reader.Document.Blocks.OfType<Paragraph>().ToArray();
        var table = reader.Document.Blocks.OfType<Table>().Single();
        var rows = table.RowGroups.Single().Rows;
        var text = new TextRange(reader.Document.ContentStart, reader.Document.ContentEnd).Text;
        Verify(reader.IsReadOnly && reader.Background == Brushes.White && paragraphs[0].FontSize > 24 &&
            paragraphs[0].FontWeight == FontWeights.Bold && paragraphs[0].Foreground.ToString() == "#FF172D50" &&
            paragraphs[1].Inlines.OfType<Run>().Any(r => r.Text == "单价" && r.FontWeight == FontWeights.Bold),
            "Word native preview preserves font sizes, bold runs and document colors");
        Verify(text.Contains("4.   复核") && text.Contains("5.   联系供应商") && !text.Contains("https://") &&
            paragraphs[2].Inlines.OfType<Hyperlink>().Count() == 0, "Word numbering overrides and inert links");
        Verify(table.Columns.Count == 2 && table.Columns.Sum(c => c.Width.Value) <= 100.001 &&
            rows.Count == 2 && rows[0].Cells[0].Background.ToString() == "#FF254677" &&
            rows[1].Cells[1].Blocks.FirstBlock?.TextAlignment == TextAlignment.Right && text.Contains("0012"),
            "Word preview preserves table cells, header fill and numeric alignment");

        using var invalid = new MemoryStream();
        using (var archive = new ZipArchive(invalid, ZipArchiveMode.Create, leaveOpen: true))
        using (var writer = new StreamWriter(archive.CreateEntry("word/document.xml").Open()))
            writer.Write("<!DOCTYPE x [<!ENTITY sample 'invalid'>]><document><body><p>&sample;</p></body></document>");
        try
        {
            ArtifactFormats.ReadWordLayout(invalid.ToArray(), default);
            throw new InvalidOperationException("Word layout reader accepted DTDs");
        }
        catch (InvalidDataException) { }
        Console.WriteLine("Verified selectable Word layout, styles, lists, native tables and inert external content.");
    }
}
