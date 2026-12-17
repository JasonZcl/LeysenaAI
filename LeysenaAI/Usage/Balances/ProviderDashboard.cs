using System.ComponentModel;
using System.Diagnostics;

namespace LeysenaAI;

// Callers only pass a static console link selected by ProviderBalanceReader.Dashboard.
internal static class ProviderDashboard
{
    internal static bool TryOpen(string? url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var target) ||
            target.Scheme != Uri.UriSchemeHttps || target.UserInfo.Length > 0 || !target.IsDefaultPort) return false;
        try
        {
            Process.Start(new ProcessStartInfo(target.AbsoluteUri) { UseShellExecute = true })?.Dispose();
            return true;
        }
        catch (Exception e) when (e is Win32Exception or InvalidOperationException) { return false; }
    }
}
