using System.IO;
using System.Text;
using DocumentFormat.OpenXml;
using DocumentFormat.OpenXml.Packaging;
using A = DocumentFormat.OpenXml.Drawing;
using P = DocumentFormat.OpenXml.Presentation;

namespace LeysenaAI;

internal static partial class ArtifactFormats
{
    private static void WriteSlides(Stream output, string name, string text)
    {
        using var package = PresentationDocument.Create(output, PresentationDocumentType.Presentation);
        var presentation = package.AddPresentationPart();
        var master = presentation.AddNewPart<SlideMasterPart>();
        var layout = master.AddNewPart<SlideLayoutPart>();
        layout.AddPart(master);
        layout.SlideLayout = new P.SlideLayout(new P.CommonSlideData(Shapes()) { Name = "空白" },
            new P.ColorMapOverride(new A.MasterColorMapping())) { Type = P.SlideLayoutValues.Blank, Preserve = true };
        master.SlideMaster = new P.SlideMaster(new P.CommonSlideData(Shapes()), new P.ColorMap
        {
            Background1 = A.ColorSchemeIndexValues.Light1, Text1 = A.ColorSchemeIndexValues.Dark1,
            Background2 = A.ColorSchemeIndexValues.Light2, Text2 = A.ColorSchemeIndexValues.Dark2,
            Accent1 = A.ColorSchemeIndexValues.Accent1, Accent2 = A.ColorSchemeIndexValues.Accent2,
            Accent3 = A.ColorSchemeIndexValues.Accent3, Accent4 = A.ColorSchemeIndexValues.Accent4,
            Accent5 = A.ColorSchemeIndexValues.Accent5, Accent6 = A.ColorSchemeIndexValues.Accent6,
            Hyperlink = A.ColorSchemeIndexValues.Hyperlink, FollowedHyperlink = A.ColorSchemeIndexValues.FollowedHyperlink
        }, new P.SlideLayoutIdList(new P.SlideLayoutId { Id = 2147483649U, RelationshipId = master.GetIdOfPart(layout) }));
        var theme = master.AddNewPart<ThemePart>();
        theme.Theme = SlideTheme();
        var ids = new P.SlideIdList();
        presentation.Presentation = new P.Presentation(
            new P.SlideMasterIdList(new P.SlideMasterId { Id = 2147483648U, RelationshipId = presentation.GetIdOfPart(master) }),
            ids, new P.SlideSize { Cx = 12192000, Cy = 6858000 }, new P.NotesSize { Cx = 6858000, Cy = 9144000 });

        var pages = SlidePages(name, text);
        for (var index = 0; index < pages.Count; ++index)
        {
            var slide = presentation.AddNewPart<SlidePart>();
            slide.AddPart(layout);
            var page = pages[index];
            var cover = index == 0 && page.Cover && page.Rows <= 3 && SlideWidth(page.Title) <= 70;
            var background = new P.Background(new P.BackgroundProperties(
                new A.SolidFill(new A.RgbColorModelHex { Val = cover ? "14233F" : "FAFBFF" })));
            var shapes = cover ? CoverShapes(page) : ContentShapes(page, index + 1, pages.Count);
            slide.Slide = new P.Slide(new P.CommonSlideData(background, shapes),
                new P.ColorMapOverride(new A.MasterColorMapping()));
            ids.Append(new P.SlideId { Id = 256U + (uint)index, RelationshipId = presentation.GetIdOfPart(slide) });
        }
    }

    private sealed record SlidePoint(MarkdownText.Part[] Parts, int Rows);
    private sealed record SlidePage(string Title, bool Cover)
    {
        public List<SlidePoint> Points { get; } = [];
        public int Rows => Points.Sum(p => p.Rows);
    }

