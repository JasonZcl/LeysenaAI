using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Xml.Linq;

namespace LeysenaAI;

internal static partial class ArtifactFormats
{
    // Read the presentation order and actual drawing parts. No Office process,
    // linked resources, embedded objects, script, or file-provided fonts are used.
    internal static IReadOnlyList<DrawingImage> ReadSlides(byte[] data, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (data.Length is 0 or > MaxFileBytes) throw new InvalidDataException("演示文稿为空或超过 32 MB。");
        try
        {
            using var zip = new ZipArchive(new MemoryStream(data, writable: false), ZipArchiveMode.Read);
            return new SlideReader(zip, token).Read();
        }
        catch (Exception e) when (e is not (OutOfMemoryException or OperationCanceledException or InvalidDataException))
        {
            throw new InvalidDataException("无法预览幻灯片，请检查文件是否完整或已解密。", e);
        }
    }

    private sealed class SlideReader(ZipArchive zip, CancellationToken token)
    {
        private const string Index = "ppt/presentation.xml";
        private const double Emu = 12700;
        private readonly OfficeParts _parts = new(zip);
        private readonly Dictionary<string, BitmapSource> _images = [];
        private readonly Dictionary<string, Dictionary<string, XElement>> _layouts = [];
        private Dictionary<string, XElement>? _positions;
        private readonly Dictionary<string, Brush> _palette = new()
        {
            ["dk1"] = Brushes.Black, ["lt1"] = Brushes.White, ["accent1"] = Brushes.RoyalBlue
        };
        private int _characters, _shapes, _runs, _nodes;
        private long _pixels;

        internal IReadOnlyList<DrawingImage> Read()
        {
            var size = ReadPart(Index).ElementNamed("sldSz");
            var width = Number(size, "cx", 12192000) / Emu;
            var height = Number(size, "cy", 6858000) / Emu;
            if (width is < 1 or > 5000 || height is < 1 or > 5000)
                throw new InvalidDataException("幻灯片页面尺寸无效。");
            if (_parts.Contains("ppt/theme/theme1.xml"))
            {
                var scheme = ReadPart("ppt/theme/theme1.xml").Descendants().FirstOrDefault(n => n.Name.LocalName == "clrScheme");
                if (scheme != null)
                    foreach (var color in scheme.Elements())
                        if (ColorOf(color) is { } brush) _palette[color.Name.LocalName] = brush;
            }
            var pages = new List<DrawingImage>();
            var bounds = new Rect(0, 0, width, height);
            foreach (var (_, path) in _parts.GetChildren(Index, false))
            {
                token.ThrowIfCancellationRequested();
                var slide = ReadPart(path).ElementNamed("cSld");
                var tree = slide?.ElementNamed("spTree");
                if (tree == null) throw new InvalidDataException("无法读取幻灯片页面。");
                var images = SlideLinks(path);
                var background = slide!.ElementNamed("bg")?.ElementNamed("bgPr");
                var drawing = new DrawingGroup { ClipGeometry = new RectangleGeometry(bounds) };
                using (var context = drawing.Open())
                {
                    context.DrawRectangle(Fill(background) ?? Brushes.White, null, bounds);
                    DrawPicture(context, background, images, bounds);
                    DrawTree(context, tree, images, 0);
                }
                var page = new DrawingImage(drawing);
                page.Freeze();
                pages.Add(page);
            }
            if (pages.Count == 0) throw new InvalidDataException("演示文稿中没有幻灯片。");
            return pages;
        }

        private XElement ReadPart(string path)
        {
            if (zip.GetEntry(path) is not { Length: <= 4 * 1024 * 1024 })
                throw new InvalidDataException("幻灯片结构缺失或过大。");
            using var reader = _parts.Open(path);
            var root = XElement.Load(reader);
            foreach (var node in root.DescendantsAndSelf())
            {
                if (++_nodes > 550000 || node.Ancestors().Skip(40).Any())
                    throw new InvalidDataException("幻灯片结构过于复杂，请导出原件查看。");
                if ((_nodes & 1023) == 0) token.ThrowIfCancellationRequested();
            }
            return root;
        }

