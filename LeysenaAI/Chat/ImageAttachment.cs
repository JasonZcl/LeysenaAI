using System.IO;
using System.Text.Json.Serialization;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace LeysenaAI;

public sealed class ImageAttachment(string name, string mediaType, byte[] data)
{
    internal const int MaxPerTurn = 4;
    internal const int MaxBytes = 3 * 1024 * 1024;
    private BitmapSource? _preview;

    public string Name { get; } = name;
    public string MediaType { get; } = mediaType;
    public byte[] Data { get; } = data;

    internal bool IsValid => !string.IsNullOrWhiteSpace(Name) && MediaType is ("image/png" or "image/jpeg") &&
        Data is { Length: > 0 and <= MaxBytes };

    [JsonIgnore]
    public BitmapSource? Preview
    {
        get
        {
            if (_preview != null || !IsValid)
                return _preview;

            try
            {
                using var stream = new MemoryStream(Data, writable: false);
                var image = new BitmapImage();
                image.BeginInit();
                image.CacheOption = BitmapCacheOption.OnLoad;
                image.DecodePixelWidth = 280;
                image.StreamSource = stream;
                image.EndInit();
                image.Freeze();
                return _preview = image;
            }
            catch (Exception error) when (error is IOException or FileFormatException or NotSupportedException or ArgumentException)
            {
                return null;
            }
        }
    }
}

internal static class ClipboardImage
{
    private const int MaxSide = 2560;

    public static Task<ImageAttachment> FromFileAsync(string path) => Task.Run(() =>
    {
        using var stream = File.OpenRead(path);
        if (stream.Length > 32 * 1024 * 1024) throw new InvalidDataException("图片过大。");
        var source = BitmapFrame.Create(stream, BitmapCreateOptions.DelayCreation, BitmapCacheOption.None);
        if ((long)source.PixelWidth * source.PixelHeight > 32_000_000) throw new InvalidDataException("图片过大。");
        return EncodePicture(source, Path.GetFileName(path));
    });

    public static bool IsAvailable() => Clipboard.ContainsImage() || Clipboard.ContainsData("PNG");

    public static BitmapSource? Read()
    {
        if (Clipboard.GetImage() is { } bitmap)
            return bitmap;
        using var png = Clipboard.GetData("PNG") switch
        {
            Stream stream => stream,
            byte[] bytes => new MemoryStream(bytes, writable: false),
            _ => null
        };
        return png == null ? null : BitmapFrame.Create(png, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
    }

    public static Task<ImageAttachment> EncodeAsync(BitmapSource source)
    {
        var bitmap = source.IsFrozen ? source : (BitmapSource)source.GetAsFrozen();
        return Task.Run(() => EncodePicture(bitmap, "截图"));
    }

    private static ImageAttachment EncodePicture(BitmapSource bitmap, string name)
    {
        var ratio = (double)MaxSide / Math.Max(bitmap.PixelWidth, bitmap.PixelHeight);
        var scaled = ratio < 1 ? new TransformedBitmap(bitmap, new ScaleTransform(ratio, ratio)) : bitmap;
        // A frozen clipboard frame can still have a dispatcher-bound metadata decoder.
        var frame = BitmapFrame.Create(scaled, null, null, null);
        var bytes = Encode(frame, new PngBitmapEncoder());
        if (bytes.Length <= ImageAttachment.MaxBytes)
            return new ImageAttachment(name, "image/png", bytes);

        bytes = Encode(frame, new JpegBitmapEncoder { QualityLevel = 90 });
        if (bytes.Length > ImageAttachment.MaxBytes)
            throw new InvalidDataException("图片过大，请裁剪后再添加。");
        return new ImageAttachment(name, "image/jpeg", bytes);
    }

    private static byte[] Encode(BitmapFrame frame, BitmapEncoder encoder)
    {
        encoder.Frames.Add(frame);
        using var output = new MemoryStream();
        encoder.Save(output);
        return output.ToArray();
    }
}