    // Plan each slide before writing the package. Preserve paragraphs on the
    // same slide, breaking only a paragraph too large to fit on its own.
    private static List<SlidePage> SlidePages(string name, string text)
    {
        var pages = new List<SlidePage>();
        var lines = text.Trim().ReplaceLineEndings("\n").Split('\n');
        var fromPreview = PageMarker(lines[0]);
        var titlePending = false;
        SlidePage? page = null;
        foreach (var line in lines)
        {
            var raw = line.Trim();
            if (raw.Length == 0 || raw.StartsWith("```", StringComparison.Ordinal) ||
                raw.StartsWith("~~~", StringComparison.Ordinal) || raw is "---" or "***" or "___") continue;
            if (fromPreview && PageMarker(raw))
            {
                titlePending = true;
                continue;
            }
            var heading = MarkdownText.ReadHeading(raw);
            if (titlePending || !fromPreview && heading.Success && heading.Groups[1].Length <= 2)
            {
                var title = titlePending ? raw : string.Concat(MarkdownText.ReadParts(heading.Groups[2].Value).Select(p => p.Text));
                var end = SlideBreak(title, 110);
                page = AddPage(title[..end], pages.Count == 0 && (titlePending || heading.Groups[1].Length == 1));
                titlePending = false;
                if (end == title.Length) continue;
                raw = title[end..];
            }
            else if (heading.Success) raw = heading.Groups[2].Value;
            else if (raw.StartsWith("- ") || raw.StartsWith("* ") || raw.StartsWith("+ ") ||
                     raw.StartsWith("• ") || raw.StartsWith("> ")) raw = raw[2..].Trim();
            else if (raw.StartsWith('|') && raw.EndsWith('|'))
            {
                if (raw.All(c => c is '|' or ':' or '-' or ' ')) continue;
                raw = string.Join("    ", raw.Trim('|').Split('|', StringSplitOptions.TrimEntries));
            }

            page ??= AddPage(name, false);
            const int unitsPerRow = 72;
            const int rowsPerSlide = 8;
            var offset = 0;
            while (offset < raw.Length)
            {
                var end = offset + SlideBreak(raw.AsSpan(offset), unitsPerRow * rowsPerSlide);
                var runs = MarkdownText.ReadParts(raw[offset..end]).ToArray();
                var width = runs.Sum(part => SlideWidth(part.Text));
                var rows = Math.Max(1, (width + unitsPerRow - 1) / unitsPerRow);
                if (page.Rows + rows > rowsPerSlide) page = AddPage(page.Title, false);
                page.Points.Add(new SlidePoint(runs, rows));
                offset = end;
            }
        }
        if (pages.Count == 0) throw new InvalidDataException("没有可用于制作幻灯片的内容。");
        return pages;

        SlidePage AddPage(string title, bool cover)
        {
            if (pages.Count >= MaxPages) throw new InvalidDataException("幻灯片数量过多，请分段导出。");
            var result = new SlidePage(title, cover);
            pages.Add(result);
            return result;
        }
    }

    // Half-em units, reserving a full em for CJK, wide Latin letters and emoji.
    private static int SlideUnits(Rune rune) => rune.IsAscii && rune.Value is not ('W' or 'M' or 'w' or 'm' or '@') ? 1 : 2;
    private static int SlideWidth(string value) => value.EnumerateRunes().Sum(SlideUnits);
    private static int SlideBreak(ReadOnlySpan<char> value, int limit)
    {
        var end = 0;
        foreach (var rune in value.EnumerateRunes())
        {
            if ((limit -= SlideUnits(rune)) < 0) break;
            end += rune.Utf16SequenceLength;
        }
        return end;
    }

    private static P.ShapeTree Shapes() => new(
        new P.NonVisualGroupShapeProperties(new P.NonVisualDrawingProperties { Id = 1, Name = "" },
            new P.NonVisualGroupShapeDrawingProperties(), new P.ApplicationNonVisualDrawingProperties()),
        new P.GroupShapeProperties(new A.TransformGroup(new A.Offset { X = 0, Y = 0 },
            new A.Extents { Cx = 0, Cy = 0 }, new A.ChildOffset { X = 0, Y = 0 }, new A.ChildExtents { Cx = 0, Cy = 0 })));

    // All coordinates are in points on a 960 x 540 widescreen canvas.
    private static P.ShapeTree CoverShapes(SlidePage page)
    {
        var shapes = Shapes();
        shapes.Append(Panel(2, 62, 65, 53, 5, "4DE0C5"), Panel(3, 121, 65, 18, 5, "798CFF"));
        // Stepped bands keep the artwork clear of the editable title and subtitle.
        shapes.Append(Panel(4, 815, 0, 145, 540, "243967"), Panel(5, 763, 107, 52, 433, "3D56AD"),
            Panel(6, 815, 107, 145, 135, "506CDA"), Panel(7, 763, 242, 197, 130, "374E9E"),
            Panel(8, 763, 372, 52, 56, "51DFC7"), Panel(9, 815, 428, 145, 112, "21365F"));
        var size = SlideWidth(page.Title) switch { <= 31 => 41, <= 58 => 36, _ => 32 };
        var top = page.Rows == 0 ? 189 : 128;
        shapes.Append(TextBox(10, "标题", 59, top, 668, 145, size, "FFFFFF", [new(page.Title, Bold: true)]));
        var y = top + 168;
        foreach (var point in page.Points)
        {
            shapes.Append(TextBox((uint)shapes.ChildElements.Count + 10, "副标题", 63, y, 665, 37 * point.Rows,
                17, "C7DBFA", point.Parts));
            y += 37 * point.Rows;
        }
        return shapes;
    }

    private static P.ShapeTree ContentShapes(SlidePage page, int number, int total)
    {
        var shapes = Shapes();
        var titleSize = SlideWidth(page.Title) switch { <= 54 => 29, <= 92 => 26, _ => 23 };
        shapes.Append(Panel(2, 57, 31, 35, 5, "445BC6"), Panel(3, 98, 31, 14, 5, "00A28A"),
            TextBox(4, "标题", 55, 46, 850, 86, titleSize, "16294D", [new(page.Title, Bold: true)]),
            Panel(5, 57, 136, 846, 1, "D7DEEF"));
        var y = 164;
        var spacing = Math.Min(37, (310 - 35 * page.Rows) / Math.Max(page.Points.Count - 1, 1));
        uint id = 6;
        foreach (var point in page.Points)
        {
            shapes.Append(Panel(id++, 60, y + 10, 7, 7, "4964D7"),
                TextBox(id++, "正文", 86, y, 816, 35 * point.Rows, page.Rows > 5 ? 18 : 20, "283B58", point.Parts));
            y += 35 * point.Rows + spacing;
        }
        shapes.Append(Panel(id++, 57, 506, 780, 2, "E0E5F0"), Panel(id++, 57, 506, 780.0 * number / total, 2, "445BC6"));
        var numberBox = TextBox(id, "页码", 860, 495, 48, 25, 13, "465780", [new(number.ToString("00"))]);
        var run = numberBox.Descendants<A.Run>().Single();
        run.Parent!.ReplaceChild(new A.Field(run.ChildElements.Select(e => e.CloneNode(true)))
            { Type = "slidenum", Id = Guid.NewGuid().ToString("B").ToUpperInvariant() }, run);
        shapes.Append(numberBox);
        return shapes;
    }