        private static long Number(XElement? element, string name, long fallback = 0) =>
            long.TryParse(element?.Attribute(name)?.Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value)
                ? Math.Clamp(value, -125_000_000L, 125_000_000L) : fallback;

        private Brush? Fill(XElement? properties) => ColorOf(properties?.ElementNamed("solidFill"));
        private Brush? ColorOf(XElement? parent)
        {
            var color = parent?.Elements().FirstOrDefault();
            var value = color?.Attribute("val")?.Value;
            if (color?.Name.LocalName == "schemeClr" && value != null)
                return _palette.GetValueOrDefault(value switch
                {
                    "tx1" => "dk1", "tx2" => "dk2", "bg1" => "lt1", "bg2" => "lt2", _ => value
                });
            if (color?.Name.LocalName == "sysClr") value = color.Attribute("lastClr")?.Value;
            if (value?.Length != 6 || !uint.TryParse(value, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var rgb))
                return null;
            var alpha = Math.Clamp(Number(color!.ElementNamed("alpha"), "val", 100000), 0, 100000);
            return new SolidColorBrush(Color.FromArgb((byte)(alpha * 255 / 100000), (byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb));
        }

        private void DrawTree(DrawingContext dc, XElement tree, Dictionary<string, string> images, int depth)
        {
            if (depth > 12) throw new InvalidDataException("幻灯片分组层级过多。");
            foreach (var shape in tree.Elements())
            {
                if (shape.Name.LocalName is not ("sp" or "pic" or "grpSp" or "cxnSp")) continue;
                token.ThrowIfCancellationRequested();
                if (++_shapes > 15000) throw new InvalidDataException("演示文稿中的形状过多。");
                var group = shape.Name.LocalName == "grpSp";
                var properties = shape.ElementNamed(group ? "grpSpPr" : "spPr");
                var transform = properties?.ElementNamed("xfrm") ??
                    (PlaceholderIndex(shape) is { } key ? _positions?.GetValueOrDefault(key) : null);
                if (properties == null || transform == null) continue;
                var offset = transform.ElementNamed("off");
                var extent = transform.ElementNamed("ext");
                var box = new Rect(Number(offset, "x") / Emu, Number(offset, "y") / Emu,
                    Math.Max(0, Number(extent, "cx")) / Emu, Math.Max(0, Number(extent, "cy")) / Emu);
                var rotation = Number(transform, "rot") / 60000d;
                if (rotation != 0) dc.PushTransform(new RotateTransform(rotation, box.X + box.Width / 2, box.Y + box.Height / 2));
                if (group)
                {
                    var origin = transform.ElementNamed("chOff");
                    var child = transform.ElementNamed("chExt");
                    var sx = box.Width * Emu / Math.Max(1, Number(child, "cx"));
                    var sy = box.Height * Emu / Math.Max(1, Number(child, "cy"));
                    if (sx is > 0 and < 100 && sy is > 0 and < 100)
                    {
                        dc.PushTransform(new MatrixTransform(sx, 0, 0, sy, box.X - Number(origin, "x") / Emu * sx,
                            box.Y - Number(origin, "y") / Emu * sy));
                        DrawTree(dc, shape, images, depth + 1);
                        dc.Pop();
                    }
                }
                else
                {
                    var line = properties.ElementNamed("ln");
                    var pen = Fill(line) is { } stroke ? new Pen(stroke, Math.Clamp(Number(line, "w", 12700) / Emu, 0, 64)) : null;
                    var fill = Fill(properties);
                    var geometry = properties.ElementNamed("prstGeom")?.Attribute("prst")?.Value;
                    if (geometry == "ellipse")
                        dc.DrawEllipse(fill, pen, new Point(box.X + box.Width / 2, box.Y + box.Height / 2), box.Width / 2, box.Height / 2);
                    else if (geometry == "line") dc.DrawLine(pen, box.TopLeft, box.BottomRight);
                    else if (geometry == "roundRect") dc.DrawRoundedRectangle(fill, pen, box, 9, 9);
                    else dc.DrawRectangle(fill, pen, box);
                    DrawPicture(dc, shape.ElementNamed("blipFill") ?? properties, images, box);
                    if (shape.ElementNamed("txBody") is { } body) DrawText(dc, body, box);
                }
                if (rotation != 0) dc.Pop();
            }
        }

        private void DrawText(DrawingContext dc, XElement body, Rect box)
        {
            var style = body.ElementNamed("bodyPr");
            double Inset(string key, long fallback) => Math.Max(0, Number(style, key, fallback)) / Emu;
            var left = Inset("lIns", 91440);
            var top = Inset("tIns", 45720);
            var width = box.Width - left - Inset("rIns", 91440);
            var height = box.Height - top - Inset("bIns", 45720);
            if (width < 1 || height < 1) return;
            var paragraphs = new List<FormattedText>();
            foreach (var p in body.Elements().Where(n => n.Name.LocalName == "p"))
            {
                var properties = p.ElementNamed("pPr");
                var defaults = properties?.ElementNamed("defRPr");
                var runs = p.Elements().Where(n => n.Name.LocalName is "r" or "fld" or "br")
                    .Select(n => (Style: n.ElementNamed("rPr"), Text: n.Name.LocalName == "br" ? "\n" : n.ElementNamed("t")?.Value ?? ""))
                    .Where(r => r.Text.Length > 0).ToList();
                if (runs.Count == 0) continue;
                if ((_runs += runs.Count) > 30000 || (_characters += runs.Sum(r => r.Text.Length)) > MaxCharacters)
                    throw new InvalidDataException("演示文稿中的文本过多。");
                var text = new FormattedText(string.Concat(runs.Select(r => r.Text)), CultureInfo.GetCultureInfo("zh-CN"),
                    FlowDirection.LeftToRight, new Typeface("Segoe UI, Microsoft YaHei"), 18, Fill(defaults) ?? Brushes.Black, 1)
                {
                    MaxTextWidth = width, MaxTextHeight = height, Trimming = TextTrimming.None,
                    TextAlignment = properties?.Attribute("algn")?.Value switch
                    {
                        "ctr" => TextAlignment.Center, "r" => TextAlignment.Right, _ => TextAlignment.Left
                    }
                };
                var from = 0;
                foreach (var (format, value) in runs)
                {
                    var size = Number(format, "sz", Number(defaults, "sz", 1800)) / 100d;
                    text.SetFontSize(Math.Clamp(size, 1, 512), from, value.Length);
                    if (Fill(format) is { } ink) text.SetForegroundBrush(ink, from, value.Length);
                    if ((format?.Attribute("b") ?? defaults?.Attribute("b"))?.Value is "1" or "true")
                        text.SetFontWeight(FontWeights.Bold, from, value.Length);
                    if (format?.Attribute("i")?.Value is "1" or "true") text.SetFontStyle(FontStyles.Italic, from, value.Length);
                    if (format?.ElementNamed("latin")?.Attribute("typeface")?.Value == "Consolas")
                        text.SetFontFamily("Consolas, Microsoft YaHei", from, value.Length);
                    from += value.Length;
                }
                paragraphs.Add(text);
            }
            var space = Math.Max(0, height - paragraphs.Sum(p => p.Height));
            var y = box.Y + top + (style?.Attribute("anchor")?.Value switch { "ctr" => space / 2, "b" => space, _ => 0 });
            dc.PushClip(new RectangleGeometry(box));
            foreach (var text in paragraphs)
            {
                dc.DrawText(text, new Point(box.X + left, y));
                y += text.Height;
                if (y >= box.Bottom) break;
            }
            dc.Pop();
        }

        private static string? PlaceholderIndex(XElement shape) =>
            shape.ElementNamed("nvSpPr")?.ElementNamed("nvPr")?.ElementNamed("ph") is { } placeholder
                ? placeholder.Attribute("idx")?.Value ?? "0" : null;

        // PowerPoint frequently writes a placeholder's location only in its
        // shared slide layout. Resolve that position without copying sample text.
        private Dictionary<string, XElement> PlaceholderPositions(string path)
        {
            if (_layouts.TryGetValue(path, out var cached)) return cached;
            var result = new Dictionary<string, XElement>();
            foreach (var shape in ReadPart(path).Descendants().Where(x => x.Name.LocalName == "sp"))
                if (PlaceholderIndex(shape) is { } key && shape.ElementNamed("spPr")?.ElementNamed("xfrm") is { } position)
                    result[key] = position;
            _layouts[path] = result;
            return result;
        }

        private Dictionary<string, string> SlideLinks(string path)
        {
            _positions = null;
            var links = new Dictionary<string, string>();
            var rels = "ppt/slides/_rels/" + Path.GetFileName(path) + ".rels";
            if (!_parts.Contains(rels)) return links;
            foreach (var link in ReadPart(rels).Elements())
            {
                if (link.Attribute("TargetMode")?.Value == "External" || link.Attribute("Type")?.Value is not { } type ||
                    link.Attribute("Id")?.Value is not { } id || link.Attribute("Target")?.Value is not { } target) continue;
                var local = target.StartsWith("../", StringComparison.Ordinal) ? target[3..] :
                    target.StartsWith("/ppt/", StringComparison.Ordinal) ? target[5..] : "";
                if (local.Length is 0 or > 255 || local.Contains("..") || local.Contains('\\')) continue;
                if (type.EndsWith("/image", StringComparison.Ordinal) && local.StartsWith("media/", StringComparison.Ordinal))
                    links[id] = "ppt/" + local;
                if (type.EndsWith("/slideLayout", StringComparison.Ordinal) && local.StartsWith("slideLayouts/", StringComparison.Ordinal)
                    && _parts.Contains("ppt/" + local)) _positions = PlaceholderPositions("ppt/" + local);
            }
            return links;
        }

        private void DrawPicture(DrawingContext dc, XElement? shape, Dictionary<string, string> images, Rect box)
        {
            var fill = shape?.ElementNamed("blipFill") ?? shape;
            var id = fill?.ElementNamed("blip")?.Attributes().FirstOrDefault(a => a.Name.LocalName == "embed")?.Value;
            if (id == null || !images.TryGetValue(id, out var path)) return;
            if (!_images.TryGetValue(path, out var image))
            {
                if (zip.GetEntry(path) is not { Length: > 0 and <= 12 * 1024 * 1024 } entry) return;
                using var source = entry.Open();
                var bytes = new byte[entry.Length];
                source.ReadExactly(bytes);
                if (source.ReadByte() != -1) throw new InvalidDataException("幻灯片图片长度不正确。");
                using var stream = new MemoryStream(bytes, writable: false);
                if (bytes is not [0x89, 0x50, 0x4E, 0x47, 13, 10, 26, 10, ..] and not [0xFF, 0xD8, ..]) return;
                var header = BitmapFrame.Create(stream, BitmapCreateOptions.DelayCreation, BitmapCacheOption.None);
                if (header.PixelWidth is <= 0 or > 8192 || header.PixelHeight is <= 0 or > 8192 ||
                    (_pixels += (long)header.PixelWidth * header.PixelHeight) > 24000000)
                    throw new InvalidDataException("演示文稿图片尺寸过大，请导出原件查看。");
                using var pixels = new MemoryStream(bytes, writable: false);
                image = BitmapFrame.Create(pixels, BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.OnLoad);
                image.Freeze();
                _images.Add(path, image);
            }
            dc.DrawImage(image, box);
        }
    }
}

file static class SlideXml
{
    internal static XElement? ElementNamed(this XElement node, string name) =>
        node.Elements().FirstOrDefault(child => child.Name.LocalName == name);
}
