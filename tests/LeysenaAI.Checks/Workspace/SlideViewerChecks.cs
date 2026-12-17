using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using LeysenaAI;

internal static partial class Checks
{
    internal static void SlideViewerChecks()
    {
        var bytes = ArtifactFormats.FromText("采购流程.pptx", PresentationRequests.Slides);
        var pages = Task.Run(() => ArtifactFormats.ReadSlides(bytes, default)).GetAwaiter().GetResult();
        Verify(pages.Count == 3 && pages.All(p => p.IsFrozen && p.Width == 960 && p.Height == 540),
            "rendered slides retain their original dimensions and order");
        var firstPage = (DrawingGroup)pages[0].Drawing;
        Verify(firstPage.Children[0] is GeometryDrawing { Brush: SolidColorBrush { Color: { R: 20, G: 35, B: 63 } } }
            && firstPage.Children.Count > 9 && HasText(firstPage), "cover includes its background, artwork and text");
        var viewer = new SlideViewer();
        viewer.ShowDeck(pages);
        Verify(ReferenceEquals(viewer.Page.Source, pages[0]) && !viewer.Previous.IsEnabled && viewer.Next.IsEnabled,
            "slide viewer starts on the cover");
        viewer.Next.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Verify(ReferenceEquals(viewer.Page.Source, pages[1]) && viewer.Previous.IsEnabled, "slide viewer advances");
        viewer.Previous.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Verify(ReferenceEquals(viewer.Page.Source, pages[0]), "slide viewer returns to the previous page");
        try { ArtifactFormats.ReadSlides([1, 2, 3], default); throw new InvalidOperationException("invalid deck was accepted"); }
        catch (InvalidDataException) { }
        try { ArtifactFormats.ReadSlides(bytes, new CancellationToken(true)); throw new InvalidOperationException("ignored cancellation"); }
        catch (OperationCanceledException) { }
        Console.WriteLine("Verified slide dimensions, cover colors, text, artwork, navigation, invalid files and cancellation.");

        static bool HasText(Drawing d) => d is GlyphRunDrawing || d is DrawingGroup g && g.Children.Any(HasText);
    }
}
