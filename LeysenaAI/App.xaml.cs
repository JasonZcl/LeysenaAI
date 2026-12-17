using System.IO;
using System.Windows;

namespace LeysenaAI;

internal enum Appearance { Standard, Dark }

public partial class App : Application
{
    private Appearance? _appearance;
    internal bool OpenWorkspaceOnStartup { get; init; } = true;

    internal void ApplyAppearance(Appearance appearance)
    {
        if (_appearance == appearance)
            return;

        var dictionaries = Resources.MergedDictionaries;
        var previous = dictionaries.First(dictionary =>
            dictionary.Source?.OriginalString.EndsWith("Palette.xaml", StringComparison.Ordinal) == true);
        var paletteFile = appearance == Appearance.Dark ? "DarkPalette.xaml" : "StandardPalette.xaml";
        dictionaries[dictionaries.IndexOf(previous)] = new ResourceDictionary
        {
            Source = new Uri($"/LeysenaAI;component/Themes/{paletteFile}", UriKind.Relative)
        };
#pragma warning disable WPF0001
        ThemeMode = appearance == Appearance.Dark ? System.Windows.ThemeMode.Dark : System.Windows.ThemeMode.Light;
#pragma warning restore WPF0001
        _appearance = appearance;
    }

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        if (!OpenWorkspaceOnStartup)
            return;
        var directory = Environment.GetEnvironmentVariable("LEYSENAAI_DATA_DIR");
        if (string.IsNullOrWhiteSpace(directory))
            directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LeysenaAI");

        WorkspaceStore? store = null;
        try
        {
            store = new WorkspaceStore(directory);
            MainWindow = new MainWindow(store, token => PlanQuotaMonitor.ReadCodexAsync(store.Network.Settings, token));
            MainWindow.Show();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException)
        {
            store?.Dispose();
            MessageBox.Show("无法打开工作区。请检查目录权限，或关闭正在使用同一工作区的 LeysenaAI 窗口。",
                "LeysenaAI", MessageBoxButton.OK, MessageBoxImage.Warning);
            Shutdown(1);
        }
    }
}
