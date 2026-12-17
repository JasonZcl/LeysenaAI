using System.ComponentModel;
using System.Diagnostics;

namespace LeysenaAI;

internal static class OpenAiPlatform
{
    // Only accept app-defined destinations. No model output, connection address or key is used here.
    internal static string? Url(string? page) => page switch
    {
        "billing" => "https://platform.openai.com/settings/organization/billing/",
        "plan" => "https://chatgpt.com/settings/usage",
        "credits" => "https://platform.openai.com/settings/organization/billing/credit-grants",
        "keys" => "https://platform.openai.com/api-keys",
        "usage" => "https://platform.openai.com/usage",
        "pricing" => "https://developers.openai.com/api/docs/pricing",
        _ => null
    };

    internal static bool TryOpen(string? page)
    {
        if (Url(page) is not { } url) return false;
        try
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true })?.Dispose();
            return true;
        }
        catch (Exception error) when (error is Win32Exception or InvalidOperationException)
        {
            return false;
        }
    }
}
