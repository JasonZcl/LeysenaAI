using System.IO;
using System.IO.Compression;
using System.Windows.Media.Imaging;
using System.Xml.Linq;

namespace LeysenaAI;

internal static partial class ArtifactFormats
{
    internal sealed record WordLayout(XElement Body, Dictionary<string, XElement> Styles,
        Dictionary<(string Id, int Level), (string Pattern, int Start)> Lists,
        Dictionary<string, BitmapSource> Images);

    // Use the same bounded, DTD-free package reader as text extraction. A preview
    // never activates fields, OLE objects, linked pictures, macros or hyperlinks.
    internal static WordLayout ReadWordLayout(byte[] data, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (data.Length is 0 or > MaxFileBytes) throw new InvalidDataException("Word 文件为空或超过 32 MB。");
        try
        {
            using var archive = new ZipArchive(new MemoryStream(data, writable: false), ZipArchiveMode.Read);
            var parts = new OfficeParts(archive);
            var remainingNodes = 100_000;
            XElement Read(string path)
            {
                token.ThrowIfCancellationRequested();
                using var reader = parts.Open(path);
                var root = XElement.Load(reader);
                foreach (var element in root.DescendantsAndSelf())
                {
                    if (--remainingNodes < 0) throw new InvalidDataException("Word 文档结构过于复杂，请导出后查看。");
                    if (element.Ancestors().Take(33).Count() > 32)
                        throw new InvalidDataException("Word 文档层级过多，请导出后查看。");
                }
                return root;
            }

            var document = Read("word/document.xml");
            var w = document.Name.Namespace;
            var body = document.Element(w + "body") ?? throw new InvalidDataException("Word 文件缺少正文。");
            if (body.Descendants(w + "tc").Take(1801).Count() > 1800 ||
                body.Descendants(w + "p").Take(3501).Count() > 3500 ||
                body.Descendants(w + "r").Take(8001).Count() > 8000 ||
                body.Descendants().Where(x => x.Name.LocalName is "t" or "br" or "tab" or "cr" or "drawing").Take(10001).Count() > 10000 ||
                body.Descendants(w + "t").Sum(t => (long)t.Value.Length) > MaxCharacters)
                throw new InvalidDataException("Word 内容过多，请导出原文件查看完整排版。");

            var styles = new Dictionary<string, XElement>();
            if (parts.Contains("word/styles.xml"))
                foreach (var style in Read("word/styles.xml").Elements(w + "style"))
                    if ((string?)style.Attribute(w + "styleId") is { Length: > 0 and < 256 } id) styles[id] = style;

            var lists = new Dictionary<(string Id, int Level), (string Pattern, int Start)>();
            if (parts.Contains("word/numbering.xml"))
            {
                var numbering = Read("word/numbering.xml");
                var definitions = new Dictionary<(string, int), (string, int)>();
                foreach (var definition in numbering.Elements(w + "abstractNum"))
                {
                    if ((string?)definition.Attribute(w + "abstractNumId") is not { Length: < 64 } id) continue;
                    foreach (var level in definition.Elements(w + "lvl"))
                    {
                        if (!int.TryParse((string?)level.Attribute(w + "ilvl"), out var depth) || depth is < 0 or > 8) continue;
                        var pattern = (string?)level.Element(w + "lvlText")?.Attribute(w + "val");
                        if ((string?)level.Element(w + "numFmt")?.Attribute(w + "val") == "bullet") pattern = "•";
                        definitions[(id, depth)] = (pattern is { Length: > 0 and < 50 } ? pattern : "%1.",
                            int.TryParse((string?)level.Element(w + "start")?.Attribute(w + "val"), out var start) ? start : 1);
                    }
                }
                foreach (var list in numbering.Elements(w + "num"))
                {
                    if ((string?)list.Attribute(w + "numId") is not { Length: < 64 } id ||
                        (string?)list.Element(w + "abstractNumId")?.Attribute(w + "val") is not { Length: < 64 } parent) continue;
                    for (var depth = 0; depth < 9; depth++)
                        if (definitions.TryGetValue((parent, depth), out var format)) lists[(id, depth)] = format;
                    foreach (var change in list.Elements(w + "lvlOverride"))
                        if (int.TryParse((string?)change.Attribute(w + "ilvl"), out var depth) &&
                            lists.TryGetValue((id, depth), out var format) &&
                            int.TryParse((string?)change.Element(w + "startOverride")?.Attribute(w + "val"), out var start))
                            lists[(id, depth)] = (format.Pattern, start);
                }
            }
            var images = new Dictionary<string, BitmapSource>();
            const string links = "word/_rels/document.xml.rels";
            if (body.Descendants(w + "drawing").Any() && parts.Contains(links))
            {
                var targets = body.Descendants().Where(e => e.Name.LocalName == "blip")
                    .Attributes().Where(a => a.Name.LocalName == "embed").Select(a => a.Value).ToHashSet();
                var pixels = 12_000_000L;
                foreach (var link in Read(links).Elements())
                {
                    token.ThrowIfCancellationRequested();
                    if (link.Attribute("TargetMode")?.Value is not (null or "Internal") ||
                        (string?)link.Attribute("Id") is not { } id || !targets.Remove(id) ||
                        (string?)link.Attribute("Target") is not { } target || images.Count >= 32) continue;
                    var path = target.StartsWith('/') ? target[1..] : "word/" + target;
                    if (!path.StartsWith("word/media/", StringComparison.Ordinal) || path.Contains("..") ||
                        Path.GetExtension(path).ToLowerInvariant() is not (".png" or ".jpg" or ".jpeg") ||
                        archive.GetEntry(path) is not { Length: > 0 and <= 8_388_608 } entry) continue;
                    try
                    {
                        using var input = entry.Open();
                        var bytes = new byte[entry.Length];
                        input.ReadExactly(bytes);
                        if (input.ReadByte() != -1) continue;
                        using var stream = new MemoryStream(bytes, writable: false);
                        var header = BitmapFrame.Create(stream, BitmapCreateOptions.DelayCreation, BitmapCacheOption.None);
                        var size = (long)header.PixelHeight * header.PixelWidth;
                        if (size <= 0 || size > pixels || header.PixelWidth > 8192 || header.PixelHeight > 8192) continue;
                        pixels -= size;
                        using var source = new MemoryStream(bytes, writable: false);
                        var bitmap = BitmapFrame.Create(source, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
                        bitmap.Freeze();
                        images[id] = bitmap;
                    }
                    catch (Exception e) when (e is IOException or InvalidDataException or NotSupportedException or ArgumentException)
                    {
                        // Keep text and other embedded pictures readable if just one image is damaged.
                    }
                }
            }
            return new WordLayout(body, styles, lists, images);
        }
        catch (InvalidDataException) { throw; }
        catch (Exception e) when (e is not (OutOfMemoryException or OperationCanceledException))
        {
            throw new InvalidDataException("无法读取 Word 文件，请确认文件完整且未加密。", e);
        }
    }
}
