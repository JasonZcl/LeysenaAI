using System.IO;
using System.IO.Compression;
using Microsoft.VisualBasic.FileIO;

namespace LeysenaAI;

internal sealed record SheetRow(int Number, List<string> Values)
{
    public string this[int column] => column < Values.Count ? Values[column] : "";
}

internal sealed record SheetView(string Name, List<SheetRow> Rows)
{
    internal int Columns => Rows.Count == 0 ? 0 : Rows.Max(row => row.Values.Count);
}

internal static partial class ArtifactFormats
{
    internal static IReadOnlyList<SheetView> ReadGrid(byte[] data, string extension, CancellationToken token)
    {
        if (data.Length is 0 or > MaxFileBytes) throw new InvalidDataException("文件为空或超过 32 MB，无法预览。");
        token.ThrowIfCancellationRequested();
        try
        {
            if (extension is ".csv" or ".tsv")
            {
                var source = Decode(data);
                CheckText(source);
                using var reader = new TextFieldParser(new StringReader(source)) { TrimWhiteSpace = false };
                reader.SetDelimiters(extension == ".tsv" ? "\t" : ",");
                var rows = new List<SheetRow>();
                while (!reader.EndOfData && reader.ReadFields() is { } fields)
                {
                    token.ThrowIfCancellationRequested();
                    if (fields.Length > MaxColumns) throw new InvalidDataException("工作表列数过多，请下载原文件查看。");
                    rows.Add(new(rows.Count + 1, [.. fields]));
                }
                return [new SheetView("数据", rows)];
            }
            if (extension != ".xlsx") throw new InvalidDataException("此格式暂不支持工作表预览，请下载原文件查看。");

            using var archive = new ZipArchive(new MemoryStream(data, writable: false), ZipArchiveMode.Read);
            var parts = new OfficeParts(archive);
            var shared = ReadSharedStrings(parts);
            var percentages = ReadPercentageStyles(parts);
            var sheets = new List<SheetView>();
            var remainingRows = MaxRows;
            var remainingCells = MaxCharacters;
            var characters = 0;
            foreach (var (title, path) in parts.GetChildren("xl/workbook.xml", workbook: true))
            {
                token.ThrowIfCancellationRequested();
                var rows = new List<SheetRow>();
                using var reader = parts.Open(path);
                ReadSheet(reader, shared, percentages, (number, column, value) =>
                {
                    token.ThrowIfCancellationRequested();
                    CheckLength(characters += value.Length);
                    if (number < 1 || rows.Count > 0 && number < rows[^1].Number)
                        throw new InvalidDataException("工作表行号无效。");
                    if (rows.Count == 0 || rows[^1].Number != number)
                    {
                        if (--remainingRows < 0) throw new InvalidDataException("工作表行数过多，请下载原文件查看。");
                        rows.Add(new(number, []));
                    }
                    var cells = rows[^1].Values;
                    remainingCells -= column - cells.Count;
                    if (remainingCells < 0) throw new InvalidDataException("单元格过多，请下载原文件查看。");
                    while (cells.Count < column - 1) cells.Add("");
                    cells.Add(value);
                });
                sheets.Add(new(title["工作表 · ".Length..], rows));
            }
            if (sheets.Count == 0) throw new InvalidDataException("此文件没有可预览的工作表。");
            return sheets;
        }
        catch (InvalidDataException) { throw; }
        catch (Exception e) when (e is not (OutOfMemoryException or OperationCanceledException))
        {
            throw new InvalidDataException("无法读取工作表，请检查文件是否完整或已解密。", e);
        }
    }
}
