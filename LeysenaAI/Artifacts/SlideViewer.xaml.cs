using System.IO;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace LeysenaAI;

internal sealed partial class SlideViewer : UserControl
{
    private IReadOnlyList<DrawingImage> _pages = [];
    private int _index;

    public SlideViewer() => InitializeComponent();

    internal async Task LoadAsync(byte[] data, CancellationToken token)
    {
        var pages = await Task.Run(() => ArtifactFormats.ReadSlides(data, token), token);
        token.ThrowIfCancellationRequested();
        ShowDeck(pages);
    }

    internal void ShowDeck(IReadOnlyList<DrawingImage> pages)
    {
        if (pages.Count == 0) throw new InvalidDataException("演示文稿中没有幻灯片。");
        _pages = pages;
        Navigate(0);
    }

    private void Navigate(int index)
    {
        if (_pages.Count == 0) return;
        _index = Math.Clamp(index, 0, _pages.Count - 1);
        Page.Source = _pages[_index];
        Previous.IsEnabled = _index > 0;
        Next.IsEnabled = _index + 1 < _pages.Count;
        PageNumber.Text = $"{_index + 1}  /  {_pages.Count}";
        AutomationProperties.SetName(Page, $"第 {_index + 1} 张幻灯片，共 {_pages.Count} 张");
    }

    private void Prev_Click(object sender, RoutedEventArgs e) { Focus(); Navigate(_index - 1); }
    private void Next_Click(object sender, RoutedEventArgs e) { Focus(); Navigate(_index + 1); }
    private void Slide_Click(object sender, MouseButtonEventArgs e) => Focus();

    private void Navigate_KeyDown(object sender, KeyEventArgs e)
    {
        if (Keyboard.Modifiers != ModifierKeys.None) return;
        var index = e.Key switch
        {
            Key.Left or Key.PageUp or Key.Up => _index - 1,
            Key.Right or Key.PageDown or Key.Down => _index + 1,
            Key.Home => 0, Key.End => _pages.Count - 1,
            _ => (int?)null
        };
        if (index == null) return;
        Navigate(index.Value);
        e.Handled = true;
    }
}
