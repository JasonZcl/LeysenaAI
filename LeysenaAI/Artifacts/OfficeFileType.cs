using System.IO;

namespace LeysenaAI;

// Only these locally generated formats can be opened from a chat file card.
// Keep file extensions independent of titles returned by a model.
internal sealed record OfficeFileType(string Extension, string Label, string AppName, string Badge,
    string WritingStep, ArtifactKind Kind)
{
    internal static readonly OfficeFileType[] All =
    [
        new(".docx", "Word 文档", "Word", "W", "编写文档正文", ArtifactKind.Word),
        new(".xlsx", "Excel 表格", "Excel", "X", "整理表头和数据", ArtifactKind.Sheet),
        new(".pptx", "PowerPoint 演示文稿", "PPT", "P", "编排逐页内容", ArtifactKind.Presentation),
        new(".pdf", "PDF 文档", "PDF", "PDF", "编写文档正文", ArtifactKind.Pdf),
        new(".csv", "CSV 表格", "CSV", "CSV", "整理表头和数据", ArtifactKind.Sheet)
    ];

    internal static OfficeFileType? ForName(string fileName)
    {
        var extension = Path.GetExtension(fileName);
        return All.FirstOrDefault(format => string.Equals(format.Extension, extension, StringComparison.OrdinalIgnoreCase));
    }

    internal static bool IsOfficeWorkflow(WorkflowKind? workflow) =>
        workflow.HasValue && ForName(OfficeWorkflows.Get(workflow.Value).FileName) != null;
}
