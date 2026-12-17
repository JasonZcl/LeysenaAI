using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media.Imaging;
using Windows.Data.Pdf;
using Windows.Storage.Streams;

namespace LeysenaAI;

// Render the original page in memory. The document is never navigated to in a
// browser, and scanned PDFs don't need a text layer to be displayed.
internal sealed partial class PdfViewer : UserControl, IDisposable
{
    private IRandomAccessStream? _input;
    private PdfDocument? _pdf;
    private int _index;
    private int _zoom = 100;
    private bool _rendering;
    private bool _disposed;

    internal PdfViewer() => InitializeComponent();

    internal async Task LoadAsync(byte[] bytes, CancellationToken token)
    {
        if (bytes.Length is 0 or > 32 * 1024 * 1024) throw new InvalidDataException("PDF 为空或超过 32 MB。");
        try
        {
            _input = new MemoryStream(bytes, writable: false).AsRandomAccessStream();
            _pdf = await PdfDocument.LoadFromStreamAsync(_input).AsTask(token);
            token.ThrowIfCancellationRequested();
            if (_pdf.PageCount is 0 or > 500) throw new InvalidDataException("PDF 页数超出预览范围，请导出原件查看。");
            await RenderAsync(0, token);
        }
        catch (Exception ex) when (ex is not (OperationCanceledException or OutOfMemoryException or InvalidDataException))
        {
            throw new InvalidDataException("无法预览此 PDF，请确认文件完整且未加密。", ex);
        }
    }

    private async Task RenderAsync(int index, CancellationToken token)
    {
        if (_disposed || _rendering || _pdf == null || index < 0 || index >= _pdf.PageCount) return;
        _rendering = true;
        Previous.IsEnabled = Next.IsEnabled = false;
        Status.Text = "正在载入第 " + (index + 1) + " 页…";
        Scroll.Visibility = Visibility.Hidden;
        try
        {
            using var page = _pdf.GetPage((uint)index);
            var (width, height) = (page.Size.Width, page.Size.Height);
            if (!(width > 0 && height > 0 && double.IsFinite(width + height)))
                throw new InvalidDataException("PDF 页面尺寸无效。");
            // Keep only one bitmap. Bound both dimensions even for very long pages.
            var scale = 2400d / Math.Max(width, height);
            using var output = new InMemoryRandomAccessStream();
            await page.RenderToStreamAsync(output, new PdfPageRenderOptions
            {
                DestinationWidth = (uint)Math.Max(1, Math.Round(width * scale)),
                DestinationHeight = (uint)Math.Max(1, Math.Round(height * scale))
            }).AsTask(token);
            token.ThrowIfCancellationRequested();
            if (_disposed) return;
            output.Seek(0);
            using var stream = output.AsStreamForRead();
            var source = BitmapFrame.Create(stream, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
            source.Freeze();
            Sheet.Source = source;
            _index = index;
            Status.Text = "";
            PageNumber.Text = $"{index + 1} / {_pdf.PageCount}";
            Scroll.Visibility = Visibility.Visible;
            Scroll.ScrollToHome();
            UpdateWidth();
        }
        finally
        {
            _rendering = false;
            if (_disposed) _input?.Dispose();
            else
            {
                Previous.IsEnabled = _index > 0;
                Next.IsEnabled = _index + 1 < _pdf.PageCount;
            }
        }
    }

    private async void Step_Click(object sender, RoutedEventArgs e)
    {
        try { await RenderAsync(_index + (sender == Next ? 1 : -1), CancellationToken.None); }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            Scroll.Visibility = Visibility.Visible;
            Status.Text = "此页加载失败，请导出原件查看。";
        }
    }

    private void UpdateWidth()
    {
        Sheet.Width = Math.Max(1, Math.Floor((Scroll.ViewportWidth - 27) * _zoom / 100));
        Fit.Content = _zoom == 100 ? "适应宽度" : $"{_zoom}%";
        Minus.IsEnabled = _zoom > 50;
        Plus.IsEnabled = _zoom < 250;
    }

    private void Scroll_Changed(object sender, ScrollChangedEventArgs e)
    {
        if (e.ViewportWidthChange != 0) UpdateWidth();
    }

    private void Scroll_MouseDown(object sender, MouseButtonEventArgs e) => Focus();

    private void Zoom_Click(object sender, RoutedEventArgs e)
    {
        _zoom = sender == Fit ? 100 : Math.Clamp(_zoom + (sender == Plus ? 25 : -25), 50, 250);
        UpdateWidth();
    }

    private void Zoom_Wheel(object sender, MouseWheelEventArgs e)
    {
        if (Keyboard.Modifiers != ModifierKeys.Control) return;
        Zoom_Click(e.Delta > 0 ? Plus : Minus, e);
        e.Handled = true;
    }

    private void Navigate_KeyDown(object sender, KeyEventArgs e)
    {
        if (Keyboard.Modifiers != ModifierKeys.None || e.Key is not (Key.Left or Key.Right or Key.PageDown or Key.PageUp)) return;
        Step_Click(e.Key is Key.Left or Key.PageUp ? Previous : Next, e);
        e.Handled = true;
    }

    public void Dispose()
    {
        _disposed = true;
        if (!_rendering) _input?.Dispose();
        Sheet.Source = null;
        _pdf = null;
    }
}