    private static P.Shape Panel(uint id, double x, double y, double width, double height, string color) =>
        Shape(id, "色带", x, y, width, height, new A.SolidFill(new A.RgbColorModelHex { Val = color }));

    private static P.Shape Shape(uint id, string name, double x, double y, double width, double height, OpenXmlElement fill) =>
        new(new P.NonVisualShapeProperties(new P.NonVisualDrawingProperties { Id = id, Name = name },
                new P.NonVisualShapeDrawingProperties { TextBox = fill is A.NoFill }, new P.ApplicationNonVisualDrawingProperties()),
            new P.ShapeProperties(new A.Transform2D(new A.Offset { X = (long)(x * 12700), Y = (long)(y * 12700) },
                new A.Extents { Cx = (long)(width * 12700), Cy = (long)(height * 12700) }),
                new A.PresetGeometry(new A.AdjustValueList()) { Preset = A.ShapeTypeValues.Rectangle }, fill,
                new A.Outline(new A.NoFill())));

    private static P.Shape TextBox(uint id, string name, double x, double y, double width, double height, int size,
        string color, MarkdownText.Part[] parts)
    {
        var shape = Shape(id, name, x, y, width, height, new A.NoFill());
        var paragraph = new A.Paragraph(new A.ParagraphProperties(new A.NoBullet()));
        foreach (var part in parts)
        {
            var ink = part.Bold && name == "正文" ? "254AA5" : color;
            var style = new A.RunProperties(new A.SolidFill(new A.RgbColorModelHex { Val = ink }),
                new A.LatinFont { Typeface = part.Code ? "Consolas" : "Segoe UI" },
                new A.EastAsianFont { Typeface = "Microsoft YaHei" })
                { Language = "zh-CN", FontSize = size * 100, Bold = part.Bold };
            paragraph.Append(new A.Run(style, new A.Text(part.Text)));
        }
        var body = new A.BodyProperties(new A.NormalAutoFit())
            { LeftInset = 0, RightInset = 0, TopInset = 0, BottomInset = 0, Wrap = A.TextWrappingValues.Square };
        shape.Append(new P.TextBody(body, new A.ListStyle(), paragraph));
        return shape;
    }

    private static A.Theme SlideTheme()
    {
        static A.RgbColorModelHex Color(string hex) => new() { Val = hex };
        static A.SolidFill Fill() => new(new A.SchemeColor { Val = A.SchemeColorValues.PhColor });
        var colors = new A.ColorScheme(
            new A.Dark1Color(Color("232639")), new A.Light1Color(Color("FFFFFF")),
            new A.Dark2Color(Color("423899")), new A.Light2Color(Color("F3F2FD")),
            new A.Accent1Color(Color("5146AC")), new A.Accent2Color(Color("007F7D")),
            new A.Accent3Color(Color("CB7939")), new A.Accent4Color(Color("4070B4")),
            new A.Accent5Color(Color("994968")), new A.Accent6Color(Color("70883B")),
            new A.Hyperlink(Color("3B5BA9")), new A.FollowedHyperlinkColor(Color("773D98"))) { Name = "LeysenaAI" };
        var fonts = new A.FontScheme(
            new A.MajorFont(new A.LatinFont { Typeface = "Segoe UI" }, new A.EastAsianFont { Typeface = "Microsoft YaHei" },
                new A.ComplexScriptFont { Typeface = "Arial" }),
            new A.MinorFont(new A.LatinFont { Typeface = "Segoe UI" }, new A.EastAsianFont { Typeface = "Microsoft YaHei" },
                new A.ComplexScriptFont { Typeface = "Arial" })) { Name = "LeysenaAI" };
        var format = new A.FormatScheme(new A.FillStyleList(Fill(), Fill(), Fill()),
            new A.LineStyleList(new A.Outline(Fill()), new A.Outline(Fill()), new A.Outline(Fill())),
            new A.EffectStyleList(new A.EffectStyle(new A.EffectList()), new A.EffectStyle(new A.EffectList()),
                new A.EffectStyle(new A.EffectList())), new A.BackgroundFillStyleList(Fill(), Fill(), Fill())) { Name = "LeysenaAI" };
        return new A.Theme(new A.ThemeElements(colors, fonts, format)) { Name = "LeysenaAI" };
    }
}
